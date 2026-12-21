import { HttpException, Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import {
	Oauth2AuthorizationServer,
	Oauth2ResourceServer,
	SupportedAuthenticationScheme,
	setGlobalConfig,
} from '@openid4vc/oauth2';
import { Openid4vciIssuer, Openid4vciVersion } from '@openid4vc/openid4vci';
import {
	decodeDidJwk,
	encodeDidJwk,
	Jws,
	jwkThumbprint,
	SdJwtVcIssuer,
	toPublicJwk,
} from '@cmts-dev/carmentis-sdk-vc';
import { DataSource, MoreThan } from 'typeorm';
import { Oid4vciProfileEntity } from '../../entities/Oid4vciProfileEntity';
import { Oid4vciOfferEntity } from '../../entities/Oid4vciOfferEntity';
import { Oid4vciNonceEntity } from '../../entities/Oid4vciNonceEntity';
import { Oid4vciIssuedCredentialEntity } from '../../entities/Oid4vciIssuedCredentialEntity';
import { CredentialOfferState, IssuedCredentialStatus } from '../../types/oid4vci';
import { OperatorConfigService } from '../../config/services/operator-config.service';
import { Oid4vciAvailabilityService } from './Oid4vciAvailabilityService';
import { IssuerKey, Oid4vciProfileService } from './Oid4vciProfileService';
import { Oid4vciMetadataService, PRE_AUTHORIZED_CODE_GRANT } from './Oid4vciMetadataService';
import { Oid4vciCredentialSchemaService } from './Oid4vciCredentialSchemaService';
import { Oid4vciStatusListService } from './Oid4vciStatusListService';
import { createOid4vciCallbacks } from './Oid4vciCallbacks';
import {
	ACCESS_TOKEN_TTL_SECONDS,
	MAX_TX_CODE_ATTEMPTS,
	Oid4vciOfferService,
	safeEqual,
	sha256Base64Url,
} from './Oid4vciOfferService';

/** Validity of a `c_nonce`. */
export const NONCE_TTL_SECONDS = 300;

/** What a wallet-facing request looks like to the protocol libraries. */
export interface ProtocolRequest {
	/** Public URL of the endpoint, as called by the wallet (DPoP `htu`). */
	url: string;
	method: 'GET' | 'POST';
	headers: Headers;
}

/** HTTP response of a protocol endpoint. */
export interface ProtocolResponse {
	status: number;
	body: unknown;
	headers?: Record<string, string>;
}

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

/** An OAuth error response (RFC 6749 §5.2, OpenID4VCI §8.3.1). */
class ProtocolError extends Error {
	constructor(
		readonly error: string,
		readonly description: string,
		readonly status = 400,
		readonly headers: Record<string, string> = {},
	) {
		super(description);
	}
}

/**
 * Wallet-facing OpenID4VCI endpoints of the issuer profiles: token (pre-authorized code),
 * nonce and credential. The protocol messages are handled by the `@openid4vc` libraries, the
 * credentials are built and signed by the Carmentis SDK VC.
 */
@Injectable()
export class Oid4vciIssuanceService {
	private readonly logger = new Logger(Oid4vciIssuanceService.name);

	constructor(
		private readonly dataSource: DataSource,
		private readonly config: OperatorConfigService,
		private readonly availability: Oid4vciAvailabilityService,
		private readonly profileService: Oid4vciProfileService,
		private readonly metadataService: Oid4vciMetadataService,
		private readonly schemaService: Oid4vciCredentialSchemaService,
		private readonly statusListService: Oid4vciStatusListService,
		private readonly offerService: Oid4vciOfferService,
	) {
		// http public URLs are only accepted in dev mode (see Oid4vciAvailabilityService)
		if (config.isRunningInDevMode() && config.getPublicUrl()?.startsWith('http://')) {
			setGlobalConfig({ allowInsecureUrls: true });
		}
	}

	/** Token endpoint: exchanges a pre-authorized code (and its transaction code) for an access token. */
	async token(profile: Oid4vciProfileEntity, body: unknown, request: ProtocolRequest): Promise<ProtocolResponse> {
		return this.handle('token', async () => {
			this.assertProfileUsable(profile);
			const issuerKey = await this.profileService.getIssuerKey(profile);
			const authorizationServerMetadata = this.metadataService.getAuthorizationServerMetadata(profile) as any;
			const authorizationServer = new Oauth2AuthorizationServer({ callbacks: createOid4vciCallbacks(issuerKey) });

			const parsed = authorizationServer.parseAccessTokenRequest({
				accessTokenRequest: body as Record<string, unknown>,
				request,
				authorizationServerMetadata,
			});
			if (parsed.grant.grantType !== PRE_AUTHORIZED_CODE_GRANT) {
				throw new ProtocolError('unsupported_grant_type', 'Only the pre-authorized code grant is supported');
			}
			const grant = parsed.grant as { preAuthorizedCode: string; txCode?: string };

			const offer = await Oid4vciOfferEntity.findOneBy({
				profileId: profile.id,
				preAuthorizedCodeHash: sha256Base64Url(grant.preAuthorizedCode),
			});
			if (!offer || this.offerService.effectiveState(offer) !== CredentialOfferState.CREATED) {
				throw new ProtocolError('invalid_grant', 'Invalid, expired or already used pre-authorized code');
			}
			const expectedTxCode = await this.checkTxCode(offer, grant.txCode);

			const verified = await authorizationServer.verifyPreAuthorizedCodeAccessTokenRequest({
				grant: parsed.grant,
				accessTokenRequest: parsed.accessTokenRequest,
				request,
				expectedPreAuthorizedCode: grant.preAuthorizedCode,
				expectedTxCode,
				preAuthorizedCodeExpiresAt: offer.expiresAt,
				authorizationServerMetadata,
				dpop: {
					jwt: parsed.dpop?.jwt,
					required: profile.dpopRequired,
					allowedSigningAlgs: this.metadataService.getDpopAlgorithms(),
				},
				clientAttestation: {
					...parsed.clientAttestation,
					required: profile.walletAttestationRequired,
				},
			});

			// single use: only one request can move the offer forward
			const transition = await Oid4vciOfferEntity.update(
				{ id: offer.id, state: CredentialOfferState.CREATED },
				{ state: CredentialOfferState.TOKEN_ISSUED },
			);
			if (transition.affected !== 1) {
				throw new ProtocolError('invalid_grant', 'The pre-authorized code has already been used');
			}

			const issuerUrl = this.availability.getIssuerUrl(profile.slug);
			const nonce = await this.createNonce(profile);
			const accessTokenResponse = await authorizationServer.createAccessTokenResponse({
				audience: issuerUrl,
				authorizationServer: issuerUrl,
				expiresInSeconds: ACCESS_TOKEN_TTL_SECONDS,
				signer: { method: 'custom', alg: issuerKey.alg, kid: issuerKey.kid },
				subject: offer.id,
				dpop: verified.dpop ? { jwk: verified.dpop.jwk } : undefined,
				cNonce: nonce.value,
				cNonceExpiresIn: NONCE_TTL_SECONDS,
			});
			this.logger.log(`Access token issued for offer ${offer.id}`);
			return { status: 200, body: accessTokenResponse, headers: NO_STORE };
		});
	}

	/** Nonce endpoint: a fresh `c_nonce` for the proof of possession. */
	async nonce(profile: Oid4vciProfileEntity): Promise<ProtocolResponse> {
		return this.handle('nonce', async () => {
			this.availability.assertAvailable();
			const nonce = await this.createNonce(profile);
			const issuer = new Openid4vciIssuer({ callbacks: createOid4vciCallbacks() });
			const body = issuer.createNonceResponse({ cNonce: nonce.value, cNonceExpiresIn: NONCE_TTL_SECONDS });
			return { status: 200, body, headers: NO_STORE };
		});
	}

	/** Credential endpoint: checks the access token and the proof of possession, then issues the SD-JWT VC. */
	async credential(profile: Oid4vciProfileEntity, body: unknown, contentType: string | undefined, request: ProtocolRequest): Promise<ProtocolResponse> {
		return this.handle('credential', async () => {
			this.assertProfileUsable(profile);
			const issuerKey = await this.profileService.getIssuerKey(profile);
			const endpoints = this.metadataService.getEndpoints(profile.slug);
			const authorizationServerMetadata = this.metadataService.getAuthorizationServerMetadata(profile) as any;
			const callbacks = createOid4vciCallbacks(issuerKey, {
				uri: endpoints.jwks,
				keys: await this.profileService.getPublishedKeys(profile.id),
			});

			// access token (and DPoP binding)
			const resourceServer = new Oauth2ResourceServer({ callbacks });
			const { tokenPayload } = await resourceServer.verifyResourceRequest({
				request,
				resourceServer: endpoints.issuer,
				authorizationServers: [authorizationServerMetadata],
				allowedAuthenticationSchemes: profile.dpopRequired
					? [SupportedAuthenticationScheme.DPoP]
					: [SupportedAuthenticationScheme.DPoP, SupportedAuthenticationScheme.Bearer],
			});
			const offer = await Oid4vciOfferEntity.findOne({
				where: { id: String(tokenPayload.sub), profileId: profile.id },
				relations: { configuration: true },
			});
			if (!offer || this.offerService.effectiveState(offer) !== CredentialOfferState.TOKEN_ISSUED || !offer.claims) {
				throw new ProtocolError('invalid_token', 'The access token has already been used or has expired', 401, {
					'WWW-Authenticate': `${profile.dpopRequired ? 'DPoP' : 'Bearer'} error="invalid_token"`,
				});
			}
			const configuration = offer.configuration;

			// credential request
			const credentialIssuerMetadata = await this.metadataService.getCredentialIssuerMetadata(
				{ ...profile, credentialConfigurations: [configuration] } as Oid4vciProfileEntity,
				issuerKey,
			);
			const issuer = new Openid4vciIssuer({ callbacks });
			const issuerMetadata = {
				originalDraftVersion: Openid4vciVersion.V1,
				credentialIssuer: credentialIssuerMetadata,
				authorizationServers: [authorizationServerMetadata],
				knownCredentialConfigurations: issuer.getKnownCredentialConfigurationsSupported(credentialIssuerMetadata as any),
			} as any;
			const parsed = await issuer.parseCredentialRequest({
				issuerMetadata,
				credentialRequest: body as Record<string, unknown>,
				contentType: contentType ?? 'application/json',
			});
			if (parsed.credentialConfigurationId !== configuration.configurationId) {
				throw new ProtocolError('invalid_credential_request', `The access token only allows the credential configuration "${configuration.configurationId}"`);
			}
			const jwtProofs = parsed.proofs?.jwt ?? [];
			if (jwtProofs.length !== 1) {
				throw new ProtocolError('invalid_proof', 'Exactly one jwt proof of possession is expected');
			}
			const proofJwt = jwtProofs[0];

			// proof of possession of the holder key, bound to a single-use nonce
			const nonce = await this.consumeNonce(profile, proofJwt);
			const proof = await issuer.verifyCredentialRequestJwtProof({
				issuerMetadata,
				jwt: proofJwt,
				expectedNonce: nonce.value,
				nonceExpiresAt: nonce.expiresAt,
			});
			const proofAlg = String(proof.header.alg);
			if (!this.metadataService.getProofAlgorithms(configuration).includes(proofAlg)) {
				throw new ProtocolError('invalid_proof', `The proof algorithm ${proofAlg} is not accepted for this credential`);
			}
			const holderJwk = this.holderJwkOf(proof.signer);
			const holderThumbprint = await jwkThumbprint(holderJwk as any);

			const credential = await this.issue(profile, issuerKey, offer, holderJwk, holderThumbprint);
			const { credentialResponse } = await issuer.createCredentialResponse({
				credentialRequest: parsed,
				credentials: [{ credential }],
			});
			return { status: 200, body: credentialResponse, headers: NO_STORE };
		});
	}

	/** Builds, signs and records the credential; the claims of the offer are purged. */
	private async issue(
		profile: Oid4vciProfileEntity,
		issuerKey: IssuerKey,
		offer: Oid4vciOfferEntity,
		holderJwk: Record<string, unknown>,
		holderThumbprint: string,
	): Promise<string> {
		const configuration = offer.configuration;
		const claims = offer.claims!;
		const issuedAt = new Date();
		const validUntil = offer.validUntil
			? new Date(offer.validUntil)
			: new Date(issuedAt.getTime() + configuration.defaultValiditySeconds * 1000);

		// reserve a status index and consume the offer, atomically
		const record = await this.dataSource.transaction(async manager => {
			const { list, index } = await this.statusListService.allocate(profile.id, manager);
			const issued = await manager.save(manager.create(Oid4vciIssuedCredentialEntity, {
				profileId: profile.id,
				configurationId: configuration.id,
				vct: configuration.vct,
				statusListId: list.id,
				statusIndex: index,
				holderJwkThumbprint: holderThumbprint,
				status: IssuedCredentialStatus.VALID,
				externalReference: offer.externalReference ?? null,
				offerId: offer.id,
				issuedAt,
				expiresAt: validUntil,
			}));
			const consumed = await manager.update(
				Oid4vciOfferEntity,
				{ id: offer.id, state: CredentialOfferState.TOKEN_ISSUED },
				{ state: CredentialOfferState.CREDENTIAL_ISSUED, issuedCredentialId: issued.id, claims: null },
			);
			if (consumed.affected !== 1) {
				throw new ProtocolError('invalid_token', 'The access token has already been used', 401);
			}
			return { issued, list };
		});

		try {
			const credential = await new SdJwtVcIssuer(issuerKey.signer).issue({
				vct: configuration.vct,
				claims,
				disclosureFrame: this.schemaService.buildDisclosureFrame(configuration, claims) as any,
				issuer: this.availability.getIssuerUrl(profile.slug),
				kid: issuerKey.x5c ? undefined : issuerKey.kid,
				x5c: issuerKey.x5c,
				holder: { jwk: holderJwk as any },
				subject: encodeDidJwk(holderJwk as any),
				issuedAt,
				validUntil,
				status: { uri: this.statusListService.getUri(profile.slug, record.list.id), idx: record.issued.statusIndex },
			});
			this.logger.log(`Credential ${record.issued.id} issued (${profile.slug}/${configuration.configurationId})`);
			return credential.serialize();
		} catch (error) {
			// nothing was issued: the offer can be redeemed again with the same access token
			await Oid4vciIssuedCredentialEntity.delete(record.issued.id);
			await Oid4vciOfferEntity.update(
				{ id: offer.id },
				{ state: CredentialOfferState.TOKEN_ISSUED, issuedCredentialId: null, claims },
			);
			throw error;
		}
	}

	/**
	 * The transaction code to expect: the one sent when it matches the stored hash. Wrong codes
	 * are counted, and the offer is invalidated after too many of them.
	 */
	private async checkTxCode(offer: Oid4vciOfferEntity, txCode: string | undefined): Promise<string | undefined> {
		if (!offer.txCodeHash) return undefined;
		if (txCode === undefined) return '\u0000';
		if (safeEqual(sha256Base64Url(txCode), offer.txCodeHash)) return txCode;
		offer.failedTxCodeAttempts += 1;
		if (offer.failedTxCodeAttempts >= MAX_TX_CODE_ATTEMPTS) {
			offer.state = CredentialOfferState.EXPIRED;
			offer.claims = null;
			this.logger.warn(`Offer ${offer.id} invalidated after ${offer.failedTxCodeAttempts} wrong transaction codes`);
		}
		await offer.save();
		throw new ProtocolError('invalid_grant', 'Invalid transaction code');
	}

	private async createNonce(profile: Oid4vciProfileEntity): Promise<Oid4vciNonceEntity> {
		return Oid4vciNonceEntity.create({
			value: randomBytes(32).toString('base64url'),
			profileId: profile.id,
			expiresAt: new Date(Date.now() + NONCE_TTL_SECONDS * 1000),
		}).save();
	}

	/** Takes the nonce signed in a proof out of the store: a nonce is accepted once. */
	private async consumeNonce(profile: Oid4vciProfileEntity, proofJwt: string): Promise<Oid4vciNonceEntity> {
		let value: unknown;
		try {
			value = Jws.decode(proofJwt).payload.nonce;
		} catch {
			throw new ProtocolError('invalid_proof', 'The proof is not a valid JWT');
		}
		const invalidNonce = new ProtocolError('invalid_nonce', 'The proof must contain a fresh c_nonce from the nonce endpoint');
		if (typeof value !== 'string') throw invalidNonce;
		const nonce = await Oid4vciNonceEntity.findOneBy({ value, profileId: profile.id, expiresAt: MoreThan(new Date()) });
		if (!nonce) throw invalidNonce;
		const deleted = await Oid4vciNonceEntity.delete({ value });
		if (deleted.affected !== 1) throw invalidNonce;
		return nonce;
	}

	/** Public key of the holder, from the proof header (`jwk` or `kid: did:jwk`). */
	private holderJwkOf(signer: { method: string; publicJwk?: unknown; didUrl?: string }): Record<string, unknown> {
		try {
			if (signer.method === 'jwk' && signer.publicJwk) return toPublicJwk(signer.publicJwk as any) as Record<string, unknown>;
			if (signer.method === 'did' && signer.didUrl?.startsWith('did:jwk:')) {
				return toPublicJwk(decodeDidJwk(signer.didUrl)) as Record<string, unknown>;
			}
		} catch {
			// unsupported key type: reported below
		}
		throw new ProtocolError('invalid_proof', 'The proof must carry the holder key as jwk header or as did:jwk kid');
	}

	private assertProfileUsable(profile: Oid4vciProfileEntity): void {
		this.availability.assertAvailable();
		if (!profile.enabled) throw new ProtocolError('invalid_request', 'This credential issuer is disabled', 400);
	}

	/** Turns the errors into OAuth error responses. */
	private async handle(endpoint: string, run: () => Promise<ProtocolResponse>): Promise<ProtocolResponse> {
		try {
			return await run();
		} catch (error) {
			if (error instanceof ProtocolError) {
				this.logger.warn(`${endpoint}: ${error.error} - ${error.description}`);
				return {
					status: error.status,
					body: { error: error.error, error_description: error.description },
					headers: { ...NO_STORE, ...error.headers },
				};
			}
			const oauth = error as { errorResponse?: { error: string; error_description?: string }; status?: number };
			if (oauth?.errorResponse?.error) {
				this.logger.warn(`${endpoint}: ${oauth.errorResponse.error} - ${oauth.errorResponse.error_description ?? ''}`);
				return { status: oauth.status ?? 400, body: oauth.errorResponse, headers: NO_STORE };
			}
			const unauthorized = error as { wwwAuthenticateHeaders?: { error?: string; error_description?: string }[]; toHeaderValue?: () => string };
			if (Array.isArray(unauthorized?.wwwAuthenticateHeaders) && typeof unauthorized.toHeaderValue === 'function') {
				const header = unauthorized.wwwAuthenticateHeaders[0] ?? {};
				this.logger.warn(`${endpoint}: ${header.error ?? 'unauthorized'} - ${header.error_description ?? ''}`);
				return {
					status: 401,
					body: { error: header.error ?? 'invalid_token', error_description: header.error_description },
					headers: { ...NO_STORE, 'WWW-Authenticate': unauthorized.toHeaderValue() },
				};
			}
			if (error instanceof HttpException) {
				// configuration problems of the issuer (feature disabled, expired certificate...)
				const status = error.getStatus() === 404 ? 404 : 503;
				this.logger.warn(`${endpoint}: ${error.message}`);
				return {
					status,
					body: { error: status === 404 ? 'invalid_request' : 'temporarily_unavailable', error_description: error.message },
					headers: NO_STORE,
				};
			}
			this.logger.error(`${endpoint}: ${error instanceof Error ? error.stack ?? error.message : error}`);
			return { status: 500, body: { error: 'server_error', error_description: 'The credential issuer failed to handle the request' }, headers: NO_STORE };
		}
	}
}
