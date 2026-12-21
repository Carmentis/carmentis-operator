import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import hbs from 'hbs';
import { registerAdminUiHelpers } from '../../utils/AdminUiHelpers';
import { OperatorAdminUiKeyController } from '../../controllers/operator-admin-ui/OperatorAdminUiKeyController';
import { OperatorAdminUiOid4vciController } from '../../controllers/operator-admin-ui/OperatorAdminUiOid4vciController';
import { SchedulerRegistry } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { JwkPrivateSignatureKey } from '@cmts-dev/carmentis-sdk-core';
import {
	createSigner,
	decodeDidJwk,
	DefaultKeyResolver,
	isSameKey,
	jwkThumbprint,
	JwtVcIssuerMetadataResolutionMethod,
	type Signer,
	VcSdk,
	X509Certificate,
} from '@cmts-dev/carmentis-sdk-vc';
import { Openid4vciClient } from '@openid4vc/openid4vci';
import { setGlobalConfig } from '@openid4vc/oauth2';
import { base64url, decodeJwt, decodeProtectedHeader } from 'jose';
import { EncryptionServiceProxy } from '../../shared/transformers/EncryptionServiceProxy';
import { OperatorConfigService } from '../../config/services/operator-config.service';
import { configureApiVersioning } from '../../api/configureApiVersioning';
import { PrivateKeyEntity } from '../../entities/PrivateKeyEntity';
import { WalletEntity } from '../../entities/WalletEntity';
import { ApplicationEntity } from '../../entities/ApplicationEntity';
import { OrganizationEntity } from '../../entities/OrganizationEntity';
import { ApiKeyEntity } from '../../entities/ApiKeyEntity';
import { AnchorRequestEntity } from '../../entities/AnchorRequestEntity';
import { CertificateEntity } from '../../entities/CertificateEntity';
import { Oid4vciProfileEntity } from '../../entities/Oid4vciProfileEntity';
import { Oid4vciProfileKeyEntity } from '../../entities/Oid4vciProfileKeyEntity';
import { Oid4vciCredentialConfigurationEntity } from '../../entities/Oid4vciCredentialConfigurationEntity';
import { Oid4vciOfferEntity } from '../../entities/Oid4vciOfferEntity';
import { Oid4vciNonceEntity } from '../../entities/Oid4vciNonceEntity';
import { Oid4vciStatusListEntity } from '../../entities/Oid4vciStatusListEntity';
import { Oid4vciIssuedCredentialEntity } from '../../entities/Oid4vciIssuedCredentialEntity';
import { PrivateKeyObjectType } from '../../types/types';
import { CredentialOfferScheme } from '../../types/oid4vci';
import { PrivateKeyService } from '../PrivateKeyService';
import { KmsService } from '../KmsService';
import { KeyManagementService } from '../KeyManagementService';
import { CertificateService } from '../CertificateService';
import { Oid4vciAvailabilityService } from './Oid4vciAvailabilityService';
import { Oid4vciCredentialSchemaService } from './Oid4vciCredentialSchemaService';
import { Oid4vciProfileService } from './Oid4vciProfileService';
import { Oid4vciMetadataService } from './Oid4vciMetadataService';
import { Oid4vciStatusListService } from './Oid4vciStatusListService';
import { Oid4vciOfferService } from './Oid4vciOfferService';
import { Oid4vciIssuanceService } from './Oid4vciIssuanceService';
import { Oid4vciIssuedCredentialService } from './Oid4vciIssuedCredentialService';
import { Oid4vciApiController } from '../../controllers/Oid4vciApiController';
import { Oid4vciWellKnownController } from '../../controllers/oid4vci/Oid4vciWellKnownController';
import { Oid4vciProtocolController } from '../../controllers/oid4vci/Oid4vciProtocolController';
import { findCredentialTemplate } from './credentialTemplates';
import { SdJwtVerifiableCredentialHandler } from '../../utils/vc/SdJwtVerifiableCredentialHandler';
import { createOid4vciCallbacks } from './Oid4vciCallbacks';

EncryptionServiceProxy.setInstance({
	encrypt: (value: string) => `enc:${value}`,
	decrypt: (value: string) => value.replace(/^enc:/, ''),
} as any);

const ENTITIES = [
	PrivateKeyEntity, WalletEntity, ApplicationEntity, OrganizationEntity, ApiKeyEntity, AnchorRequestEntity, CertificateEntity, Oid4vciProfileEntity, Oid4vciProfileKeyEntity,
	Oid4vciCredentialConfigurationEntity, Oid4vciOfferEntity, Oid4vciNonceEntity, Oid4vciStatusListEntity,
	Oid4vciIssuedCredentialEntity,
];

/** A minimal holder, built on the official OpenID4VCI client library (as Carmentis Desk). */
class Holder {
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
		return { credential: entry.credential, holderJwk: holderKey.publicJwk, issuerMetadata, accessTokenResponse };
	}
}

describe('OpenID4VCI issuance (e2e)', () => {
	let app: NestExpressApplication;
	let dataSource: DataSource;
	let baseUrl: string;
	let profile: Oid4vciProfileEntity;
	let certificate: CertificateEntity;
	const config = {
		publicUrl: undefined as string | undefined,
		getPublicUrl() { return this.publicUrl; },
		isRunningInDevMode: () => true,
		getOid4vciConfig: () => ({ statusListTtlSeconds: 1, statusListValiditySeconds: 600, cleanupCronExpression: '0 0 1 1 *' }),
	};

	beforeAll(async () => {
		dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', synchronize: true, entities: ENTITIES });
		await dataSource.initialize();
		for (const entity of ENTITIES) entity.useDataSource(dataSource);

		const moduleRef = await Test.createTestingModule({
			controllers: [Oid4vciApiController, Oid4vciWellKnownController, Oid4vciProtocolController, OperatorAdminUiKeyController, OperatorAdminUiOid4vciController],
			providers: [
				{ provide: DataSource, useValue: dataSource },
				{ provide: OperatorConfigService, useValue: config },
				{ provide: PrivateKeyService, useValue: { parseAndValidate: async (key: unknown) => key } },
				{ provide: KmsService, useValue: {} },
				{ provide: SchedulerRegistry, useValue: {} },
				KeyManagementService,
				CertificateService,
				Oid4vciAvailabilityService,
				Oid4vciCredentialSchemaService,
				Oid4vciProfileService,
				Oid4vciMetadataService,
				Oid4vciStatusListService,
				Oid4vciOfferService,
				Oid4vciIssuanceService,
				Oid4vciIssuedCredentialService,
			],
		}).compile();
		app = moduleRef.createNestApplication<NestExpressApplication>();
		configureApiVersioning(app);
		const viewsDir = join(__dirname, '../../views');
		app.setBaseViewsDir(viewsDir);
		app.setViewEngine('hbs');
		hbs.registerPartials(join(viewsDir, 'partials'));
		hbs.registerHelper('eq', (a: unknown, b: unknown) => a === b);
		hbs.registerHelper('gt', (a: number, b: number) => a > b);
		registerAdminUiHelpers(hbs);
		await app.listen(0, '127.0.0.1');
		baseUrl = (await app.getUrl()).replace('[::1]', '127.0.0.1');
		config.publicUrl = baseUrl;
		setGlobalConfig({ allowInsecureUrls: true });

		// issuer: an ES256 key, certified by a self-signed certificate
		const keyManagement = moduleRef.get(KeyManagementService);
		const privateKey = await PrivateKeyEntity.create({
			label: 'issuer',
			privateKey: { keyType: PrivateKeyObjectType.JWK, jwk: (await JwkPrivateSignatureKey.gen('ES256')).getPrivateJwk() } as any,
		}).save();
		certificate = await moduleRef.get(CertificateService).createSelfSigned(privateKey.id, {
			commonName: 'Test issuer', country: 'FR', dnsNames: ['127.0.0.1'], uris: [], validityDays: 30,
		} as any);
		expect(keyManagement).toBeDefined();

		const profiles = moduleRef.get(Oid4vciProfileService);
		profile = await profiles.create({
			slug: 'test',
			name: 'Test issuer',
			enabled: true,
			privateKeyId: privateKey.id,
			certificateId: certificate.id,
			display: [{ name: 'Test issuer', locale: 'en' }],
			offerScheme: CredentialOfferScheme.OPENID_CREDENTIAL_OFFER,
			dpopRequired: true,
			walletAttestationRequired: false,
			preAuthorizedCodeTtlSeconds: 600,
		});
		const template = findCredentialTemplate('identity')!;
		await profiles.createConfiguration(profile.id, { ...template.definition, configurationId: 'identity' } as any);
	}, 60_000);

	afterAll(async () => {
		await app?.close();
		if (dataSource?.isInitialized) await dataSource.destroy();
	});

	async function createOffer(body: Record<string, unknown>) {
		const response = await fetch(`${baseUrl}/api/v1/oid4vci-profiles/test/offers`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		});
		return { status: response.status, body: await response.json() as any };
	}

	async function credentialAction(credentialId: string, action: string) {
		const response = await fetch(`${baseUrl}/api/v1/oid4vci-profiles/test/credentials/${credentialId}/${action}`, { method: 'POST' });
		expect(response.status).toBe(200);
		return response.json() as Promise<any>;
	}

	const claims = { given_name: 'Ada', family_name: 'Lovelace', birthdate: '1815-12-10' };

	it('serves the issuer metadata', async () => {
		const metadata = await (await fetch(`${baseUrl}/.well-known/openid-credential-issuer/oid4vci/test`)).json() as any;
		expect(metadata.credential_issuer).toBe(`${baseUrl}/oid4vci/test`);
		expect(metadata.credential_configurations_supported.identity.format).toBe('dc+sd-jwt');
		expect(metadata.credential_configurations_supported.identity.proof_types_supported.jwt.proof_signing_alg_values_supported[0]).toBe('ES256');
		const as = await (await fetch(`${baseUrl}/.well-known/oauth-authorization-server/oid4vci/test`)).json() as any;
		expect(as.token_endpoint).toBe(`${baseUrl}/oid4vci/test/token`);
	});

	it('publishes the issuer key in its JWT VC Issuer Metadata', async () => {
		const offer = await createOffer({ credentialConfigurationId: 'identity', claims, txCode: false });
		const { credential } = await new Holder().receive(offer.body.offerUri, undefined, 'ES256');
		// a verifier that ignores x5c and resolves the key from the issuer URL
		const jws = credential.split('~')[0];
		const [header, payload, signature] = jws.split('.');
		const { x5c: _x5c, ...headerWithoutX5c } = decodeProtectedHeader(jws);
		expect(_x5c).toBeDefined();
		const resolver = new DefaultKeyResolver([new JwtVcIssuerMetadataResolutionMethod({ allowHttp: true })]);
		const verifier = await resolver.resolve(`${baseUrl}/oid4vci/test`, { header: headerWithoutX5c } as any);
		expect(await verifier.verify('ES256', new TextEncoder().encode(`${header}.${payload}`), base64url.decode(signature))).toBe(true);
	}, 60_000);

	it('rejects claims that do not match the configuration', async () => {
		const { status } = await createOffer({ credentialConfigurationId: 'identity', claims: { ...claims, unknown: 1 } });
		expect(status).toBe(400);
	});

	for (const algorithm of ['ES256', 'ML-DSA-65']) {
		it(`issues a credential bound to a ${algorithm} holder key, with a transaction code`, async () => {
			const offer = await createOffer({ credentialConfigurationId: 'identity', claims, txCode: true, externalReference: `ref-${algorithm}` });
			expect(offer.status).toBe(201);
			expect(offer.body.offerUri).toMatch(/^openid-credential-offer:\/\/\?credential_offer_uri=/);
			expect(offer.body.txCode).toMatch(/^\d{6}$/);

			const holder = new Holder();
			const { credential, holderJwk } = await holder.receive(offer.body.offerUri, offer.body.txCode, algorithm);

			const header = decodeProtectedHeader(credential.split('~')[0]);
			const payload = decodeJwt(credential.split('~')[0]) as any;
			expect(header.typ).toBe('dc+sd-jwt');
			expect(header.x5c).toEqual(X509Certificate.parseChain(certificate.pemChain).map(c => c.toX5c()));
			expect(payload.iss).toBe(`${baseUrl}/oid4vci/test`);
			expect(await isSameKey(payload.cnf.jwk, holderJwk as any)).toBe(true);
			expect(await isSameKey(decodeDidJwk(payload.sub) as any, holderJwk as any)).toBe(true);
			expect(payload.status.status_list.uri).toMatch(new RegExp(`^${baseUrl}/oid4vci/test/status/`));

			// the verifier trusts the certificate of the issuer (self-signed here)
			const trustedLeaf = certificate.pemChain && X509Certificate.parseChain(certificate.pemChain)[0].toX5c();
			const sdk = new VcSdk({ x5cChainValidator: chain => chain[0] === trustedLeaf });
			const parsed = await sdk.parseCredential(credential);
			expect(await sdk.verifyCredential(parsed)).toEqual({ valid: true, errors: [] });

			const state = await (await fetch(`${baseUrl}/api/v1/oid4vci-profiles/test/offers/${offer.body.offerId}`)).json() as any;
			expect(state.state).toBe('credential_issued');
			expect((await Oid4vciOfferEntity.findOneBy({ id: offer.body.offerId }))!.claims).toBeNull();

			// the SD-JWT verifier of the operator resolves https issuers too
			const operatorVerifier = new SdJwtVerifiableCredentialHandler({ allowHttp: true });
			const verified = await operatorVerifier.verifyCredentialRequest({ credential, trustedIssuers: [`${baseUrl}/oid4vci/test`] } as any);
			expect(verified.errors).toEqual([]);
			expect(verified.success).toBe(true);

			// suspension, reactivation, revocation
			const credentialId = state.credentialId;
			expect((await credentialAction(credentialId, 'suspend')).status).toBe('suspended');
			await new Promise(resolve => setTimeout(resolve, 1100));
			const suspended = await sdk.verifyCredential(parsed);
			expect(suspended.valid).toBe(false);
			expect((await credentialAction(credentialId, 'reactivate')).status).toBe('valid');
			expect((await sdk.verifyCredential(parsed)).valid).toBe(true);
			expect((await credentialAction(credentialId, 'revoke')).status).toBe('revoked');
			const revoked = await sdk.verifyCredential(parsed);
			expect(revoked.valid).toBe(false);
			const revokedForOperator = await operatorVerifier.verifyCredentialRequest({ credential } as any);
			expect(revokedForOperator.success).toBe(false);
			expect(revokedForOperator.errors.join(" ")).toMatch(/status/i);
			const reactivate = await fetch(`${baseUrl}/api/v1/oid4vci-profiles/test/credentials/${credentialId}/reactivate`, { method: 'POST' });
			expect(reactivate.status).toBe(409);
		}, 60_000);
	}

	it('refuses a wrong transaction code and a reused offer', async () => {
		const offer = await createOffer({ credentialConfigurationId: 'identity', claims, txCode: true });
		await expect(new Holder().receive(offer.body.offerUri, '000000' === offer.body.txCode ? '111111' : '000000', 'ES256')).rejects.toThrow();
		await new Holder().receive(offer.body.offerUri, offer.body.txCode, 'ES256');
		await expect(new Holder().receive(offer.body.offerUri, offer.body.txCode, 'ES256')).rejects.toThrow();
	}, 60_000);

	it('refuses a token request without DPoP', async () => {
		const offer = await createOffer({ credentialConfigurationId: 'identity', claims });
		const offerObject = await (await fetch(decodeURIComponent(offer.body.offerUri.split('credential_offer_uri=')[1]))).json() as any;
		const code = offerObject.grants['urn:ietf:params:oauth:grant-type:pre-authorized_code']['pre-authorized_code'];
		const response = await fetch(`${baseUrl}/oid4vci/test/token`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:pre-authorized_code', 'pre-authorized_code': code }),
		});
		expect(response.status).toBe(400);
	});

	it('renders the admin pages', async () => {
		const configuration = await Oid4vciCredentialConfigurationEntity.findOneByOrFail({ profileId: profile.id });
		const pages = [
			'/admin/keys',
			`/admin/keys/${profile.privateKeyId}`,
			'/admin/oid4vci/profiles',
			'/admin/oid4vci/profiles/new',
			...['configurations', 'offers', 'credentials', 'settings'].map(tab => `/admin/oid4vci/profiles/${profile.id}?tab=${tab}`),
			`/admin/oid4vci/profiles/${profile.id}/edit`,
			`/admin/oid4vci/profiles/${profile.id}/configurations/new?template=diploma`,
			`/admin/oid4vci/profiles/${profile.id}/configurations/${configuration.id}/edit`,
		];
		for (const page of pages) {
			const response = await fetch(`${baseUrl}${page}`, { redirect: 'manual' });
			const html = await response.text();
			expect(response.status, `${page}: ${html.slice(0, 500)}`).toBe(200);
			expect(html).toContain('</html>');
		}
		const issued = await (await fetch(`${baseUrl}/admin/oid4vci/profiles/${profile.id}?tab=credentials`)).text();
		expect(issued).toContain('ref-ES256');

		// test offer from the admin UI
		const form = new URLSearchParams({ claims: JSON.stringify(claims), externalReference: 'admin', txCode: 'on' });
		const offerPage = await fetch(`${baseUrl}/admin/oid4vci/profiles/${profile.id}/configurations/${configuration.id}/test-offer`, {
			method: 'POST', body: form, redirect: 'manual',
		});
		const offerHtml = await offerPage.text();
		expect(offerPage.status, offerHtml.slice(0, 500)).toBe(200);
		expect(offerHtml).toContain('data:image/png;base64');

		// saving a configuration through the admin form
		const definition = { ...findCredentialTemplate('diploma')!.definition, configurationId: 'diploma' };
		const saved = await fetch(`${baseUrl}/admin/oid4vci/profiles/${profile.id}/configurations`, {
			method: 'POST', body: new URLSearchParams({ definition: JSON.stringify(definition) }), redirect: 'manual',
		});
		expect(saved.status).toBe(302);
		expect(await Oid4vciCredentialConfigurationEntity.existsBy({ profileId: profile.id, configurationId: 'diploma' })).toBe(true);
		const invalid = await fetch(`${baseUrl}/admin/oid4vci/profiles/${profile.id}/configurations`, {
			method: 'POST', body: new URLSearchParams({ definition: JSON.stringify({ ...definition, configurationId: 'x', claims: [] }) }), redirect: 'manual',
		});
		expect(invalid.status).toBe(200);
		expect(await invalid.text()).toContain('Declare at least one claim');
	}, 60_000);

	it('is disabled without public URL', async () => {
		const saved = config.publicUrl;
		config.publicUrl = undefined;
		try {
			expect((await fetch(`${baseUrl}/.well-known/openid-credential-issuer/oid4vci/test`)).status).toBe(503);
			expect((await createOffer({ credentialConfigurationId: 'identity', claims })).status).toBe(503);
		} finally {
			config.publicUrl = saved;
		}
	});
});
