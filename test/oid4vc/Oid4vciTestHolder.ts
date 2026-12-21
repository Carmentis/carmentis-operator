import { JwkPrivateSignatureKey } from '@cmts-dev/carmentis-sdk-core';
import { createSigner, jwkThumbprint, type Signer } from '@cmts-dev/carmentis-sdk-vc';
import { Openid4vciClient } from '@openid4vc/openid4vci';
import { base64url } from 'jose';
import { createOid4vciCallbacks } from '../../src/services/oid4vci/Oid4vciCallbacks';

/** A minimal holder, built on the official OpenID4VCI client library (as Carmentis Desk). */
export class Oid4vciTestHolder {
	private readonly signers = new Map<string, Signer>();
	private readonly client: Openid4vciClient;

	constructor() {
		const verification = createOid4vciCallbacks();
		this.client = new Openid4vciClient({
			callbacks: {
				...verification,
				fetch,
				signJws: async (signer: any, { signingInputBytes }: { signingInputBytes: Uint8Array }) => {
					const key = this.signers.get(await jwkThumbprint(signer.publicJwk));
					if (!key) throw new Error('unknown holder key');
					return { signature: base64url.encode(await key.sign(signingInputBytes)), signerJwk: signer.publicJwk };
				},
			} as any,
		});
	}

	async addKey(algorithm: string): Promise<{ signer: Signer; publicJwk: Record<string, unknown> }> {
		const signer = await createSigner(await JwkPrivateSignatureKey.gen(algorithm as any));
		const publicJwk = await signer.getPublicJwk() as Record<string, unknown>;
		this.signers.set(await jwkThumbprint(publicJwk as any), signer);
		return { signer, publicJwk };
	}

	async receive(offerUri: string, txCode: string | undefined, holderAlgorithm: string) {
		const offer = await this.client.resolveCredentialOffer(offerUri);
		const issuerMetadata = await this.client.resolveIssuerMetadata(offer.credential_issuer);
		const dpopKey = await this.addKey('ES256');
		const { accessTokenResponse, dpop } = await this.client.retrievePreAuthorizedCodeAccessTokenFromOffer({
			credentialOffer: offer,
			issuerMetadata,
			txCode,
			dpop: { signer: { method: 'jwk', alg: 'ES256', publicJwk: dpopKey.publicJwk as any } },
		});
		const holderKey = await this.addKey(holderAlgorithm);
		const configurationId = offer.credential_configuration_ids[0];
		const { c_nonce } = await this.client.requestNonce({ issuerMetadata });
		const { jwt } = await this.client.createCredentialRequestJwtProof({
			issuerMetadata,
			credentialConfigurationId: configurationId,
			signer: { method: 'jwk', alg: holderAlgorithm, publicJwk: holderKey.publicJwk as any },
			nonce: c_nonce,
		});
		const { credentialResponse } = await this.client.retrieveCredentials({
			issuerMetadata,
			credentialConfigurationId: configurationId,
			accessToken: accessTokenResponse.access_token,
			dpop,
			proofs: { jwt: [jwt] },
		});
		const entry = credentialResponse.credentials?.[0] as { credential: string };
		return { credential: entry.credential, holderJwk: holderKey.publicJwk, holderSigner: holderKey.signer, issuerMetadata, accessTokenResponse };
	}
}
