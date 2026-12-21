import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import * as QRCode from 'qrcode';
import { compactDecrypt, exportJWK, generateKeyPair, importJWK, type JWK } from 'jose';
import { LessThan } from 'typeorm';
import {
	decodeDidJwk,
	encodeDidJwk,
	isSameKey,
	Jws,
	jwkThumbprint,
	type Presentation,
	supportedJoseAlgorithms,
	toPublicJwk,
	VcSdk,
	type VerificationError,
	VerificationFailureReason,
} from '@cmts-dev/carmentis-sdk-vc';
import { Oid4vpPresentationEntity } from '../../entities/Oid4vpPresentationEntity';
import { Oid4vpProfileEntity } from '../../entities/Oid4vpProfileEntity';
import {
	HolderKeyDescription,
	IssuerTrustRule,
	PresentationError,
	PresentationRejectionReason,
	PresentationStatus,
	PresentedCredential,
	isDidJwk,
} from '../../types/oid4vp';
import { Oid4vciAvailabilityService } from '../oid4vci/Oid4vciAvailabilityService';
import { MAX_REQUEST_TTL_SECONDS, MIN_REQUEST_TTL_SECONDS, Oid4vpProfileService, parsePublicKey } from './Oid4vpProfileService';
import { Oid4vpTrustService } from './Oid4vpTrustService';

/** Path under which the OpenID4VP verifiers are served. */
export const OID4VP_PATH_PREFIX = 'oid4vp';
/** Audience of the request objects (OpenID4VP static discovery). */
const REQUEST_AUDIENCE = 'https://self-issued.me/v2';
const RESPONSE_ENCRYPTION_ALG = 'ECDH-ES';
const RESPONSE_ENCRYPTION_ENC = ['A128GCM', 'A256GCM'];
const CLOCK_TOLERANCE_SECONDS = 60;

export interface CreatePresentationRequest {
	/** Template of the profile (its `templateId`). */
	templateId?: string;
	/** DCQL query, when no template is used. */
	dcqlQuery?: unknown;
	/** Key the credentials must be bound to: a JWK or a did:jwk. */
	expectedHolderKey?: unknown;
	/** Where the wallet sends the user back (same-device flow). */
	redirectUri?: string;
	externalReference?: string;
	expiresInSeconds?: number;
}

export interface CreatedPresentation {
	presentationId: string;
	status: PresentationStatus;
	/** Link to open in the wallet (deep link / QR code). */
	requestUri: string;
	/** Where the wallet fetches the signed request object. */
	requestObjectUri: string;
	qrCodeDataUrl: string;
	expiresAt: Date;
}

/** What the third party gets back about a presentation. */
export interface PresentationView {
	presentationId: string;
	status: PresentationStatus;
	rejectionReason?: string;
	errors?: PresentationError[];
	templateId?: string;
	externalReference?: string;
	dcqlQuery: Record<string, unknown>;
	createdAt: Date;
	expiresAt: Date;
	requestFetchedAt?: Date;
	submittedAt?: Date;
	validatedAt?: Date;
	/** Key the credentials are bound to (accepted presentations). */
	holder?: HolderKeyDescription;
	/** Whether the holder key is the expected one, when the third party gave one. */
	holderKeyMatched?: boolean;
	/** Disclosed claims, by DCQL credential query id (first credential of each query). */
	claims?: Record<string, Record<string, unknown>>;
	credentials?: PresentedCredential[];
	/** Code appended to the redirect URI, to check the user coming back. */
	responseCode?: string;
}

export interface PresentationFilters {
	externalReference?: string;
	status?: PresentationStatus;
}

/** Answer to the wallet after its response. */
export interface WalletResponseResult {
	status: number;
	body: Record<string, unknown>;
}

/** Failure reasons of the SDK, mapped to the rejection reasons, most important first. */
const REASON_PRIORITY: [VerificationFailureReason, PresentationRejectionReason][] = [
	[VerificationFailureReason.REVOKED, PresentationRejectionReason.REVOKED],
	[VerificationFailureReason.SUSPENDED, PresentationRejectionReason.SUSPENDED],
	[VerificationFailureReason.UNTRUSTED_ISSUER, PresentationRejectionReason.UNTRUSTED_ISSUER],
	[VerificationFailureReason.INVALID_SIGNATURE, PresentationRejectionReason.INVALID_SIGNATURE],
	[VerificationFailureReason.UNRESOLVABLE_KEY, PresentationRejectionReason.INVALID_SIGNATURE],
	[VerificationFailureReason.UNSUPPORTED_ALGORITHM, PresentationRejectionReason.INVALID_SIGNATURE],
	[VerificationFailureReason.EXPIRED, PresentationRejectionReason.EXPIRED_CREDENTIAL],
	[VerificationFailureReason.NOT_YET_VALID, PresentationRejectionReason.EXPIRED_CREDENTIAL],
	[VerificationFailureReason.STATUS_UNAVAILABLE, PresentationRejectionReason.STATUS_UNAVAILABLE],
	[VerificationFailureReason.INVALID_HOLDER_BINDING, PresentationRejectionReason.INVALID_HOLDER_BINDING],
	[VerificationFailureReason.INVALID_NONCE, PresentationRejectionReason.INVALID_HOLDER_BINDING],
	[VerificationFailureReason.INVALID_AUDIENCE, PresentationRejectionReason.INVALID_HOLDER_BINDING],
	[VerificationFailureReason.UNSUPPORTED_FORMAT, PresentationRejectionReason.UNSUPPORTED_FORMAT],
	[VerificationFailureReason.QUERY_NOT_SATISFIED, PresentationRejectionReason.QUERY_NOT_SATISFIED],
	[VerificationFailureReason.MALFORMED, PresentationRejectionReason.INVALID_RESPONSE],
	[VerificationFailureReason.UNKNOWN, PresentationRejectionReason.INVALID_RESPONSE],
];

class RejectedResponse extends Error {
	constructor(readonly reason: PresentationRejectionReason, message: string) {
		super(message);
	}
}

/**
 * OpenID4VP presentations (HAIP): the third party asks for a presentation through the API,
 * the wallet fetches a signed request object (`x509_hash` client identifier), answers with an
 * encrypted `direct_post.jwt` response, which is verified (signatures, key binding, trust,
 * status, DCQL query) and stored for the third party.
 */
@Injectable()
export class Oid4vpPresentationService {
	private readonly logger = new Logger(Oid4vpPresentationService.name);

	constructor(
		private readonly availability: Oid4vciAvailabilityService,
		private readonly profileService: Oid4vpProfileService,
		private readonly trustService: Oid4vpTrustService,
	) {}

	async create(profileId: string, request: CreatePresentationRequest): Promise<CreatedPresentation> {
		this.availability.assertAvailable();
		const profile = await this.profileService.findById(profileId);
		if (!profile.enabled) throw new BadRequestException('This verifier is disabled');

		const hasTemplate = typeof request.templateId === 'string' && request.templateId !== '';
		if (hasTemplate === (request.dcqlQuery !== undefined && request.dcqlQuery !== null)) {
			throw new BadRequestException('Give either a templateId or a dcqlQuery');
		}
		let templateId: string | null = null;
		let dcqlQuery: Record<string, unknown>;
		if (hasTemplate) {
			const template = await this.profileService.findTemplateByTemplateId(profile.id, request.templateId!);
			if (!template.enabled) throw new BadRequestException(`The template "${template.templateId}" is disabled`);
			templateId = template.id;
			dcqlQuery = template.dcqlQuery;
		} else {
			dcqlQuery = this.profileService.validateDcqlQuery(request.dcqlQuery);
		}

		const expectedHolderJwk = request.expectedHolderKey !== undefined && request.expectedHolderKey !== null && request.expectedHolderKey !== ''
			? parsePublicKey(request.expectedHolderKey) as Record<string, unknown>
			: null;
		const redirectUri = request.redirectUri?.trim() || null;
		if (redirectUri && !isAllowedRedirect(redirectUri, profile.allowedRedirectUris)) {
			throw new BadRequestException('The redirectUri is not allowed by the verifier: add it to the allowed redirect URLs of the verifier');
		}
		const ttl = request.expiresInSeconds ?? profile.requestTtlSeconds;
		if (!Number.isInteger(ttl) || ttl < MIN_REQUEST_TTL_SECONDS || ttl > MAX_REQUEST_TTL_SECONDS) {
			throw new BadRequestException(`expiresInSeconds must be between ${MIN_REQUEST_TTL_SECONDS} and ${MAX_REQUEST_TTL_SECONDS}`);
		}
		// the verifier key must be usable now, not when the wallet comes back
		await this.profileService.getVerifierIdentity(profile);

		const { privateKey } = await generateKeyPair(RESPONSE_ENCRYPTION_ALG, { crv: 'P-256', extractable: true });
		const presentation = await Object.assign(new Oid4vpPresentationEntity(), {
			profileId: profile.id,
			templateId,
			dcqlQuery,
			externalReference: request.externalReference?.trim() || null,
			nonce: randomToken(),
			state: randomToken(),
			expectedHolderJwk,
			redirectUri,
			responseCode: redirectUri ? randomToken() : null,
			encryptionPrivateJwk: await exportJWK(privateKey),
			status: PresentationStatus.AWAITING,
			expiresAt: new Date(Date.now() + ttl * 1000),
		}).save();

		const { requestUri, requestObjectUri } = await this.requestLinks(profile, presentation.id);
		this.logger.log(`Presentation ${presentation.id} requested from ${profile.slug}`);
		return {
			presentationId: presentation.id,
			status: presentation.status,
			requestUri,
			requestObjectUri,
			qrCodeDataUrl: await QRCode.toDataURL(requestUri, { errorCorrectionLevel: 'M', margin: 2, width: 320 }),
			expiresAt: presentation.expiresAt,
		};
	}

	/** Link to give to the wallet, and the URL of the request object. */
	async requestLinks(profile: Oid4vpProfileEntity, presentationId: string) {
		const { clientId } = await this.profileService.getVerifierIdentity(profile);
		const requestObjectUri = `${this.verifierUrl(profile.slug)}/requests/${presentationId}`;
		const requestUri = `${profile.requestScheme}://?${new URLSearchParams({ client_id: clientId, request_uri: requestObjectUri })}`;
		return { requestUri, requestObjectUri };
	}

	/** Signed request object, fetched by the wallet from the `request_uri`. */
	async getRequestObject(slug: string, presentationId: string): Promise<string> {
		const profile = await this.profileService.findBySlug(slug);
		const presentation = await this.findOpen(profile.id, presentationId);
		const identity = await this.profileService.getVerifierIdentity(profile);
		const encryptionJwk = await this.publicEncryptionJwk(presentation);
		const algorithms = [...supportedJoseAlgorithms()];
		const now = Math.floor(Date.now() / 1000);
		const payload = {
			iss: identity.clientId,
			aud: REQUEST_AUDIENCE,
			iat: now,
			exp: Math.floor(new Date(presentation.expiresAt).getTime() / 1000),
			client_id: identity.clientId,
			response_type: 'vp_token',
			response_mode: 'direct_post.jwt',
			response_uri: `${this.verifierUrl(profile.slug)}/responses/${presentation.id}`,
			nonce: presentation.nonce,
			state: presentation.state,
			dcql_query: presentation.dcqlQuery,
			client_metadata: {
				client_name: profile.display?.name ?? profile.name,
				...(profile.display?.logoUri && { logo_uri: profile.display.logoUri }),
				jwks: { keys: [encryptionJwk] },
				encrypted_response_enc_values_supported: RESPONSE_ENCRYPTION_ENC,
				vp_formats_supported: {
					'dc+sd-jwt': { 'sd-jwt_alg_values': algorithms, 'kb-jwt_alg_values': algorithms },
				},
			},
		};
		const jwt = await Jws.sign({ typ: 'oauth-authz-req+jwt', x5c: identity.x5c }, payload, identity.signer);
		if (!presentation.requestFetchedAt) {
			await Oid4vpPresentationEntity.update(presentation.id, { requestFetchedAt: new Date() });
		}
		return jwt;
	}

	/** Response of the wallet (`direct_post.jwt` form), verified and stored. */
	async handleWalletResponse(slug: string, presentationId: string, form: Record<string, unknown>): Promise<WalletResponseResult> {
		const profile = await this.profileService.findBySlug(slug);
		let presentation: Oid4vpPresentationEntity;
		try {
			presentation = await this.findOpen(profile.id, presentationId);
		} catch (error) {
			return { status: 400, body: { error: 'invalid_request', error_description: error instanceof Error ? error.message : 'Unknown request' } };
		}
		// A response that cannot be authenticated (not decryptable with the key of the request, or
		// answering another state) does not close the request: anyone having seen the QR code
		// could otherwise make it fail.
		let payload: Record<string, unknown>;
		try {
			payload = await this.readResponsePayload(presentation, form);
		} catch (error) {
			this.logger.warn(`Unreadable response to presentation ${presentation.id}: ${error instanceof Error ? error.message : error}`);
			return { status: 400, body: { error: 'invalid_request', error_description: error instanceof Error ? error.message : 'Unreadable response' } };
		}
		const submittedAt = new Date();
		try {
			if (typeof payload.error === 'string') {
				const description = typeof payload.error_description === 'string' ? `: ${payload.error_description}` : '';
				throw new RejectedResponse(PresentationRejectionReason.WALLET_DECLINED, `The wallet answered ${payload.error}${description}`);
			}
			const outcome = await this.verify(profile, presentation, payload);
			await this.close(presentation, {
				status: PresentationStatus.ACCEPTED,
				submittedAt,
				validatedAt: new Date(),
				credentials: outcome.credentials,
				holderThumbprint: outcome.credentials[0]?.holder.thumbprint ?? null,
				errors: null,
				rejectionReason: null,
			});
			this.logger.log(`Presentation ${presentation.id} accepted`);
		} catch (error) {
			const rejected = error instanceof RejectedResponse
				? error
				: new RejectedResponse(PresentationRejectionReason.INVALID_RESPONSE, error instanceof Error ? error.message : String(error));
			const errors = (error as { errors?: PresentationError[] }).errors ?? [{ reason: rejected.reason, message: rejected.message }];
			await this.close(presentation, {
				status: PresentationStatus.REJECTED,
				submittedAt,
				validatedAt: new Date(),
				rejectionReason: rejected.reason,
				errors,
				credentials: null,
			});
			this.logger.log(`Presentation ${presentation.id} rejected: ${rejected.reason}`);
		}
		const body: Record<string, unknown> = {};
		if (presentation.redirectUri) {
			const url = new URL(presentation.redirectUri);
			url.searchParams.set('presentation_id', presentation.id);
			if (presentation.responseCode) url.searchParams.set('response_code', presentation.responseCode);
			body.redirect_uri = url.toString();
		}
		return { status: 200, body };
	}

	async get(profileId: string, presentationId: string): Promise<PresentationView> {
		const presentation = await Oid4vpPresentationEntity.findOne({ where: { id: presentationId, profileId }, relations: { template: true } });
		if (!presentation) throw new NotFoundException('Presentation not found');
		await this.expireIfOverdue(presentation);
		return this.toView(presentation);
	}

	async list(profileId: string, filters: PresentationFilters = {}, limit = 100): Promise<{ items: PresentationView[]; total: number }> {
		await this.expireOverdue();
		const where = {
			profileId,
			...(filters.externalReference && { externalReference: filters.externalReference }),
			...(filters.status && { status: filters.status }),
		};
		const [items, total] = await Oid4vpPresentationEntity.findAndCount({
			where,
			relations: { template: true },
			order: { createdAt: 'DESC' },
			take: limit,
		});
		return { items: items.map(item => this.toView(item, false)), total };
	}

	async delete(profileId: string, presentationId: string): Promise<void> {
		const result = await Oid4vpPresentationEntity.delete({ id: presentationId, profileId });
		if (!result.affected) throw new NotFoundException('Presentation not found');
	}

	/** Marks the requests nobody answered in time as expired, and drops their keys. */
	async expireOverdue(): Promise<number> {
		const result = await Oid4vpPresentationEntity.update(
			{ status: PresentationStatus.AWAITING, expiresAt: LessThan(new Date()) },
			{ status: PresentationStatus.EXPIRED, encryptionPrivateJwk: null },
		);
		return result.affected ?? 0;
	}

	/** Base URL of the endpoints of a verifier: `<public_url>/oid4vp/<slug>`. */
	verifierUrl(slug: string): string {
		return `${this.availability.getPublicUrl()}/${OID4VP_PATH_PREFIX}/${encodeURIComponent(slug)}`;
	}

	toView(presentation: Oid4vpPresentationEntity, withClaims = true): PresentationView {
		const credentials = presentation.credentials ?? undefined;
		const holder = credentials?.[0]?.holder;
		const claims = credentials && withClaims
			? Object.fromEntries(credentials.map(credential => [credential.queryId, credential.claims]).reverse())
			: undefined;
		return {
			presentationId: presentation.id,
			status: presentation.status,
			rejectionReason: presentation.rejectionReason ?? undefined,
			errors: presentation.errors ?? undefined,
			templateId: presentation.template?.templateId,
			externalReference: presentation.externalReference ?? undefined,
			dcqlQuery: presentation.dcqlQuery,
			createdAt: presentation.createdAt,
			expiresAt: presentation.expiresAt,
			requestFetchedAt: presentation.requestFetchedAt ?? undefined,
			submittedAt: presentation.submittedAt ?? undefined,
			validatedAt: presentation.validatedAt ?? undefined,
			holder,
			holderKeyMatched: !presentation.expectedHolderJwk ? undefined
				: presentation.status === PresentationStatus.ACCEPTED ? true
					: presentation.rejectionReason === PresentationRejectionReason.HOLDER_KEY_MISMATCH ? false : undefined,
			claims,
			credentials: withClaims ? credentials : undefined,
			responseCode: presentation.responseCode ?? undefined,
		};
	}

	// --- internals ---

	private async findOpen(profileId: string, presentationId: string): Promise<Oid4vpPresentationEntity> {
		const presentation = await Oid4vpPresentationEntity.findOneBy({ id: presentationId, profileId });
		if (!presentation) throw new NotFoundException('Unknown presentation request');
		await this.expireIfOverdue(presentation);
		if (presentation.status !== PresentationStatus.AWAITING) {
			throw new BadRequestException(`This presentation request is ${presentation.status}`);
		}
		return presentation;
	}

	private async expireIfOverdue(presentation: Oid4vpPresentationEntity): Promise<void> {
		if (presentation.status === PresentationStatus.AWAITING && new Date(presentation.expiresAt).getTime() < Date.now()) {
			presentation.status = PresentationStatus.EXPIRED;
			presentation.encryptionPrivateJwk = null;
			await Oid4vpPresentationEntity.update(presentation.id, { status: PresentationStatus.EXPIRED, encryptionPrivateJwk: null });
		}
	}

	/** Closes a request (only once: a concurrent response loses). */
	private async close(presentation: Oid4vpPresentationEntity, values: Partial<Oid4vpPresentationEntity>): Promise<void> {
		const result = await Oid4vpPresentationEntity.update(
			{ id: presentation.id, status: PresentationStatus.AWAITING },
			{ ...values, encryptionPrivateJwk: null } as any,
		);
		if (!result.affected) throw new BadRequestException('This presentation request has already been answered');
	}

	private async publicEncryptionJwk(presentation: Oid4vpPresentationEntity): Promise<JWK> {
		const { d: _d, ...publicJwk } = presentation.encryptionPrivateJwk as JWK;
		return { ...publicJwk, kid: await jwkThumbprint(publicJwk), use: 'enc', alg: RESPONSE_ENCRYPTION_ALG };
	}

	/** Decrypts the response; only error responses may come unencrypted. */
	private async readResponsePayload(presentation: Oid4vpPresentationEntity, form: Record<string, unknown>): Promise<Record<string, unknown>> {
		let payload: Record<string, unknown>;
		if (typeof form.response === 'string') {
			try {
				const key = await importJWK({ ...(presentation.encryptionPrivateJwk as JWK), alg: RESPONSE_ENCRYPTION_ALG }, RESPONSE_ENCRYPTION_ALG);
				const { plaintext, protectedHeader } = await compactDecrypt(form.response, key, {
					keyManagementAlgorithms: [RESPONSE_ENCRYPTION_ALG],
					contentEncryptionAlgorithms: RESPONSE_ENCRYPTION_ENC,
				});
				if (protectedHeader.kid && protectedHeader.kid !== (await this.publicEncryptionJwk(presentation)).kid) {
					throw new Error('unknown encryption key');
				}
				payload = JSON.parse(new TextDecoder().decode(plaintext));
			} catch (error) {
				throw new RejectedResponse(PresentationRejectionReason.INVALID_RESPONSE, `The encrypted response cannot be read: ${error instanceof Error ? error.message : error}`);
			}
		} else if (typeof form.error === 'string') {
			payload = form;
		} else {
			throw new RejectedResponse(PresentationRejectionReason.INVALID_RESPONSE, 'The response must be encrypted (direct_post.jwt)');
		}
		if (payload.state !== presentation.state) {
			throw new RejectedResponse(PresentationRejectionReason.INVALID_RESPONSE, 'The response does not answer this request (state)');
		}
		return payload;
	}

	private async verify(profile: Oid4vpProfileEntity, presentation: Oid4vpPresentationEntity, payload: Record<string, unknown>) {
		let vpToken = payload.vp_token;
		if (typeof vpToken === 'string') {
			try {
				vpToken = JSON.parse(vpToken);
			} catch {
				throw new RejectedResponse(PresentationRejectionReason.INVALID_RESPONSE, 'The vp_token is not a JSON object');
			}
		}
		if (typeof vpToken !== 'object' || vpToken === null || Array.isArray(vpToken)) {
			throw new RejectedResponse(PresentationRejectionReason.INVALID_RESPONSE, 'The response has no vp_token');
		}

		const { clientId } = await this.profileService.getVerifierIdentity(profile);
		const trust = await this.trustService.forProfile(profile);
		const run = (checkStatus: boolean) => new VcSdk({
			keyResolver: trust.keyResolver,
			trust: trust.trust,
			checkStatus,
			statusListFetcher: trust.statusListFetcher,
			clockToleranceSeconds: CLOCK_TOLERANCE_SECONDS,
		}).verifyVpToken(vpToken as Record<string, unknown>, { query: presentation.dcqlQuery, nonce: presentation.nonce, audience: clientId });

		let result = await run(true);
		const ignored = (error: VerificationError) =>
			(error.reason === VerificationFailureReason.SUSPENDED && !profile.rejectSuspended)
			|| (error.reason === VerificationFailureReason.STATUS_UNAVAILABLE && !profile.rejectUnavailableStatus);
		if (!result.valid && result.errors.every(ignored)) {
			// the status problems are accepted by the profile: verify the rest without them
			result = await run(false);
		}
		if (!result.valid) throw rejection(result.errors);

		const credentials: PresentedCredential[] = [];
		for (const [queryId, presentations] of Object.entries(result.presentations)) {
			for (const item of presentations as Presentation[]) {
				for (const credential of item.getCredentials()) {
					const holderJwk = holderKeyOf(credential.getHolderBinding());
					if (!holderJwk) throw new RejectedResponse(PresentationRejectionReason.INVALID_HOLDER_BINDING, 'A credential is not bound to a holder key');
					if (presentation.expectedHolderJwk && !(await isSameKey(holderJwk, presentation.expectedHolderJwk as JWK))) {
						throw new RejectedResponse(PresentationRejectionReason.HOLDER_KEY_MISMATCH, 'The credentials are not bound to the expected holder key');
					}
					const issuer = credential.getIssuer();
					credentials.push({
						queryId,
						format: credential.getFormat(),
						type: credential.getTypes()[0],
						issuer,
						trustedBy: trust.trustedBy.get(issuer) ?? IssuerTrustRule.ANY,
						claims: credential.getClaims(),
						issuedAt: credential.getIssuedAt()?.toISOString(),
						validUntil: credential.getValidUntil()?.toISOString(),
						holder: await describeHolderKey(holderJwk),
					});
				}
			}
		}
		if (credentials.length === 0) throw new RejectedResponse(PresentationRejectionReason.QUERY_NOT_SATISFIED, 'No credential was presented');
		return { credentials };
	}
}

/** Builds the rejection of a failed verification: its main reason and every error. */
function rejection(errors: VerificationError[]): RejectedResponse & { errors: PresentationError[] } {
	const reason = REASON_PRIORITY.find(([sdkReason]) => errors.some(error => error.reason === sdkReason))?.[1]
		?? PresentationRejectionReason.INVALID_RESPONSE;
	const rejected = new RejectedResponse(reason, errors.map(error => error.message).join('; ')) as RejectedResponse & { errors: PresentationError[] };
	rejected.errors = errors.map(error => ({ reason: error.reason, message: error.message }));
	return rejected;
}

function holderKeyOf(binding: { jwk: JWK } | { kid: string } | undefined): JWK | undefined {
	if (!binding) return undefined;
	if ('jwk' in binding) return toPublicJwk(binding.jwk);
	if (isDidJwk(binding.kid)) return decodeDidJwk(binding.kid.split('#')[0]);
	return undefined;
}

export async function describeHolderKey(jwk: JWK): Promise<HolderKeyDescription> {
	const publicJwk = toPublicJwk(jwk);
	return { jwk: publicJwk as Record<string, unknown>, didJwk: encodeDidJwk(publicJwk), thumbprint: await jwkThumbprint(publicJwk) };
}

/** Whether a redirect URI is allowed: exact match, or below an allowed prefix ending with `/`. */
export function isAllowedRedirect(uri: string, allowed: string[]): boolean {
	let parsed: URL;
	try {
		parsed = new URL(uri);
	} catch {
		return false;
	}
	if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
	return allowed.some(entry => uri === entry || (entry.endsWith('/') && uri.startsWith(entry)));
}

function randomToken(): string {
	return randomBytes(32).toString('base64url');
}

