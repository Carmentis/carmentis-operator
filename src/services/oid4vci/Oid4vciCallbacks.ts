import { createHash, randomBytes } from 'node:crypto';
import { type CallbackContext, clientAuthenticationAnonymous } from '@openid4vc/oauth2';
import { createSignatureVerifier, decodeDidJwk, jwkThumbprint, X509Certificate } from '@cmts-dev/carmentis-sdk-vc';
import { base64url } from 'jose';
import type { IssuerKey } from './Oid4vciProfileService';

type Jwk = Record<string, unknown>;

const HASH_ALGORITHMS: Record<string, string> = {
	'sha-256': 'sha256',
	'sha-384': 'sha384',
	'sha-512': 'sha512',
};

/**
 * Verification key of a JWK. RSA keys do not tell which algorithm they sign with: the `alg` of
 * the token is added. The other key types carry their algorithm (curve, AKP `alg`).
 */
function verificationJwk(jwk: Jwk, alg: string): Jwk {
	return jwk.kty === 'RSA' ? { ...jwk, alg } : jwk;
}

/** Public key of a signer as described by the protocol libraries (`jwk`, `did:jwk`, `x5c`). */
function publicJwkOfSigner(signer: Parameters<CallbackContext['verifyJws']>[0]): Jwk {
	switch (signer.method) {
		case 'jwk':
			return signer.publicJwk as Jwk;
		case 'did':
			if (signer.didUrl.startsWith('did:jwk:')) return decodeDidJwk(signer.didUrl) as Jwk;
			throw new Error(`Unsupported DID method: ${signer.didUrl.split(':').slice(0, 2).join(':')}`);
		case 'x5c':
			return X509Certificate.parse(signer.x5c[0]).getPublicJwk() as Jwk;
		default:
			throw new Error(`Unsupported signer method: ${signer.method}`);
	}
}

/**
 * Cryptographic callbacks of the `@openid4vc` libraries, issuer side. Every algorithm the
 * Carmentis SDK supports is accepted, post-quantum included: verification goes through the SDK
 * VC, which delegates to the Carmentis JWK keys.
 *
 * @param issuerKey the key the issuer signs with (access tokens); absent for verification only
 * @param jwks the JWK Set of the issuer, served to the libraries without HTTP round trip
 */
export function createOid4vciCallbacks(
	issuerKey?: IssuerKey,
	jwks?: { uri: string; keys: Jwk[] },
): CallbackContext {
	return {
		hash: (data, alg) => {
			const algorithm = HASH_ALGORITHMS[alg.toLowerCase()];
			if (!algorithm) throw new Error(`Unsupported hash algorithm ${alg}`);
			return new Uint8Array(createHash(algorithm).update(typeof data === 'string' ? Buffer.from(data, 'utf8') : new Uint8Array(data)).digest());
		},
		generateRandom: (byteLength) => new Uint8Array(randomBytes(byteLength)),
		signJws: async (signer, { signingInputBytes }) => {
			if (!issuerKey) throw new Error('No signing key available');
			// the issuer key is designated by its JWK, or by its kid (JWK thumbprint)
			let requested: string | undefined;
			if (signer.method === 'jwk') requested = await jwkThumbprint(signer.publicJwk as any);
			else if (signer.method === 'custom') requested = (signer as { kid?: string }).kid;
			if (requested !== issuerKey.kid) throw new Error('The requested signer is not the key of the issuer');
			const signature = await issuerKey.signer.sign(signingInputBytes);
			return { signature: base64url.encode(signature), signerJwk: issuerKey.publicJwk as any };
		},
		verifyJws: async (signer, { signingInputBytes, signature }) => {
			let publicJwk: Jwk;
			try {
				publicJwk = publicJwkOfSigner(signer);
			} catch {
				return { verified: false };
			}
			try {
				const verifier = await createSignatureVerifier(verificationJwk(publicJwk, signer.alg) as any);
				const verified = await verifier.verify(signer.alg, signingInputBytes, base64url.decode(signature));
				return verified ? { verified: true, signerJwk: publicJwk as any } : { verified: false, signerJwk: publicJwk as any };
			} catch {
				return { verified: false, signerJwk: publicJwk as any };
			}
		},
		getJwks: (uri) => (jwks && uri === jwks.uri ? { keys: jwks.keys as any } : undefined),
		encryptJwe: () => {
			throw new Error('JWE encryption is not supported by the issuer');
		},
		decryptJwe: async () => ({ decrypted: false }),
		// client side only: the issuer never authenticates to another server
		clientAuthentication: clientAuthenticationAnonymous(),
	} as CallbackContext;
}
