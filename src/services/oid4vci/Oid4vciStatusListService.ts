import { Injectable, NotFoundException } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { StatusList, type StatusListBits, StatusListTokenIssuer, TokenStatus } from '@cmts-dev/carmentis-sdk-vc';
import { EntityManager } from 'typeorm';
import { Oid4vciStatusListEntity } from '../../entities/Oid4vciStatusListEntity';
import { Oid4vciIssuedCredentialEntity } from '../../entities/Oid4vciIssuedCredentialEntity';
import { Oid4vciProfileEntity } from '../../entities/Oid4vciProfileEntity';
import { IssuedCredentialStatus } from '../../types/oid4vci';
import { OperatorConfigService } from '../../config/services/operator-config.service';
import { Oid4vciProfileService } from './Oid4vciProfileService';
import { Oid4vciAvailabilityService } from './Oid4vciAvailabilityService';

/** Statuses per list: large enough for the indexes not to tell much about a credential. */
export const STATUS_LIST_SIZE = 131_072;
/** 2 bits: VALID, INVALID (revoked) and SUSPENDED. */
export const STATUS_LIST_BITS: StatusListBits = 2;
/**
 * A list stops receiving new credentials when this share of its indexes is taken: random
 * allocation stays fast and the indexes stay spread over the whole list.
 */
const MAX_FILL_RATIO = 0.75;
const MAX_ALLOCATION_ATTEMPTS = 32;

const TOKEN_STATUS: Record<IssuedCredentialStatus, number> = {
	[IssuedCredentialStatus.VALID]: TokenStatus.VALID,
	[IssuedCredentialStatus.REVOKED]: TokenStatus.INVALID,
	[IssuedCredentialStatus.SUSPENDED]: TokenStatus.SUSPENDED,
};

/**
 * Token Status Lists of the issuer profiles: allocation of an index to each issued credential,
 * status changes, and the signed `statuslist+jwt` tokens served to verifiers.
 */
@Injectable()
export class Oid4vciStatusListService {
	constructor(
		private readonly config: OperatorConfigService,
		private readonly availability: Oid4vciAvailabilityService,
		private readonly profileService: Oid4vciProfileService,
	) {}

	/** URI of a status list, as referenced by the credentials (`status.status_list.uri`). */
	getUri(slug: string, listId: string): string {
		return `${this.availability.getIssuerUrl(slug)}/status/${listId}`;
	}

	/** How long verifiers may cache a status list token. */
	getTtlSeconds(): number {
		return this.config.getOid4vciConfig().statusListTtlSeconds;
	}

	/**
	 * Picks a free random index in a list of the profile, creating a new list when the current
	 * ones are full. The index is only reserved once the issued credential row is saved (unique
	 * on list and index): callers retry on conflict.
	 */
	async allocate(profileId: string, manager: EntityManager): Promise<{ list: Oid4vciStatusListEntity; index: number }> {
		const threshold = Math.floor(STATUS_LIST_SIZE * MAX_FILL_RATIO);
		let list = await manager.findOne(Oid4vciStatusListEntity, {
			where: { profileId },
			order: { createdAt: 'DESC' },
		});
		if (!list || list.allocatedCount >= threshold) {
			list = await manager.save(manager.create(Oid4vciStatusListEntity, {
				profileId,
				bits: STATUS_LIST_BITS,
				size: STATUS_LIST_SIZE,
				statuses: Buffer.from(StatusList.empty(STATUS_LIST_SIZE, STATUS_LIST_BITS).toBytes()).toString('base64'),
				allocatedCount: 0,
			}));
		}
		for (let attempt = 0; attempt < MAX_ALLOCATION_ATTEMPTS; attempt++) {
			const index = randomInt(list.size);
			const taken = await manager.exists(Oid4vciIssuedCredentialEntity, { where: { statusListId: list.id, statusIndex: index } });
			if (!taken) {
				list.allocatedCount += 1;
				await manager.save(list);
				return { list, index };
			}
		}
		throw new Error('Could not allocate a status list index');
	}

	/** Writes the status of a credential in its list; the cached token is signed again on the next request. */
	async setStatus(credential: Oid4vciIssuedCredentialEntity, status: IssuedCredentialStatus, manager: EntityManager): Promise<void> {
		const list = await manager.findOneBy(Oid4vciStatusListEntity, { id: credential.statusListId });
		if (!list) throw new NotFoundException('Status list not found');
		const statusList = this.decode(list);
		statusList.setStatus(credential.statusIndex, TOKEN_STATUS[status]);
		list.statuses = Buffer.from(statusList.toBytes()).toString('base64');
		list.cachedToken = null;
		list.cachedTokenExpiresAt = null;
		await manager.save(list);
	}

	/**
	 * The signed status list token. It is cached, and signed again when a status changed or when
	 * less than a ttl is left before it expires.
	 */
	async getToken(profile: Oid4vciProfileEntity, listId: string): Promise<string> {
		const list = await Oid4vciStatusListEntity.findOneBy({ id: listId, profileId: profile.id });
		if (!list) throw new NotFoundException('Status list not found');
		const { statusListTtlSeconds, statusListValiditySeconds } = this.config.getOid4vciConfig();
		const now = Date.now();
		if (list.cachedToken && list.cachedTokenExpiresAt
			&& new Date(list.cachedTokenExpiresAt).getTime() - now > statusListTtlSeconds * 1000) {
			return list.cachedToken;
		}
		const issuerKey = await this.profileService.getIssuerKey(profile);
		const expiresAt = new Date(now + Math.max(statusListValiditySeconds, 2 * statusListTtlSeconds) * 1000);
		const token = await new StatusListTokenIssuer(issuerKey.signer).issue({
			list: this.decode(list),
			uri: this.getUri(profile.slug, list.id),
			issuer: this.availability.getIssuerUrl(profile.slug),
			kid: issuerKey.x5c ? undefined : issuerKey.kid,
			x5c: issuerKey.x5c,
			issuedAt: new Date(now),
			expiresAt,
			ttlSeconds: statusListTtlSeconds,
		});
		// only cache if no status changed meanwhile
		await Oid4vciStatusListEntity.update(
			{ id: list.id, statuses: list.statuses },
			{ cachedToken: token, cachedTokenExpiresAt: expiresAt },
		);
		return token;
	}

	/** Lists of a profile, with how many indexes are taken. */
	async listForProfile(profileId: string) {
		return Oid4vciStatusListEntity.find({
			where: { profileId },
			select: { id: true, size: true, bits: true, allocatedCount: true, createdAt: true },
			order: { createdAt: 'ASC' },
		});
	}

	private decode(list: Oid4vciStatusListEntity): StatusList {
		return StatusList.fromBytes(new Uint8Array(Buffer.from(list.statuses, 'base64')), list.bits as StatusListBits);
	}
}
