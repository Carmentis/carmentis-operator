import { Injectable } from '@nestjs/common';
import { supportedJoseAlgorithms } from '@cmts-dev/carmentis-sdk-vc';
import { Oid4vciProfileEntity } from '../../entities/Oid4vciProfileEntity';
import { Oid4vciCredentialConfigurationEntity } from '../../entities/Oid4vciCredentialConfigurationEntity';
import { Oid4vciAvailabilityService } from './Oid4vciAvailabilityService';
import { IssuerKey, Oid4vciProfileService } from './Oid4vciProfileService';
import { Oid4vciCredentialSchemaService } from './Oid4vciCredentialSchemaService';

/** Format of the credentials issued by the operator. */
export const SD_JWT_VC_FORMAT = 'dc+sd-jwt';

export const PRE_AUTHORIZED_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:pre-authorized_code';

/** HAIP mandates ES256 support: it is always accepted. */
const MANDATORY_ALG = 'ES256';

/** Endpoints of the issuer of a profile. */
export interface IssuerEndpoints {
	issuer: string;
	credential: string;
	nonce: string;
	token: string;
	jwks: string;
	offers: string;
	status: string;
}

/**
 * Metadata of the issuers: OpenID4VCI credential issuer metadata, OAuth authorization server
 * metadata (each issuer is its own authorization server) and JWT VC Issuer Metadata.
 */
@Injectable()
export class Oid4vciMetadataService {
	constructor(
		private readonly availability: Oid4vciAvailabilityService,
		private readonly profileService: Oid4vciProfileService,
		private readonly schemaService: Oid4vciCredentialSchemaService,
	) {}

	getEndpoints(slug: string): IssuerEndpoints {
		const issuer = this.availability.getIssuerUrl(slug);
		return {
			issuer,
			credential: `${issuer}/credential`,
			nonce: `${issuer}/nonce`,
			token: `${issuer}/token`,
			jwks: `${issuer}/jwks`,
			offers: `${issuer}/offers`,
			status: `${issuer}/status`,
		};
	}

	/** Algorithms accepted for the proof of possession of the holder key of a configuration. */
	getProofAlgorithms(configuration: Pick<Oid4vciCredentialConfigurationEntity, 'allowedProofAlgs'>): string[] {
		const all = supportedJoseAlgorithms();
		const allowed = configuration.allowedProofAlgs?.length
			? configuration.allowedProofAlgs.filter(alg => all.includes(alg))
			: [...all];
		return [MANDATORY_ALG, ...allowed.filter(alg => alg !== MANDATORY_ALG)];
	}

	/** Algorithms accepted for DPoP proofs. */
	getDpopAlgorithms(): string[] {
		return [MANDATORY_ALG, ...supportedJoseAlgorithms().filter(alg => alg !== MANDATORY_ALG)];
	}

	buildCredentialConfiguration(configuration: Oid4vciCredentialConfigurationEntity, issuerKey: Pick<IssuerKey, 'alg'>) {
		return {
			format: SD_JWT_VC_FORMAT,
			vct: configuration.vct,
			cryptographic_binding_methods_supported: ['jwk', 'did:jwk'],
			credential_signing_alg_values_supported: [issuerKey.alg],
			proof_types_supported: {
				jwt: { proof_signing_alg_values_supported: this.getProofAlgorithms(configuration) },
			},
			credential_metadata: {
				display: this.schemaService.buildCredentialDisplayMetadata(configuration.display),
				claims: this.schemaService.buildClaimsMetadata(configuration.claims),
			},
		};
	}

	/** `/.well-known/openid-credential-issuer/oid4vci/<slug>` (OpenID4VCI 1.0). */
	async getCredentialIssuerMetadata(profile: Oid4vciProfileEntity, issuerKey?: IssuerKey) {
		const key = issuerKey ?? await this.profileService.getIssuerKey(profile);
		const endpoints = this.getEndpoints(profile.slug);
		const configurations = (profile.credentialConfigurations ?? []).filter(configuration => configuration.enabled);
		return {
			credential_issuer: endpoints.issuer,
			credential_endpoint: endpoints.credential,
			nonce_endpoint: endpoints.nonce,
			display: profile.display.map(display => ({
				name: display.name,
				...(display.locale && { locale: display.locale }),
				...(display.logoUri && { logo: { uri: display.logoUri, ...(display.logoAltText && { alt_text: display.logoAltText }) } }),
			})),
			credential_configurations_supported: Object.fromEntries(
				configurations.map(configuration => [configuration.configurationId, this.buildCredentialConfiguration(configuration, key)]),
			),
		};
	}

	/** `/.well-known/oauth-authorization-server/oid4vci/<slug>`: the issuer is its own authorization server. */
	getAuthorizationServerMetadata(profile: Oid4vciProfileEntity) {
		const endpoints = this.getEndpoints(profile.slug);
		return {
			issuer: endpoints.issuer,
			token_endpoint: endpoints.token,
			jwks_uri: endpoints.jwks,
			response_types_supported: [],
			grant_types_supported: [PRE_AUTHORIZED_CODE_GRANT],
			'pre-authorized_grant_anonymous_access_supported': true,
			token_endpoint_auth_methods_supported: profile.walletAttestationRequired ? ['attest_jwt_client_auth'] : ['none', 'attest_jwt_client_auth'],
			dpop_signing_alg_values_supported: this.getDpopAlgorithms(),
		};
	}

	/** `/.well-known/jwt-vc-issuer/oid4vci/<slug>`: every key the issuer has signed with. */
	async getJwtVcIssuerMetadata(profile: Oid4vciProfileEntity) {
		await this.profileService.getIssuerKey(profile).catch(() => undefined);
		return {
			issuer: this.getEndpoints(profile.slug).issuer,
			jwks: { keys: await this.profileService.getPublishedKeys(profile.id) },
		};
	}

	/** JWK Set of the authorization server (verification of the access tokens). */
	async getJwks(profile: Oid4vciProfileEntity) {
		return { keys: await this.profileService.getPublishedKeys(profile.id) };
	}
}
