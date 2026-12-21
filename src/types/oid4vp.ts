/**
 * Types shared by the OpenID4VP verification: verifier profiles, presentation templates and
 * presentation requests.
 */

/** URI scheme of the links handed to the wallets. */
export enum PresentationRequestScheme {
	OPENID4VP = 'openid4vp',
	HAIP_VP = 'haip-vp',
}

/** Lifecycle of a presentation request. */
export enum PresentationStatus {
	/** Waiting for the wallet. */
	AWAITING = 'awaiting',
	/** The wallet answered with valid, trusted presentations satisfying the query. */
	ACCEPTED = 'accepted',
	/** The wallet declined, or its answer failed the verification. */
	REJECTED = 'rejected',
	/** Nobody answered before the expiration. */
	EXPIRED = 'expired',
}

/** Why a presentation was rejected. */
export enum PresentationRejectionReason {
	/** The wallet (or the user) refused to present credentials. */
	WALLET_DECLINED = 'wallet_declined',
	/** The response is not readable: bad encryption, missing or malformed vp_token, wrong state. */
	INVALID_RESPONSE = 'invalid_response',
	/** A signature (issuer, key binding) does not verify, or the issuer key cannot be resolved. */
	INVALID_SIGNATURE = 'invalid_signature',
	/** The issuer of a credential is not trusted by the verifier profile. */
	UNTRUSTED_ISSUER = 'untrusted_issuer',
	REVOKED = 'revoked',
	SUSPENDED = 'suspended',
	/** The status list of a credential could not be checked. */
	STATUS_UNAVAILABLE = 'status_unavailable',
	/** A credential or the presentation is expired or not yet valid. */
	EXPIRED_CREDENTIAL = 'expired_credential',
	/** Missing or invalid key binding, wrong nonce or audience. */
	INVALID_HOLDER_BINDING = 'invalid_holder_binding',
	/** The credentials are not bound to the holder key expected by the third party. */
	HOLDER_KEY_MISMATCH = 'holder_key_mismatch',
	/** The disclosed credentials do not satisfy the DCQL query. */
	QUERY_NOT_SATISFIED = 'query_not_satisfied',
	UNSUPPORTED_FORMAT = 'unsupported_format',
}

/** Rule of the verifier profile that made an issuer trusted. */
export enum IssuerTrustRule {
	/** The profile accepts any issuer whose signature verifies. */
	ANY = 'any',
	/** An issuer profile of this operator. */
	LOCAL = 'local',
	/** An issuer listed by the administrator. */
	LISTED = 'listed',
	/** An issuer certified by a trusted certification authority. */
	CERTIFICATE_AUTHORITY = 'certificate_authority',
}

/** Display of the verifier, shown by the wallets (`client_metadata`). */
export interface VerifierDisplay {
	name: string;
	logoUri?: string;
}

/** Holder key returned to the third party, in every usual form. */
export interface HolderKeyDescription {
	jwk: Record<string, unknown>;
	didJwk: string;
	/** RFC 7638 JWK thumbprint (base64url SHA-256). */
	thumbprint: string;
}

/** A verified credential of an accepted presentation. */
export interface PresentedCredential {
	/** Identifier of the DCQL credential query the credential answers. */
	queryId: string;
	format: string;
	/** Type of the credential (`vct`). */
	type?: string;
	issuer: string;
	/** Rule of the verifier profile that made the issuer trusted. */
	trustedBy: IssuerTrustRule;
	/** Disclosed claims, without the technical claims of the format (`cnf`, `_sd`...). */
	claims: Record<string, unknown>;
	issuedAt?: string;
	validUntil?: string;
	holder: HolderKeyDescription;
}

/** A verification failure, as recorded on a rejected presentation. */
export interface PresentationError {
	reason: string;
	message: string;
}

/** Whether an identifier is a did:jwk (possibly with a fragment). */
export function isDidJwk(value: unknown): boolean {
	return typeof value === 'string' && value.startsWith('did:jwk:');
}
