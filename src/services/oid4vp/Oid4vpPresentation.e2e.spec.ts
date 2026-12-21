import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { createHash, webcrypto } from 'node:crypto';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import hbs from 'hbs';
import * as x509 from '@peculiar/x509';
import { SchedulerRegistry } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { JwkPrivateSignatureKey } from '@cmts-dev/carmentis-sdk-core';
import {
	createSignatureVerifier,
	encodeDidJwk,
	isSameKey,
	jwkThumbprint,
	type Signer,
	VcSdk,
	X509Certificate,
} from '@cmts-dev/carmentis-sdk-vc';
import { setGlobalConfig } from '@openid4vc/oauth2';
import { base64url, CompactEncrypt, decodeJwt, decodeProtectedHeader, importJWK, type JWK } from 'jose';
import { registerAdminUiHelpers } from '../../utils/AdminUiHelpers';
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
import { Oid4vpProfileEntity } from '../../entities/Oid4vpProfileEntity';
import { Oid4vpTemplateEntity } from '../../entities/Oid4vpTemplateEntity';
import { Oid4vpTrustedIssuerEntity } from '../../entities/Oid4vpTrustedIssuerEntity';
import { Oid4vpTrustedCaEntity } from '../../entities/Oid4vpTrustedCaEntity';
import { Oid4vpPresentationEntity } from '../../entities/Oid4vpPresentationEntity';
import { PrivateKeyObjectType } from '../../types/types';
import { CredentialOfferScheme } from '../../types/oid4vci';
import { PresentationRequestScheme } from '../../types/oid4vp';
import { PrivateKeyService } from '../PrivateKeyService';
import { KmsService } from '../KmsService';
import { KeyManagementService } from '../KeyManagementService';
import { CertificateService } from '../CertificateService';
import { Oid4vciAvailabilityService } from '../oid4vci/Oid4vciAvailabilityService';
import { Oid4vciCredentialSchemaService } from '../oid4vci/Oid4vciCredentialSchemaService';
import { Oid4vciProfileService } from '../oid4vci/Oid4vciProfileService';
import { Oid4vciMetadataService } from '../oid4vci/Oid4vciMetadataService';
import { Oid4vciStatusListService } from '../oid4vci/Oid4vciStatusListService';
import { Oid4vciOfferService } from '../oid4vci/Oid4vciOfferService';
import { Oid4vciIssuanceService } from '../oid4vci/Oid4vciIssuanceService';
import { Oid4vciIssuedCredentialService } from '../oid4vci/Oid4vciIssuedCredentialService';
import { findCredentialTemplate } from '../oid4vci/credentialTemplates';
import { Oid4vciApiController } from '../../controllers/Oid4vciApiController';
import { Oid4vciWellKnownController } from '../../controllers/oid4vci/Oid4vciWellKnownController';
import { Oid4vciProtocolController } from '../../controllers/oid4vci/Oid4vciProtocolController';
import { Oid4vpApiController } from '../../controllers/Oid4vpApiController';
import { Oid4vpProtocolController } from '../../controllers/oid4vp/Oid4vpProtocolController';
import { OperatorAdminUiKeyController } from '../../controllers/operator-admin-ui/OperatorAdminUiKeyController';
import { OperatorAdminUiOid4vpController } from '../../controllers/operator-admin-ui/OperatorAdminUiOid4vpController';
import { Oid4vpProfileService } from './Oid4vpProfileService';
import { Oid4vpTrustService } from './Oid4vpTrustService';
import { Oid4vpPresentationService } from './Oid4vpPresentationService';
import { Oid4vciTestHolder } from '../../../test/oid4vc/Oid4vciTestHolder';

EncryptionServiceProxy.setInstance({
	encrypt: (value: string) => `enc:${value}`,
	decrypt: (value: string) => value.replace(/^enc:/, ''),
} as any);

x509.cryptoProvider.set(webcrypto as Crypto);

const ENTITIES = [
	PrivateKeyEntity, WalletEntity, ApplicationEntity, OrganizationEntity, ApiKeyEntity, AnchorRequestEntity, CertificateEntity,
	Oid4vciProfileEntity, Oid4vciProfileKeyEntity, Oid4vciCredentialConfigurationEntity, Oid4vciOfferEntity, Oid4vciNonceEntity,
	Oid4vciStatusListEntity, Oid4vciIssuedCredentialEntity,
	Oid4vpProfileEntity, Oid4vpTemplateEntity, Oid4vpTrustedIssuerEntity, Oid4vpTrustedCaEntity, Oid4vpPresentationEntity,
];

const EC_P256 = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };

interface HeldCredential {
	credential: string;
	holderJwk: Record<string, unknown>;
	holderSigner: Signer;
	credentialId: string;
}

interface WalletOptions {
	/** Answers with an error instead of presenting. */
	error?: string;
	/** Tampers with the response before posting it. */
	tamper?: (form: URLSearchParams) => void;
}

/**
 * A minimal OpenID4VP wallet: fetches the signed request, checks the identity of the verifier
 * (x509_hash), presents the credential with a key-binding JWT and encrypts the response.
 */
async function present(requestLink: string, held: HeldCredential | undefined, options: WalletOptions = {}) {
	const link = new URL(requestLink);
	const clientId = link.searchParams.get('client_id')!;
	const requestUri = link.searchParams.get('request_uri')!;
	const fetched = await fetch(requestUri);
	expect(fetched.status).toBe(200);
	expect(fetched.headers.get('content-type')).toContain('application/oauth-authz-req+jwt');
	const jar = await fetched.text();

	// identity of the verifier
	const header = decodeProtectedHeader(jar);
	expect(header.typ).toBe('oauth-authz-req+jwt');
	const leaf = (header.x5c as string[])[0];
	const leafHash = base64url.encode(createHash('sha256').update(Buffer.from(leaf, 'base64')).digest());
	expect(clientId).toBe(`x509_hash:${leafHash}`);
	const [h, p, s] = jar.split('.');
	const verifier = await createSignatureVerifier(X509Certificate.parse(leaf).getPublicJwk() as any);
	expect(await verifier.verify(header.alg!, new TextEncoder().encode(`${h}.${p}`), base64url.decode(s))).toBe(true);
	const request = decodeJwt(jar) as any;
	expect(request.client_id).toBe(clientId);
	expect(request.response_mode).toBe('direct_post.jwt');

	let payload: Record<string, unknown>;
	if (options.error) {
		payload = { error: options.error, state: request.state };
	} else {
		const sdk = new VcSdk();
		const credential = await sdk.parseCredential(held!.credential);
		const presentations = await sdk.createVpToken(request.dcql_query, [credential], {
			holder: held!.holderSigner,
			nonce: request.nonce,
			audience: request.client_id,
		});
		payload = { vp_token: presentations.toVpToken(), state: request.state };
	}
	const encryptionJwk = request.client_metadata.jwks.keys[0] as JWK;
	const form = new URLSearchParams();
	if (options.error) {
		// error responses may be sent in clear
		form.set('error', options.error);
		form.set('state', request.state);
	} else {
		const jwe = await new CompactEncrypt(new TextEncoder().encode(JSON.stringify(payload)))
			.setProtectedHeader({ alg: 'ECDH-ES', enc: 'A128GCM', kid: encryptionJwk.kid })
			.encrypt(await importJWK(encryptionJwk, 'ECDH-ES'));
		form.set('response', jwe);
	}
	options.tamper?.(form);
	const response = await fetch(request.response_uri, { method: 'POST', body: form });
	return { status: response.status, body: await response.json() as any, request };
}

describe('OpenID4VP presentations (e2e)', () => {
	let app: NestExpressApplication;
	let dataSource: DataSource;
	let baseUrl: string;
	let verifiers: Oid4vpProfileService;
	let issuer: Oid4vciProfileEntity;
	let verifier: Oid4vpProfileEntity;
	let verifierCertificate: CertificateEntity;
	const config = {
		publicUrl: undefined as string | undefined,
		getPublicUrl() { return this.publicUrl; },
		isRunningInDevMode: () => true,
		getOid4vciConfig: () => ({ statusListTtlSeconds: 1, statusListValiditySeconds: 600, cleanupCronExpression: '0 0 1 1 *' }),
	};
	const claims = { given_name: 'Ada', family_name: 'Lovelace', birthdate: '1815-12-10' };
	let identityVct: string;

	async function api(method: string, path: string, body?: unknown) {
		const response = await fetch(`${baseUrl}/api/v1${path}`, {
			method,
			headers: body ? { 'Content-Type': 'application/json' } : {},
			body: body ? JSON.stringify(body) : undefined,
		});
		const text = await response.text();
		return { status: response.status, body: text ? JSON.parse(text) : undefined };
	}

	async function newKey(label: string) {
		return PrivateKeyEntity.create({
			label,
			privateKey: { keyType: PrivateKeyObjectType.JWK, jwk: (await JwkPrivateSignatureKey.gen('ES256')).getPrivateJwk() } as any,
		}).save();
	}

	async function createIssuer(slug: string, certificateFor: (keyId: string) => Promise<CertificateEntity>) {
		const key = await newKey(slug);
		const certificate = await certificateFor(key.id);
		const profiles = app.get(Oid4vciProfileService);
		const profile = await profiles.create({
			slug,
			name: `Issuer ${slug}`,
			enabled: true,
			privateKeyId: key.id,
			certificateId: certificate.id,
			display: [{ name: slug, locale: 'en' }],
			offerScheme: CredentialOfferScheme.OPENID_CREDENTIAL_OFFER,
			dpopRequired: true,
			walletAttestationRequired: false,
			preAuthorizedCodeTtlSeconds: 600,
		});
		const template = findCredentialTemplate('identity')!;
		await profiles.createConfiguration(profile.id, { ...template.definition, configurationId: 'identity' } as any);
		return profile;
	}

	async function issue(slug = 'issuer'): Promise<HeldCredential> {
		const offer = await api('POST', `/oid4vci-profiles/${slug}/offers`, { credentialConfigurationId: 'identity', claims, txCode: false });
		expect(offer.status, JSON.stringify(offer.body)).toBe(201);
		const received = await new Oid4vciTestHolder().receive(offer.body.offerUri, undefined, 'ES256');
		const state = await api('GET', `/oid4vci-profiles/${slug}/offers/${offer.body.offerId}`);
		return { ...received, credentialId: state.body.credentialId } as HeldCredential;
	}

	async function createVerifier(slug: string, trust: { any?: boolean; local?: string[] } = {}) {
		const profile = await verifiers.create({
			slug,
			name: `Verifier ${slug}`,
			enabled: true,
			privateKeyId: verifierCertificate.privateKeyId,
			certificateId: verifierCertificate.id,
			display: { name: `Verifier ${slug}` },
			requestScheme: PresentationRequestScheme.OPENID4VP,
			requestTtlSeconds: 300,
			rejectSuspended: true,
			rejectUnavailableStatus: true,
			allowedRedirectUris: ['https://app.example.com/back/'],
		});
		await verifiers.updateTrust(profile.id, { trustAnyIssuer: trust.any ?? false, trustedLocalIssuerIds: trust.local ?? [] });
		await verifiers.createTemplate(profile.id, {
			templateId: 'identity',
			name: 'Identity',
			dcqlQuery: {
				credentials: [{
					id: 'identity',
					format: 'dc+sd-jwt',
					meta: { vct_values: [identityVct] },
					claims: [{ path: ['given_name'] }, { path: ['family_name'] }],
				}],
			},
		});
		return verifiers.findById(profile.id);
	}

	async function request(slug: string, body: Record<string, unknown> = {}) {
		const created = await api('POST', `/oid4vp-profiles/${slug}/presentations`, { templateId: 'identity', ...body });
		expect(created.status, JSON.stringify(created.body)).toBe(201);
		return created.body;
	}

	const presentation = async (slug: string, id: string) => (await api('GET', `/oid4vp-profiles/${slug}/presentations/${id}`)).body;

	beforeAll(async () => {
		dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', synchronize: true, entities: ENTITIES });
		await dataSource.initialize();
		for (const entity of ENTITIES) entity.useDataSource(dataSource);

		const moduleRef = await Test.createTestingModule({
			controllers: [
				Oid4vciApiController, Oid4vciWellKnownController, Oid4vciProtocolController,
				Oid4vpApiController, Oid4vpProtocolController, OperatorAdminUiKeyController, OperatorAdminUiOid4vpController,
			],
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
				Oid4vpProfileService,
				Oid4vpTrustService,
				Oid4vpPresentationService,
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
		verifiers = app.get(Oid4vpProfileService);
		const certificates = app.get(CertificateService);

		identityVct = (findCredentialTemplate('identity')!.definition as any).vct;
		issuer = await createIssuer('issuer', keyId => certificates.createSelfSigned(keyId, {
			commonName: 'Local issuer', country: 'FR', dnsNames: ['127.0.0.1'], uris: [], validityDays: 30,
		} as any));

		const verifierKey = await newKey('verifier');
		verifierCertificate = await certificates.createSelfSigned(verifierKey.id, {
			commonName: 'Test verifier', country: 'FR', dnsNames: ['verifier.example'], uris: [], validityDays: 30,
		} as any);
		verifier = await createVerifier('shop', { local: [issuer.id] });
	}, 60_000);

	afterAll(async () => {
		await app?.close();
		if (dataSource?.isInitialized) await dataSource.destroy();
	});

	it('lists the verifiers and their templates', async () => {
		const { status, body } = await api('GET', '/oid4vp-profiles');
		expect(status).toBe(200);
		const shop = body.find((profile: any) => profile.slug === 'shop');
		expect(shop.clientId).toMatch(/^x509_hash:/);
		expect(shop.templates.map((template: any) => template.templateId)).toEqual(['identity']);
	});

	it('accepts a presentation of a credential of a trusted local issuer', async () => {
		const held = await issue();
		const created = await request('shop', { externalReference: 'customer-1' });
		expect(created.status).toBe('awaiting');
		expect(created.requestUri).toMatch(/^openid4vp:\/\/\?client_id=x509_hash%3A.+&request_uri=/);
		expect(created.qrCodeDataUrl).toMatch(/^data:image\/png;base64,/);
		expect((await presentation('shop', created.presentationId)).status).toBe('awaiting');

		const answer = await present(created.requestUri, held);
		expect(answer.status).toBe(200);
		expect(answer.body).toEqual({});

		const result = await presentation('shop', created.presentationId);
		expect(result.status, JSON.stringify(result.errors)).toBe('accepted');
		expect(result.externalReference).toBe('customer-1');
		expect(result.templateId).toBe('identity');
		expect(result.validatedAt).toBeDefined();
		expect(result.claims.identity).toMatchObject({ given_name: 'Ada', family_name: 'Lovelace' });
		expect(result.claims.identity.birthdate).toBeUndefined();
		expect(await isSameKey(result.holder.jwk, held.holderJwk as any)).toBe(true);
		expect(result.holder.didJwk).toBe(encodeDidJwk(result.holder.jwk));
		expect(result.holder.thumbprint).toBe(await jwkThumbprint(held.holderJwk as any));
		expect(result.holderKeyMatched).toBeUndefined();
		expect(result.credentials[0]).toMatchObject({ queryId: 'identity', issuer: `${baseUrl}/oid4vci/issuer`, trustedBy: 'local' });

		// a request is answered once
		const requestObjectUri = new URL(created.requestUri).searchParams.get('request_uri')!;
		expect((await fetch(requestObjectUri)).status).toBe(400);
		const replay = await fetch(answer.request.response_uri, { method: 'POST', body: new URLSearchParams({ response: 'x' }) });
		expect(replay.status).toBe(400);
		const list = await api('GET', '/oid4vp-profiles/shop/presentations?externalReference=customer-1');
		expect(list.body.total).toBe(1);
		expect(list.body.items[0].claims).toBeUndefined();

		// the claims are stored encrypted
		const raw = await dataSource.query('SELECT credentials, encryptionPrivateJwk FROM oid4vp_presentation WHERE id = ?', [created.presentationId]);
		expect(raw[0].credentials).toMatch(/^enc:/);
		expect(raw[0].encryptionPrivateJwk).toBeNull();
	}, 60_000);

	it('checks the holder key given by the third party', async () => {
		const held = await issue();
		const someoneElse = await (await import('@cmts-dev/carmentis-sdk-vc')).createSigner(await JwkPrivateSignatureKey.gen('ES256'));
		const otherDid = encodeDidJwk(await someoneElse.getPublicJwk());

		const mismatch = await request('shop', { expectedHolderKey: otherDid });
		await present(mismatch.requestUri, held);
		const rejected = await presentation('shop', mismatch.presentationId);
		expect(rejected.status).toBe('rejected');
		expect(rejected.rejectionReason).toBe('holder_key_mismatch');
		expect(rejected.holderKeyMatched).toBe(false);
		expect(rejected.claims).toBeUndefined();

		const match = await request('shop', { expectedHolderKey: held.holderJwk });
		await present(match.requestUri, held);
		const accepted = await presentation('shop', match.presentationId);
		expect(accepted.status).toBe('accepted');
		expect(accepted.holderKeyMatched).toBe(true);

		const invalid = await api('POST', '/oid4vp-profiles/shop/presentations', { templateId: 'identity', expectedHolderKey: 'not a key' });
		expect(invalid.status).toBe(400);
	}, 60_000);

	it('rejects the credentials of an issuer the verifier does not trust', async () => {
		await createVerifier('strict');
		const held = await issue();
		const created = await request('strict');
		await present(created.requestUri, held);
		const result = await presentation('strict', created.presentationId);
		expect(result.status).toBe('rejected');
		expect(result.rejectionReason).toBe('untrusted_issuer');

		// "any issuer" accepts it
		const open = await createVerifier('open', { any: true });
		const accepted = await request('open');
		await present(accepted.requestUri, held);
		const view = await presentation('open', accepted.presentationId);
		expect(view.status).toBe('accepted');
		expect(view.credentials[0].trustedBy).toBe('any');
		expect(open.trustAnyIssuer).toBe(true);
	}, 60_000);

	it('trusts the issuers certified by a trusted certification authority', async () => {
		const ca = await rootCa('CN=Test Root CA');
		const otherCa = await rootCa('CN=Other Root CA');
		const certificates = app.get(CertificateService);
		await createIssuer('certified', async keyId => {
			const signer = await app.get(KeyManagementService).getSigner(await app.get(KeyManagementService).findEntity(keyId));
			const publicKey = await webcrypto.subtle.importKey('jwk', await signer.getPublicJwk() as any, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
			const leaf = await x509.X509CertificateGenerator.create({
				serialNumber: '0a',
				subject: 'CN=Certified issuer',
				issuer: ca.certificate.subject,
				notBefore: new Date(Date.now() - 60_000),
				notAfter: new Date(Date.now() + 30 * 24 * 3600 * 1000),
				signingAlgorithm: EC_P256,
				publicKey: publicKey as CryptoKey,
				signingKey: ca.keys.privateKey,
				extensions: [
					new x509.BasicConstraintsExtension(false, undefined, true),
					new x509.SubjectAlternativeNameExtension([{ type: 'url', value: `${baseUrl}/oid4vci/certified` }]),
				],
			});
			return certificates.importChain(keyId, `${leaf.toString('pem')}\n${ca.certificate.toString('pem')}`);
		});
		const held = await issue('certified');

		const trusting = await createVerifier('ca');
		await verifiers.addTrustedCas(trusting.id, ca.certificate.toString('pem'), 'Test root');
		const accepted = await request('ca');
		await present(accepted.requestUri, held);
		const view = await presentation('ca', accepted.presentationId);
		expect(view.status, JSON.stringify(view.errors)).toBe('accepted');
		expect(view.credentials[0].trustedBy).toBe('certificate_authority');

		const other = await createVerifier('other-ca');
		await verifiers.addTrustedCas(other.id, otherCa.certificate.toString('pem'));
		const rejected = await request('other-ca');
		await present(rejected.requestUri, held);
		expect((await presentation('other-ca', rejected.presentationId)).rejectionReason).toBe('untrusted_issuer');

		// a leaf certificate is not an authority
		const leafPem = (await CertificateEntity.findOneByOrFail({ id: verifierCertificate.id })).pemChain;
		await expect(verifiers.addTrustedCas(other.id, leafPem)).rejects.toThrow();
	}, 60_000);

	it('applies the status policy of the verifier', async () => {
		const held = await issue();
		const suspend = await api('POST', `/oid4vci-profiles/issuer/credentials/${held.credentialId}/suspend`);
		expect(suspend.status).toBe(200);
		await new Promise(resolve => setTimeout(resolve, 1100));

		const refused = await request('shop');
		await present(refused.requestUri, held);
		expect((await presentation('shop', refused.presentationId)).rejectionReason).toBe('suspended');

		const lenient = await createVerifier('lenient', { local: [issuer.id] });
		await verifiers.update(lenient.id, { ...lenient, display: lenient.display, rejectSuspended: false } as any);
		const accepted = await request('lenient');
		await present(accepted.requestUri, held);
		expect((await presentation('lenient', accepted.presentationId)).status).toBe('accepted');

		await api('POST', `/oid4vci-profiles/issuer/credentials/${held.credentialId}/revoke`);
		await new Promise(resolve => setTimeout(resolve, 1100));
		const revoked = await request('lenient');
		await present(revoked.requestUri, held);
		expect((await presentation('lenient', revoked.presentationId)).rejectionReason).toBe('revoked');
	}, 60_000);

	it('records a refusal of the wallet', async () => {
		const created = await request('shop');
		const answer = await present(created.requestUri, undefined, { error: 'access_denied' });
		expect(answer.status).toBe(200);
		const result = await presentation('shop', created.presentationId);
		expect(result.status).toBe('rejected');
		expect(result.rejectionReason).toBe('wallet_declined');
	}, 60_000);

	it('ignores the responses it cannot authenticate', async () => {
		const held = await issue();
		const created = await request('shop');
		const forged = await present(created.requestUri, held, { tamper: form => form.set('response', 'not.a.valid.jwe.token') });
		expect(forged.status).toBe(400);
		const wrongState = await present(created.requestUri, undefined, { error: 'access_denied', tamper: form => form.set('state', 'guess') });
		expect(wrongState.status).toBe(400);
		expect((await presentation('shop', created.presentationId)).status).toBe('awaiting');

		const answer = await present(created.requestUri, held);
		expect(answer.status).toBe(200);
		expect((await presentation('shop', created.presentationId)).status).toBe('accepted');
	}, 60_000);

	it('redirects the user back with a response code', async () => {
		const held = await issue();
		const refused = await api('POST', '/oid4vp-profiles/shop/presentations', { templateId: 'identity', redirectUri: 'https://evil.example/' });
		expect(refused.status).toBe(400);
		const created = await request('shop', { redirectUri: 'https://app.example.com/back/done' });
		const answer = await present(created.requestUri, held);
		const redirect = new URL(answer.body.redirect_uri);
		expect(redirect.origin + redirect.pathname).toBe('https://app.example.com/back/done');
		expect(redirect.searchParams.get('presentation_id')).toBe(created.presentationId);
		const view = await presentation('shop', created.presentationId);
		expect(redirect.searchParams.get('response_code')).toBe(view.responseCode);
	}, 60_000);

	it('accepts a raw DCQL query and refuses invalid ones', async () => {
		const held = await issue();
		const created = await request('shop', {
			templateId: undefined,
			dcqlQuery: { credentials: [{ id: 'person', format: 'dc+sd-jwt', meta: { vct_values: [identityVct] }, claims: [{ path: ['birthdate'] }] }] },
		});
		await present(created.requestUri, held);
		const view = await presentation('shop', created.presentationId);
		expect(view.status).toBe('accepted');
		expect(view.claims.person).toEqual({ birthdate: '1815-12-10' });

		const both = await api('POST', '/oid4vp-profiles/shop/presentations', { templateId: 'identity', dcqlQuery: { credentials: [] } });
		expect(both.status).toBe(400);
		const mdoc = await api('POST', '/oid4vp-profiles/shop/presentations', {
			dcqlQuery: { credentials: [{ id: 'x', format: 'mso_mdoc', meta: { doctype_value: 'org.iso.18013.5.1.mDL' } }] },
		});
		expect(mdoc.status).toBe(400);
	}, 60_000);

	it('expires the requests nobody answers, and deletes presentations', async () => {
		const created = await request('shop');
		await Oid4vpPresentationEntity.update(created.presentationId, { expiresAt: new Date(Date.now() - 1000) });
		expect((await presentation('shop', created.presentationId)).status).toBe('expired');
		const late = await fetch(new URL(created.requestUri).searchParams.get('request_uri')!);
		expect(late.status).toBe(400);

		expect((await api('DELETE', `/oid4vp-profiles/shop/presentations/${created.presentationId}`)).status).toBe(204);
		expect((await api('GET', `/oid4vp-profiles/shop/presentations/${created.presentationId}`)).status).toBe(404);
	});

	it('renders the admin pages and tries a presentation from them', async () => {
		const template = await Oid4vpTemplateEntity.findOneByOrFail({ profileId: verifier.id });
		const accepted = await Oid4vpPresentationEntity.findOneByOrFail({ profileId: verifier.id, status: 'accepted' as any });
		const pages = [
			'/admin/oid4vp/profiles',
			'/admin/oid4vp/profiles/new',
			...['presentations', 'templates', 'trust', 'settings'].map(tab => `/admin/oid4vp/profiles/${verifier.id}?tab=${tab}`),
			`/admin/oid4vp/profiles/${verifier.id}/edit`,
			`/admin/oid4vp/profiles/${verifier.id}/templates/new`,
			`/admin/oid4vp/profiles/${verifier.id}/templates/new?example=pid-age-over-18`,
			`/admin/oid4vp/profiles/${verifier.id}/templates/${template.id}/edit`,
			`/admin/oid4vp/profiles/${verifier.id}/presentations/${accepted.id}`,
			`/admin/keys/${verifierCertificate.privateKeyId}`,
		];
		for (const page of pages) {
			const response = await fetch(`${baseUrl}${page}`, { redirect: 'manual' });
			const html = await response.text();
			expect(response.status, `${page}: ${html.slice(0, 500)}`).toBe(200);
			expect(html).toContain('</html>');
		}
		const keyPage = await (await fetch(`${baseUrl}/admin/keys/${verifierCertificate.privateKeyId}`)).text();
		expect(keyPage).toContain('Verifier · shop');

		// the claims are only shown on demand
		const hidden = await (await fetch(`${baseUrl}/admin/oid4vp/profiles/${verifier.id}/presentations/${accepted.id}`)).text();
		expect(hidden).not.toContain('Lovelace');
		const shown = await (await fetch(`${baseUrl}/admin/oid4vp/profiles/${verifier.id}/presentations/${accepted.id}?reveal=claims`)).text();
		expect(shown).toContain('Lovelace');

		// a test request from the template page
		const tried = await fetch(`${baseUrl}/admin/oid4vp/profiles/${verifier.id}/try`, {
			method: 'POST',
			body: new URLSearchParams({ templateId: 'identity', templateUuid: template.id, externalReference: 'admin' }),
			redirect: 'manual',
		});
		expect(tried.status).toBe(302);
		const location = tried.headers.get('location')!;
		expect(location).toMatch(new RegExp(`/admin/oid4vp/profiles/${verifier.id}/presentations/[0-9a-f-]{36}$`));
		const page = await (await fetch(`${baseUrl}${location}`)).text();
		expect(page).toContain('data:image/png;base64');
		const status = await (await fetch(`${baseUrl}${location}/status`)).json() as any;
		expect(status).toEqual({ status: 'awaiting', requestFetched: false });

		// a template created through the admin form
		const saved = await fetch(`${baseUrl}/admin/oid4vp/profiles/${verifier.id}/templates`, {
			method: 'POST',
			body: new URLSearchParams({
				templateId: 'possession',
				name: 'Possession',
				dcqlQuery: JSON.stringify({ credentials: [{ id: 'c', format: 'dc+sd-jwt', meta: { vct_values: [identityVct] } }] }),
			}),
			redirect: 'manual',
		});
		expect(saved.status).toBe(302);
		expect(await Oid4vpTemplateEntity.existsBy({ profileId: verifier.id, templateId: 'possession' })).toBe(true);

		// the certificate and the key of a verifier cannot be deleted
		await expect(app.get(CertificateService).delete(verifierCertificate.id)).rejects.toThrow(/verifier/);
		await expect(app.get(KeyManagementService).delete(verifierCertificate.privateKeyId)).rejects.toThrow(/verifier/);
	}, 60_000);
});

async function rootCa(name: string) {
	const keys = await webcrypto.subtle.generateKey(EC_P256, true, ['sign', 'verify']) as CryptoKeyPair;
	const certificate = await x509.X509CertificateGenerator.createSelfSigned({
		serialNumber: '01',
		name,
		notBefore: new Date(Date.now() - 60_000),
		notAfter: new Date(Date.now() + 30 * 24 * 3600 * 1000),
		signingAlgorithm: EC_P256,
		keys,
		extensions: [new x509.BasicConstraintsExtension(true, undefined, true)],
	});
	return { keys, certificate };
}
