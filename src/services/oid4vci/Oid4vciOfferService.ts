import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import * as QRCode from 'qrcode';
import { In, IsNull, LessThan, Not } from 'typeorm';
import { Oid4vciOfferEntity } from '../../entities/Oid4vciOfferEntity';
import { Oid4vciNonceEntity } from '../../entities/Oid4vciNonceEntity';
import { Oid4vciProfileEntity } from '../../entities/Oid4vciProfileEntity';
import { CredentialOfferState } from '../../types/oid4vci';
import { Oid4vciAvailabilityService } from './Oid4vciAvailabilityService';
import { Oid4vciProfileService } from './Oid4vciProfileService';
import { Oid4vciCredentialSchemaService } from './Oid4vciCredentialSchemaService';
import { Oid4vciMetadataService, PRE_AUTHORIZED_CODE_GRANT } from './Oid4vciMetadataService';

export const TX_CODE_LENGTH = 6;
/** The offer is invalidated after this many wrong transaction codes. */
export const MAX_TX_CODE_ATTEMPTS = 5;
/** Validity of an access token: the wallet requests the credential right after. */
export const ACCESS_TOKEN_TTL_SECONDS = 300;
const MAX_OFFER_TTL_SECONDS = 30 * 24 * 3600;

export interface CreateOfferRequest {
	credentialConfigurationId: string;
	claims: Record<string, unknown>;
	externalReference?: string;
	/** Overrides the default of the configuration. */
	txCode?: boolean;
	expiresInSeconds?: number;
	validUntil?: Date;
}

export interface CreatedOffer {
	offerId: string;
	/** Link to hand to the wallet (QR code, deep link). */
	offerUri: string;
	/** Where the wallet fetches the credential offer. */
	credentialOfferUri: string;
	qrCodeDataUrl: string;
	/** Transaction code to give the user through another channel. */
	txCode?: string;
	expiresAt: Date;
}

export function sha256Base64Url(value: string): string {
	return createHash('sha256').update(value, 'utf8').digest('base64url');
}

export function safeEqual(a: string, b: string): boolean {
	const left = Buffer.from(a);
	const right = Buffer.from(b);
	return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Credential offers (pre-authorized code flow), created by third parties through the API.
 *
 * The pre-authorized code travels in the credential offer URI given to the wallet; the
 * database only keeps its hash.
 */
@Injectable()
export class Oid4vciOfferService {
	private readonly logger = new Logger(Oid4vciOfferService.name);

	constructor(
		private readonly availability: Oid4vciAvailabilityService,
		private readonly profileService: Oid4vciProfileService,
		private readonly schemaService: Oid4vciCredentialSchemaService,
		private readonly metadataService: Oid4vciMetadataService,
	) {}

	async createOffer(profileId: string, request: CreateOfferRequest): Promise<CreatedOffer> {
		this.availability.assertAvailable();
		const profile = await this.profileService.findById(profileId);
		if (!profile.enabled) throw new BadRequestException('This OpenID4VCI profile is disabled');
		const configuration = await this.profileService.findConfigurationByConfigurationId(profile.id, request.credentialConfigurationId);
		if (!configuration.enabled) throw new BadRequestException(`The credential configuration "${configuration.configurationId}" is disabled`);
		// the issuer key must be usable now, not when the wallet comes back
		await this.profileService.getIssuerKey(profile);

		const claims = this.schemaService.validateClaims(configuration, request.claims);
		const now = Date.now();
		if (request.validUntil) {
			const validUntil = new Date(request.validUntil).getTime();
			if (Number.isNaN(validUntil) || validUntil <= now) throw new BadRequestException('validUntil must be in the future');
			if (validUntil > now + configuration.maxValiditySeconds * 1000) {
				throw new BadRequestException(`validUntil exceeds the maximum validity of this credential (${configuration.maxValiditySeconds} seconds)`);
			}
		}
		const ttl = request.expiresInSeconds ?? profile.preAuthorizedCodeTtlSeconds;
		if (!Number.isInteger(ttl) || ttl < 30 || ttl > MAX_OFFER_TTL_SECONDS) {
			throw new BadRequestException(`expiresInSeconds must be between 30 and ${MAX_OFFER_TTL_SECONDS}`);
		}

		const preAuthorizedCode = randomBytes(32).toString('base64url');
		const withTxCode = request.txCode ?? configuration.txCodeRequired;
		const txCode = withTxCode ? Array.from({ length: TX_CODE_LENGTH }, () => randomInt(10)).join('') : undefined;
		const expiresAt = new Date(now + ttl * 1000);

		const offer = await Oid4vciOfferEntity.create({
			profileId: profile.id,
			configurationId: configuration.id,
			claims,
			externalReference: request.externalReference?.trim() || null,
			preAuthorizedCodeHash: sha256Base64Url(preAuthorizedCode),
			txCodeHash: txCode ? sha256Base64Url(txCode) : null,
			txCodeLength: txCode ? TX_CODE_LENGTH : null,
			expiresAt,
			validUntil: request.validUntil ? new Date(request.validUntil) : null,
			state: CredentialOfferState.CREATED,
		}).save();

		const credentialOfferUri = `${this.metadataService.getEndpoints(profile.slug).offers}/${offer.id}?${new URLSearchParams({ code: preAuthorizedCode })}`;
		const offerUri = `${profile.offerScheme}://?${new URLSearchParams({ credential_offer_uri: credentialOfferUri })}`;
		this.logger.log(`Offer ${offer.id} created for ${profile.slug}/${configuration.configurationId}`);
		return {
			offerId: offer.id,
			offerUri,
			credentialOfferUri,
			qrCodeDataUrl: await QRCode.toDataURL(offerUri, { errorCorrectionLevel: 'M', margin: 2, width: 320 }),
			txCode,
			expiresAt,
		};
	}

	/** State of an offer, for the third party. */
	async getOffer(profileId: string, offerId: string) {
		const offer = await Oid4vciOfferEntity.findOne({ where: { id: offerId, profileId }, relations: { configuration: true } });
		if (!offer) throw new NotFoundException('Offer not found');
		return {
			offerId: offer.id,
			credentialConfigurationId: offer.configuration.configurationId,
			state: this.effectiveState(offer),
			externalReference: offer.externalReference ?? undefined,
			expiresAt: offer.expiresAt,
			credentialId: offer.issuedCredentialId ?? undefined,
			createdAt: offer.createdAt,
		};
	}

	/** Offers of a profile, most recent first, for the admin UI. */
	async listForProfile(profileId: string, limit = 50) {
		const offers = await Oid4vciOfferEntity.find({
			where: { profileId },
			relations: { configuration: true },
			order: { createdAt: 'DESC' },
			take: limit,
		});
		return offers.map(offer => ({ ...offer, state: this.effectiveState(offer) }));
	}

	/**
	 * The credential offer object served at the credential offer URI. The code is checked
	 * against the stored hash; offers that cannot be redeemed anymore are not served.
	 */
	async getCredentialOfferObject(profile: Oid4vciProfileEntity, offerId: string, code: string | undefined) {
		const offer = await Oid4vciOfferEntity.findOne({ where: { id: offerId, profileId: profile.id }, relations: { configuration: true } });
		if (!offer || !code || !safeEqual(sha256Base64Url(code), offer.preAuthorizedCodeHash)) {
			throw new NotFoundException('Unknown credential offer');
		}
		if (this.effectiveState(offer) !== CredentialOfferState.CREATED) {
			throw new NotFoundException('This credential offer has expired or has already been used');
		}
		return {
			credential_issuer: this.metadataService.getEndpoints(profile.slug).issuer,
			credential_configuration_ids: [offer.configuration.configurationId],
			grants: {
				[PRE_AUTHORIZED_CODE_GRANT]: {
					'pre-authorized_code': code,
					...(offer.txCodeHash && {
						tx_code: {
							input_mode: 'numeric',
							length: offer.txCodeLength ?? TX_CODE_LENGTH,
							description: 'Enter the code you received from the issuer',
						},
					}),
				},
			},
		};
	}

	effectiveState(offer: Pick<Oid4vciOfferEntity, 'state' | 'expiresAt' | 'updatedAt'>): CredentialOfferState {
		const now = Date.now();
		if (offer.state === CredentialOfferState.CREATED && new Date(offer.expiresAt).getTime() < now) {
			return CredentialOfferState.EXPIRED;
		}
		if (offer.state === CredentialOfferState.TOKEN_ISSUED
			&& new Date(offer.updatedAt).getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000 < now) {
			return CredentialOfferState.EXPIRED;
		}
		return offer.state;
	}

	/** Marks the expired offers and purges their claims; deletes the expired nonces. */
	async purgeExpired(): Promise<void> {
		const now = new Date();
		const tokenDeadline = new Date(now.getTime() - ACCESS_TOKEN_TTL_SECONDS * 1000);
		const expiredCreated = await Oid4vciOfferEntity.update(
			{ state: CredentialOfferState.CREATED, expiresAt: LessThan(now) },
			{ state: CredentialOfferState.EXPIRED, claims: null },
		);
		const expiredTokens = await Oid4vciOfferEntity.update(
			{ state: CredentialOfferState.TOKEN_ISSUED, updatedAt: LessThan(tokenDeadline) },
			{ state: CredentialOfferState.EXPIRED, claims: null },
		);
		// claims never outlive a finished offer
		await Oid4vciOfferEntity.update(
			{ state: In([CredentialOfferState.CREDENTIAL_ISSUED, CredentialOfferState.EXPIRED]), claims: Not(IsNull()) },
			{ claims: null },
		);
		await Oid4vciNonceEntity.delete({ expiresAt: LessThan(now) });
		const count = (expiredCreated.affected ?? 0) + (expiredTokens.affected ?? 0);
		if (count > 0) this.logger.log(`${count} expired credential offer(s) purged`);
	}
}
