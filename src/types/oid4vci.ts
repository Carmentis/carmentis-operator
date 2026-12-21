/**
 * Types shared by the OpenID4VCI issuance: the shape of the credential configurations an
 * administrator declares, stored as JSON in the database.
 */

/** Type of the value of a claim. A `date` is an ISO 8601 full-date string (YYYY-MM-DD). */
export enum ClaimValueType {
	STRING = 'string',
	NUMBER = 'number',
	BOOLEAN = 'boolean',
	DATE = 'date',
}

/** Name of a claim or of a credential in a given language. */
export interface LocalizedName {
	/** BCP 47 language tag, e.g. `en` or `fr-FR`. Absent for the default display. */
	locale?: string;
	name: string;
}

/**
 * A claim of a credential: a leaf of the claims tree. Nested objects are described by the
 * path (`['address', 'street']`); arrays of objects are not supported.
 */
export interface ClaimDefinition {
	/** Path of the claim in the credential, e.g. `['address', 'street']`. */
	path: string[];
	type: ClaimValueType;
	/** Whether the value is an array of values of `type`. */
	array: boolean;
	/** Whether the issuance request must provide the claim. */
	mandatory: boolean;
	/** Whether the holder may withhold the claim when presenting the credential. */
	selectivelyDisclosable: boolean;
	display: LocalizedName[];
}

/**
 * Selective disclosure of an intermediate object of the claims tree (e.g. `address`): when
 * disclosable, the holder can hide the whole object. Objects not listed are disclosable.
 */
export interface ObjectDisclosure {
	path: string[];
	selectivelyDisclosable: boolean;
}

/** How a wallet shows a credential (OpenID4VCI `credential_metadata.display`). */
export interface CredentialDisplay {
	locale?: string;
	name: string;
	description?: string;
	logoUri?: string;
	logoAltText?: string;
	backgroundColor?: string;
	textColor?: string;
	backgroundImageUri?: string;
}

/** How a wallet shows the issuer (OpenID4VCI issuer metadata `display`). */
export interface IssuerDisplay {
	locale?: string;
	name: string;
	logoUri?: string;
	logoAltText?: string;
}

/** Status of an issued credential, as published in the status list. */
export enum IssuedCredentialStatus {
	VALID = 'valid',
	SUSPENDED = 'suspended',
	/** Definitive. */
	REVOKED = 'revoked',
}

/** Lifecycle of a credential offer. */
export enum CredentialOfferState {
	/** Created by the third party, not redeemed yet. */
	CREATED = 'created',
	/** The wallet exchanged the pre-authorized code for an access token. */
	TOKEN_ISSUED = 'token_issued',
	/** The credential was issued: the offer cannot be used anymore. */
	CREDENTIAL_ISSUED = 'credential_issued',
	/** Expired before the credential was issued. */
	EXPIRED = 'expired',
}

/** Scheme of the credential offer URI given to the third party. */
export enum CredentialOfferScheme {
	OPENID_CREDENTIAL_OFFER = 'openid-credential-offer',
	HAIP = 'haip-vci',
}
