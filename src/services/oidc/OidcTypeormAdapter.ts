import { createHash } from 'crypto';
import { IsNull, LessThan } from 'typeorm';
import type { Adapter, AdapterPayload } from 'oidc-provider';
import { OidcPayloadEntity } from '../../entities/OidcPayloadEntity';
import { DeskClientEntity } from '../../entities/DeskClientEntity';
import { DeskInteractionType } from '../../types/desk';

/** Primary key of an object: the hash of its model and id (the id is often the token itself). */
export function oidcPayloadKey(model: string, id: string): string {
	return createHash('sha256').update(`${model}:${id}`).digest('hex');
}

/** Client metadata of a Desk client, or `undefined` when it cannot sign users in with OpenID Connect. */
export function oidcClientMetadata(client: DeskClientEntity | null): AdapterPayload | undefined {
	if (!client || !client.enabled || !client.oidcEnabled || !client.oidcClientSecret) return undefined;
	if (!client.allowedInteractionTypes.includes(DeskInteractionType.AUTHENTICATION)) return undefined;
	return {
		client_id: client.slug,
		client_secret: client.oidcClientSecret,
		client_name: client.displayName,
		redirect_uris: client.oidcRedirectUris ?? [],
		grant_types: ['authorization_code'],
		response_types: ['code'],
		token_endpoint_auth_method: 'client_secret_basic',
		subject_type: client.oidcSubjectType,
	};
}

/**
 * Storage of the OpenID Connect provider in the database of the operator. The clients are not
 * stored here: they are the Desk clients for which OpenID Connect is enabled.
 */
export class OidcTypeormAdapter implements Adapter {
	constructor(private readonly model: string) {}

	async upsert(id: string, payload: AdapterPayload, expiresIn?: number): Promise<void> {
		if (this.model === 'Client') throw new Error('Clients are managed from the Desk clients of the operator');
		await OidcPayloadEntity.save(Object.assign(new OidcPayloadEntity(), {
			key: oidcPayloadKey(this.model, id),
			model: this.model,
			payload: payload as Record<string, unknown>,
			grantId: payload.grantId ?? null,
			uid: payload.uid ?? null,
			userCode: payload.userCode ?? null,
			expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000) : null,
			consumedAt: null,
		}));
	}

	async find(id: string): Promise<AdapterPayload | undefined> {
		if (this.model === 'Client') {
			return oidcClientMetadata(await DeskClientEntity.findOneBy({ slug: id }));
		}
		return this.read(await OidcPayloadEntity.findOneBy({ key: oidcPayloadKey(this.model, id) }));
	}

	async findByUid(uid: string): Promise<AdapterPayload | undefined> {
		return this.read(await OidcPayloadEntity.findOneBy({ model: this.model, uid }));
	}

	async findByUserCode(userCode: string): Promise<AdapterPayload | undefined> {
		return this.read(await OidcPayloadEntity.findOneBy({ model: this.model, userCode }));
	}

	async consume(id: string): Promise<void> {
		await OidcPayloadEntity.update({ key: oidcPayloadKey(this.model, id), consumedAt: IsNull() }, { consumedAt: new Date() });
	}

	async destroy(id: string): Promise<void> {
		await OidcPayloadEntity.delete({ key: oidcPayloadKey(this.model, id) });
	}

	async revokeByGrantId(grantId: string): Promise<void> {
		await OidcPayloadEntity.delete({ model: this.model, grantId });
	}

	/** Deletes the expired objects of every model. */
	static async deleteExpired(): Promise<number> {
		const result = await OidcPayloadEntity.delete({ expiresAt: LessThan(new Date()) });
		return result.affected ?? 0;
	}

	private read(row: OidcPayloadEntity | null): AdapterPayload | undefined {
		if (!row) return undefined;
		if (row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now()) return undefined;
		return {
			...(row.payload as AdapterPayload),
			...(row.consumedAt && { consumed: Math.floor(new Date(row.consumedAt).getTime() / 1000) }),
		};
	}
}

