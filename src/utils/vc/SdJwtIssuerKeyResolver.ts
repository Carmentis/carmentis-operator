import { decodeProtectedHeader, type JWK } from 'jose';
import {
	createSignatureVerifier,
	isSameKey,
	jwtVcIssuerMetadataUrl,
	X509Certificate,
} from '@cmts-dev/carmentis-sdk-vc';
import type { Verifier } from '@sd-jwt/core';
import { CryptoUtils } from '../CryptoUtils';

export interface SdJwtIssuerKeyResolverOptions {
	/** Accept http issuer URLs (dev only). */
	allowHttp?: boolean;
	fetch?: typeof fetch;
	timeoutMs?: number;
}

/**
 * Finds the key of the issuer of an SD-JWT VC (or of a status list token) and returns a
 * verifier for `@sd-jwt`:
 *
 * - `did:jwk` issuers: the key is the identifier itself;
 * - https issuers: the key is published in their JWT VC Issuer Metadata
 *   (`/.well-known/jwt-vc-issuer`), fetched over TLS, and selected by the `kid` of the token,
 *   by the `x5c` certificate of the token (which must certify one of the published keys), or
 *   as the single published key. An `x5c` alone is not trusted: without trust anchors anybody
 *   could certify a key under any name.
 */
export class SdJwtIssuerKeyResolver {
	constructor(private readonly options: SdJwtIssuerKeyResolverOptions = {}) {}

	/** Verifier of the tokens issued by `issuer`, for the given token (its header selects the key). */
	async verifierFor(issuer: string, token: string): Promise<Verifier> {
		if (issuer.startsWith('did:jwk:')) {
			const publicKey = await CryptoUtils.decodePublicSignatureKey(issuer);
			return CryptoUtils.createSdJwtVerifierFromPublicKey(publicKey);
		}
		if (!this.isSupportedUrl(issuer)) {
			throw new Error(`Unsupported issuer identifier "${issuer}": expected a did:jwk or an https URL`);
		}
		const header = decodeProtectedHeader(token.split('~')[0]);
		const alg = String(header.alg);
		const key = await this.findPublishedKey(issuer, header);
		const verifier = await createSignatureVerifier((key.alg ? key : { ...key, alg }) as any);
		return async (data: string, signature: string) =>
			verifier.verify(alg, new TextEncoder().encode(data), Buffer.from(signature, 'base64url'));
	}

	/**
	 * Verifier of the status list tokens of `issuer`. The key is resolved from each token, so a
	 * status list signed after a key rotation is still accepted.
	 */
	statusListVerifier(issuer: string): Verifier {
		return async (data: string, signature: string) => {
			const verifier = await this.verifierFor(issuer, `${data}.${signature}`);
			return verifier(data, signature);
		};
	}

	private isSupportedUrl(identifier: string): boolean {
		return identifier.startsWith('https://') || (this.options.allowHttp === true && identifier.startsWith('http://'));
	}

	private async findPublishedKey(issuer: string, header: { kid?: string; x5c?: string[] }): Promise<JWK> {
		const metadata = await this.fetchJson(jwtVcIssuerMetadataUrl(issuer));
		if (metadata.issuer !== issuer) throw new Error(`The JWT VC Issuer Metadata does not belong to ${issuer}`);
		let jwks = metadata.jwks as { keys?: JWK[] } | undefined;
		if (!jwks && typeof metadata.jwks_uri === 'string') {
			if (!this.isSupportedUrl(metadata.jwks_uri)) throw new Error('The jwks_uri of the issuer must be https');
			jwks = await this.fetchJson(metadata.jwks_uri) as { keys?: JWK[] };
		}
		const keys = Array.isArray(jwks?.keys) ? jwks.keys : [];

		if (header.kid) {
			const key = keys.find(candidate => candidate.kid === header.kid);
			if (key) return key;
			throw new Error(`The key ${header.kid} is not published by ${issuer}`);
		}
		if (Array.isArray(header.x5c) && header.x5c.length > 0) {
			const certificate = X509Certificate.parse(header.x5c[0]);
			if (!certificate.isValidAt(new Date())) throw new Error('The certificate of the issuer is not valid');
			const certified = certificate.getPublicJwk();
			for (const key of keys) {
				if (await isSameKey(key as any, certified as any)) return key;
			}
			throw new Error(`The certificate of the token does not certify a key published by ${issuer}`);
		}
		if (keys.length === 1) return keys[0];
		throw new Error(`Cannot tell which key of ${issuer} signed the token`);
	}

	private async fetchJson(url: string): Promise<Record<string, unknown>> {
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 10_000);
		try {
			const response = await (this.options.fetch ?? fetch)(url, { headers: { Accept: 'application/json' }, signal: controller.signal });
			if (!response.ok) throw new Error(`Cannot fetch ${url}: HTTP ${response.status}`);
			const body = await response.json();
			if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Error(`${url} is not a JSON object`);
			return body as Record<string, unknown>;
		} finally {
			clearTimeout(timeout);
		}
	}
}
