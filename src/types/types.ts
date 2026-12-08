import * as v from "valibot";

export enum PrivateKeyObjectType {
	SEED = "SEED",
	JWK = "JWK",
	/** The private key lives in a Carmentis KMS wallet and never leaves the server. */
	KMS = "KMS",
	// any other key types should be represented here
}


export const SeedableKeySchema = v.object({
	keyType: v.literal(PrivateKeyObjectType.SEED),


	/**
	 * Identifier of the private key scheme.
	 */
	schemeId: v.number(),

	/**
	 * The passphrase from which the seed is derived (using BIP39).
	 *
	 * The passphrase is optional.
	 */
	passphrase: v.optional(v.string()),

	/**
	 * The seed from which the private key is derived.
	 */
	seed: v.string(),
});

export const JwkKeySchema = v.object({
	keyType: v.literal(PrivateKeyObjectType.JWK),

	/**
	 * The private JWK (RFC 7517), including its private members.
	 */
	jwk: v.record(v.string(), v.unknown()),
})


/**
 * A key held by a Carmentis KMS wallet. Signatures are made by the KMS.
 */
export const KmsKeySchema = v.object({
	keyType: v.literal(PrivateKeyObjectType.KMS),

	/** URL of the KMS (copied here so the wallet keeps working if the server leaves the configuration). */
	serverUrl: v.string(),

	/** Identifier of the wallet on the KMS. */
	kmsWalletId: v.string(),

	/** Wallet API key (`wlt_…`), used to sign. The KMS returns it only once. */
	apiKey: v.string(),

	/** Plugin that generated the private key. */
	pluginId: v.string(),

	label: v.optional(v.string()),

	/** Public JWK of the wallet key, cached to avoid a request at each load. */
	publicJwk: v.optional(v.record(v.string(), v.unknown())),

	/**
	 * Admin key of the KMS wallet, used to sign administration requests (deletion).
	 * Absent when the wallet was created by the KMS administrator.
	 */
	adminKey: v.optional(v.object({
		schemeId: v.number(),
		seed: v.string(),
	})),
})

export type KmsKeyObject = v.InferOutput<typeof KmsKeySchema>

export const PrivateKeyObjectSchema = v.variant("keyType", [
	SeedableKeySchema,
	JwkKeySchema,
	KmsKeySchema,
])

export type PrivateKeyObject = v.InferOutput<typeof PrivateKeyObjectSchema>
