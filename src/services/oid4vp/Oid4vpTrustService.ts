import { Injectable, Logger } from '@nestjs/common';
import type { JWK } from 'jose';
import {
	createSignatureVerifier,
	DefaultKeyResolver,
	HttpStatusListFetcher,
	isSameKey,
	jwtVcIssuerMetadataUrl,
	type KeyResolutionMethod,
	type KeyResolutionOptions,
	type KeyResolver,
	type SignatureVerifier,
	type StatusListFetcher,
	type TrustContext,
	type TrustPolicy,
	validateCertificatePath,
	X509Certificate,
	X5cResolutionMethod,
	JwtVcIssuerMetadataResolutionMethod,
	decodeDidJwk,
} from '@cmts-dev/carmentis-sdk-vc';
import { Oid4vciProfileEntity } from '../../entities/Oid4vciProfileEntity';
import { Oid4vciProfileKeyEntity } from '../../entities/Oid4vciProfileKeyEntity';
import { Oid4vpProfileEntity } from '../../entities/Oid4vpProfileEntity';
import { OperatorConfigService } from '../../config/services/operator-config.service';
import { IssuerTrustRule, isDidJwk } from '../../types/oid4vp';
import { Oid4vciAvailabilityService, OID4VCI_PATH_PREFIX } from '../oid4vci/Oid4vciAvailabilityService';
import { Oid4vciStatusListService } from '../oid4vci/Oid4vciStatusListService';

const FETCH_TIMEOUT_MS = 10_000;

/** An issuer profile of this operator, with every key it has signed with. */
interface LocalIssuer {
	profileId: string;
	issuer: string;
	keys: { kid: string; jwk: JWK }[];
}

/** What the verification of one presentation needs: key resolution, trust and status lists. */
export interface VerificationTrust {
	keyResolver: KeyResolver;
	trust: TrustPolicy;
	statusListFetcher: StatusListFetcher;
	/** Rule that made each issuer trusted, filled while verifying. */
	trustedBy: Map<string, IssuerTrustRule>;
}

/**
 * Trust decisions of the verifier profiles.
 *
 * Issuer keys are resolved from the `x5c` certificate of the credential, from the JWT VC
 * Issuer Metadata of https issuers, or from the did:jwk; the issuers of this operator are
 * resolved from the database, without calling the operator itself. A credential is then
 * trusted when one of the rules of the profile matches:
 * - any issuer, when the profile accepts any issuer;
 * - a selected issuer profile of this operator, signing with one of its keys;
 * - a listed issuer, with its pinned key or certificate if any; without pinning, a key
 *   carried in `x5c` must be published in the issuer metadata;
 * - a chain up to a trusted certification authority, whose leaf certificate names the issuer
 *   (DNS name of its host, or URI prefix of its identifier).
 */
@Injectable()
export class Oid4vpTrustService {
	private readonly logger = new Logger(Oid4vpTrustService.name);

	constructor(
		private readonly config: OperatorConfigService,
		private readonly availability: Oid4vciAvailabilityService,
		private readonly statusListService: Oid4vciStatusListService,
	) {}

	async forProfile(profile: Oid4vpProfileEntity): Promise<VerificationTrust> {
		const localIssuers = await this.loadLocalIssuers();
		const trustedBy = new Map<string, IssuerTrustRule>();
		const allowHttp = this.config.isRunningInDevMode();
		const keyResolver = new DefaultKeyResolver([
			new LocalIssuerResolutionMethod(localIssuers),
			new X5cResolutionMethod(),
			new JwtVcIssuerMetadataResolutionMethod({ allowHttp, fetch: this.fetchWithTimeout }),
		]);
		const trust: TrustPolicy = {
			isTrustedIssuer: async (issuer, context) => {
				const rule = await this.findTrustRule(profile, localIssuers, issuer, context, allowHttp);
				if (rule) trustedBy.set(issuer, rule);
				return rule !== undefined;
			},
		};
		return { keyResolver, trust, statusListFetcher: this.statusListFetcher(), trustedBy };
	}

	private async findTrustRule(
		profile: Oid4vpProfileEntity,
		localIssuers: Map<string, LocalIssuer>,
		issuer: string,
		context: TrustContext,
		allowHttp: boolean,
	): Promise<IssuerTrustRule | undefined> {
		const key = context.issuerKey;
		if (!key) return undefined;

		const local = localIssuers.get(issuer);
		if (local && profile.trustedLocalIssuerIds.includes(local.profileId)) {
			for (const candidate of local.keys) {
				if (await isSameKey(candidate.jwk, key)) return IssuerTrustRule.LOCAL;
			}
		}

		for (const entry of profile.trustedIssuers ?? []) {
			if (entry.issuer !== issuer) continue;
			if (await this.matchesListedIssuer(entry, issuer, context, key, allowHttp)) return IssuerTrustRule.LISTED;
		}

		const authorities = (profile.trustedCas ?? []).map(authority => authority.pem);
		if (authorities.length > 0 && context.x5c && await validateCertificatePath(context.x5c, { trustAnchors: authorities })) {
			if (await certificateNamesIssuer(context.x5c[0], issuer)) return IssuerTrustRule.CERTIFICATE_AUTHORITY;
		}

		if (profile.trustAnyIssuer) return IssuerTrustRule.ANY;
		return undefined;
	}

	private async matchesListedIssuer(
		entry: { pinnedJwk?: Record<string, unknown> | null; pinnedCertificatePem?: string | null },
		issuer: string,
		context: TrustContext,
		key: JWK,
		allowHttp: boolean,
	): Promise<boolean> {
		if (entry.pinnedJwk && !(await isSameKey(entry.pinnedJwk as JWK, key))) return false;
		if (entry.pinnedCertificatePem) {
			if (!context.x5c || !(await validateCertificatePath(context.x5c, { trustAnchors: [entry.pinnedCertificatePem] }))) return false;
		}
		if (entry.pinnedJwk || entry.pinnedCertificatePem) return true;
		// not pinned: the key must belong to the issuer identifier
		if (isDidJwk(issuer)) return isSameKey(decodeDidJwk(issuer), key);
		if (!context.x5c) return true; // resolved from the issuer metadata
		return this.isPublishedByIssuer(issuer, key, allowHttp);
	}

	/** Whether the key is published in the JWT VC Issuer Metadata of the issuer. */
	private async isPublishedByIssuer(issuer: string, key: JWK, allowHttp: boolean): Promise<boolean> {
		try {
			if (!issuer.startsWith('https://') && !(allowHttp && issuer.startsWith('http://'))) return false;
			const metadata = await this.fetchJson(jwtVcIssuerMetadataUrl(issuer));
			if (metadata.issuer !== issuer) return false;
			let jwks = metadata.jwks as { keys?: JWK[] } | undefined;
			if (!jwks && typeof metadata.jwks_uri === 'string') jwks = await this.fetchJson(metadata.jwks_uri) as { keys?: JWK[] };
			for (const candidate of jwks?.keys ?? []) {
				if (await isSameKey(candidate, key)) return true;
			}
			return false;
		} catch (error) {
			this.logger.warn(`Cannot read the JWT VC Issuer Metadata of ${issuer}: ${error instanceof Error ? error.message : error}`);
			return false;
		}
	}

	/** Issuer profiles of this operator, by issuer identifier. */
	private async loadLocalIssuers(): Promise<Map<string, LocalIssuer>> {
		const result = new Map<string, LocalIssuer>();
		if (!this.availability.isAvailable()) return result;
		const [profiles, keys] = await Promise.all([Oid4vciProfileEntity.find(), Oid4vciProfileKeyEntity.find()]);
		for (const profile of profiles) {
			const issuer = this.availability.getIssuerUrl(profile.slug);
			result.set(issuer, {
				profileId: profile.id,
				issuer,
				keys: keys.filter(key => key.profileId === profile.id).map(key => ({ kid: key.kid, jwk: { ...key.publicJwk, alg: key.alg } as JWK })),
			});
		}
		return result;
	}

	/** Status lists: the ones of this operator are read from the database, the others over HTTP. */
	private statusListFetcher(): StatusListFetcher {
		const http = new HttpStatusListFetcher(this.fetchWithTimeout);
		return {
			fetch: async (uri: string) => {
				const local = this.parseLocalStatusListUri(uri);
				if (local) {
					const profile = await Oid4vciProfileEntity.findOneBy({ slug: local.slug });
					if (profile) return this.statusListService.getToken(profile, local.listId);
				}
				return http.fetch(uri);
			},
		};
	}

	private parseLocalStatusListUri(uri: string): { slug: string; listId: string } | undefined {
		if (!this.availability.isAvailable()) return undefined;
		const prefix = `${this.availability.getPublicUrl()}/${OID4VCI_PATH_PREFIX}/`;
		if (!uri.startsWith(prefix)) return undefined;
		const match = /^([^/]+)\/status\/([0-9a-f-]{36})$/i.exec(uri.slice(prefix.length));
		return match ? { slug: decodeURIComponent(match[1]), listId: match[2] } : undefined;
	}

	private readonly fetchWithTimeout = (input: string, init?: RequestInit): Promise<Response> =>
		fetch(input, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'error' });

	private async fetchJson(url: string): Promise<Record<string, unknown>> {
		const response = await this.fetchWithTimeout(url, { headers: { Accept: 'application/json' } });
		if (!response.ok) throw new Error(`${url} answered ${response.status}`);
		return await response.json() as Record<string, unknown>;
	}
}

/**
 * Keys of the issuer profiles of this operator, from the database: by `kid`, by the key of
 * the `x5c` leaf certificate, or the single key of the profile.
 */
class LocalIssuerResolutionMethod implements KeyResolutionMethod {
	constructor(private readonly issuers: Map<string, LocalIssuer>) {}

	isSupporting(identifier: string): boolean {
		return this.issuers.has(identifier);
	}

	async resolve(identifier: string, options?: KeyResolutionOptions): Promise<SignatureVerifier> {
		const issuer = this.issuers.get(identifier)!;
		const header = options?.header;
		let key: JWK | undefined;
		if (options?.kid ?? header?.kid) {
			key = issuer.keys.find(candidate => candidate.kid === (options?.kid ?? header?.kid))?.jwk;
		} else if (Array.isArray(header?.x5c) && header.x5c.length > 0) {
			const leaf = X509Certificate.parse(String(header.x5c[0])).getPublicJwk();
			for (const candidate of issuer.keys) {
				if (await isSameKey(candidate.jwk, leaf)) key = candidate.jwk;
			}
		} else if (issuer.keys.length === 1) {
			key = issuer.keys[0].jwk;
		}
		if (!key) throw new Error(`The key of the token is not a key of the issuer ${identifier}`);
		return createSignatureVerifier(key as any);
	}
}

/**
 * Whether the leaf certificate of a chain names the issuer: a DNS name equal to the host of an
 * https issuer, a URI prefix of the issuer identifier, or the key of a did:jwk issuer.
 */
async function certificateNamesIssuer(leafBase64: string, issuer: string): Promise<boolean> {
	const certificate = X509Certificate.parse(leafBase64);
	if (isDidJwk(issuer)) return certificate.certifies(decodeDidJwk(issuer));
	let host: string;
	try {
		host = new URL(issuer).hostname.toLowerCase();
	} catch {
		return false;
	}
	const { dns, uri } = certificate.getSubjectAltNames();
	if (dns.some(name => name.toLowerCase() === host)) return true;
	return uri.some(name => issuer === name || issuer.startsWith(name.endsWith('/') ? name : `${name}/`));
}
