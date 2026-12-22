import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { DeskInteractionType } from '../../types/desk';
import { DeskClientEntity } from '../../entities/DeskClientEntity';
import { isAllowedRedirect } from '../oid4vp/Oid4vpPresentationService';
import { DESK_INTERACTION_HANDLERS, DeskInteractionHandler } from './DeskInteractionHandler';

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MIN_INTERACTION_TTL_SECONDS = 30;
export const MAX_INTERACTION_TTL_SECONDS = 24 * 3600;

export interface DeskClientInput {
	slug: string;
	name: string;
	displayName?: string;
	enabled?: boolean;
	allowedInteractionTypes: string[];
	allowedRedirectUris?: string[];
	interactionTtlSeconds: number;
	/** Whether the client may sign users in with OpenID Connect. */
	oidcEnabled?: boolean;
	/** Exact redirect URIs of the OpenID Connect authorization responses. */
	oidcRedirectUris?: string[];
	oidcSubjectType?: 'public' | 'pairwise';
}

type ValidatedInput = Required<Omit<DeskClientInput, 'oidcRedirectUris'>> & { oidcRedirectUris: string[] | null };

/** The clients (relying parties) allowed to use Carmentis Desk through the operator. */
@Injectable()
export class DeskClientService {
	constructor(@Inject(DESK_INTERACTION_HANDLERS) private readonly handlers: DeskInteractionHandler[]) {}

	/** Interaction types offered by the operator, with the title shown to the users. */
	getInteractionTypes(): { type: string; title: string }[] {
		return this.handlers.map(handler => ({ type: handler.type, title: handler.title }));
	}

	list(): Promise<DeskClientEntity[]> {
		return DeskClientEntity.find({ order: { name: 'ASC' } });
	}

	async findById(id: string): Promise<DeskClientEntity> {
		const client = await DeskClientEntity.findOneBy({ id });
		if (!client) throw new NotFoundException('Desk client not found');
		return client;
	}

	/** Finds a client by id or slug, as given in the API paths. */
	async findByReference(reference: string): Promise<DeskClientEntity> {
		const client = UUID_PATTERN.test(reference)
			? await DeskClientEntity.findOneBy({ id: reference })
			: await DeskClientEntity.findOneBy({ slug: reference });
		if (!client) throw new NotFoundException('Desk client not found');
		return client;
	}

	/**
	 * Creates a client. When OpenID Connect is enabled, `oidcClientSecret` holds the generated
	 * secret, to show once to the administrator.
	 */
	async create(input: DeskClientInput): Promise<{ client: DeskClientEntity; oidcClientSecret?: string }> {
		const values = this.validate(input);
		if (await DeskClientEntity.existsBy({ slug: values.slug })) {
			throw new ConflictException(`A Desk client already uses the identifier "${values.slug}"`);
		}
		const oidcClientSecret = values.oidcEnabled ? generateClientSecret() : undefined;
		const client = await Object.assign(new DeskClientEntity(), values, { oidcClientSecret: oidcClientSecret ?? null }).save();
		return { client, oidcClientSecret };
	}

	/** Updates a client. The slug never changes: it is part of the API paths and of the signed targets. */
	async update(id: string, input: Omit<DeskClientInput, 'slug'>): Promise<{ client: DeskClientEntity; oidcClientSecret?: string }> {
		const client = await this.findById(id);
		const { slug: _slug, ...values } = this.validate({ ...input, slug: client.slug });
		Object.assign(client, values);
		// the first time OpenID Connect is enabled, the client gets a secret
		const oidcClientSecret = client.oidcEnabled && !client.oidcClientSecret ? generateClientSecret() : undefined;
		if (oidcClientSecret) client.oidcClientSecret = oidcClientSecret;
		return { client: await client.save(), oidcClientSecret };
	}

	/** Replaces the OpenID Connect secret of a client; the former one stops working at once. */
	async regenerateOidcSecret(id: string): Promise<string> {
		const client = await this.findById(id);
		if (!client.oidcEnabled) throw new BadRequestException('OpenID Connect is not enabled for this client');
		client.oidcClientSecret = generateClientSecret();
		await client.save();
		return client.oidcClientSecret;
	}

	async delete(id: string): Promise<void> {
		const result = await DeskClientEntity.delete({ id });
		if (!result.affected) throw new NotFoundException('Desk client not found');
	}

	isAllowedRedirect(client: DeskClientEntity, uri: string): boolean {
		return isAllowedRedirect(uri, client.allowedRedirectUris);
	}

	private validate(input: DeskClientInput): ValidatedInput {
		const errors: string[] = [];
		const slug = input.slug?.trim().toLowerCase() ?? '';
		if (!SLUG_PATTERN.test(slug)) errors.push('The identifier must be 1 to 63 lowercase letters, digits or "-", starting with a letter or a digit');
		const name = input.name?.trim() ?? '';
		if (!name) errors.push('The name is required');
		const displayName = input.displayName?.trim() || name;
		const knownTypes = new Set(this.handlers.map(handler => handler.type));
		const allowedInteractionTypes = [...new Set(input.allowedInteractionTypes ?? [])];
		if (allowedInteractionTypes.length === 0) errors.push('Allow at least one interaction type');
		for (const type of allowedInteractionTypes) {
			if (!knownTypes.has(type)) errors.push(`Unknown interaction type: ${type}`);
		}
		const allowedRedirectUris = [...new Set((input.allowedRedirectUris ?? []).map(uri => uri.trim()).filter(Boolean))];
		for (const uri of allowedRedirectUris) {
			if (!isAllowedRedirect(uri, [uri])) errors.push(`Invalid redirect URL: ${uri}`);
		}
		const ttl = input.interactionTtlSeconds;
		if (!Number.isInteger(ttl) || ttl < MIN_INTERACTION_TTL_SECONDS || ttl > MAX_INTERACTION_TTL_SECONDS) {
			errors.push(`The interaction lifetime must be between ${MIN_INTERACTION_TTL_SECONDS} and ${MAX_INTERACTION_TTL_SECONDS} seconds`);
		}
		const oidcEnabled = input.oidcEnabled ?? false;
		const oidcRedirectUris = [...new Set((input.oidcRedirectUris ?? []).map(uri => uri.trim()).filter(Boolean))];
		for (const uri of oidcRedirectUris) {
			if (!isAllowedRedirect(uri, [uri]) || uri.includes('#')) errors.push(`Invalid OpenID Connect redirect URI: ${uri}`);
		}
		const oidcSubjectType = input.oidcSubjectType ?? 'pairwise';
		if (oidcSubjectType !== 'public' && oidcSubjectType !== 'pairwise') errors.push('The subject type must be public or pairwise');
		if (oidcEnabled) {
			if (oidcRedirectUris.length === 0) errors.push('OpenID Connect needs at least one redirect URI');
			if (!allowedInteractionTypes.includes(DeskInteractionType.AUTHENTICATION)) errors.push('OpenID Connect needs the authentication function');
		}
		if (errors.length > 0) throw new BadRequestException(errors);
		return {
			oidcEnabled,
			oidcRedirectUris: oidcRedirectUris.length ? oidcRedirectUris : null,
			oidcSubjectType,
			slug,
			name,
			displayName,
			enabled: input.enabled ?? true,
			allowedInteractionTypes,
			allowedRedirectUris,
			interactionTtlSeconds: ttl,
		};
	}
}

/** Random OpenID Connect client secret (256 bits). */
function generateClientSecret(): string {
	return randomBytes(32).toString('base64url');
}
