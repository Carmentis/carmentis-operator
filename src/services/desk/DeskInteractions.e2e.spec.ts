import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import hbs from 'hbs';
import { DataSource } from 'typeorm';
import { EncryptionServiceProxy } from '../../shared/transformers/EncryptionServiceProxy';
import { OperatorConfigService } from '../../config/services/operator-config.service';
import { configureApiVersioning } from '../../api/configureApiVersioning';
import { DeskClientEntity } from '../../entities/DeskClientEntity';
import { DeskInteractionEntity } from '../../entities/DeskInteractionEntity';
import { DeskApiController } from '../../controllers/DeskApiController';
import { DeskInteractionPageController } from '../../controllers/desk/DeskInteractionPageController';
import { OperatorAdminUiDeskController } from '../../controllers/operator-admin-ui/OperatorAdminUiDeskController';
import { registerAdminUiHelpers } from '../../utils/AdminUiHelpers';
import { JsonSignatureService } from '../JsonSignatureService';
import { DeskClientService } from './DeskClientService';
import { DeskInteractionService } from './DeskInteractionService';
import { DESK_INTERACTION_HANDLERS } from './DeskInteractionHandler';
import { DeskAuthenticationHandler } from './handlers/DeskAuthenticationHandler';
import { DeskJsonSignatureHandler } from './handlers/DeskJsonSignatureHandler';
import { DeskInteractionType } from '../../types/desk';
import { OidcPayloadEntity } from '../../entities/OidcPayloadEntity';
import { OidcSecretEntity } from '../../entities/OidcSecretEntity';
import { OidcAccountEntity } from '../../entities/OidcAccountEntity';
import { mountOidcProvider, OidcProviderService } from '../oidc/OidcProviderService';
import { OidcInteractionService } from '../oidc/OidcInteractionService';
import { OidcInteractionController } from '../../controllers/oidc/OidcInteractionController';
import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { FakeDesk, unescapeHtml } from '../../../test/desk/FakeDesk';

EncryptionServiceProxy.setInstance({
	encrypt: (value: string) => `enc:${value}`,
	decrypt: (value: string) => value.replace(/^enc:/, ''),
} as any);

const ENTITIES = [DeskClientEntity, DeskInteractionEntity, OidcPayloadEntity, OidcSecretEntity, OidcAccountEntity];
const HANDLERS = [DeskAuthenticationHandler, DeskJsonSignatureHandler];

describe('Carmentis Desk interactions (e2e)', () => {
	let app: NestExpressApplication;
	let dataSource: DataSource;
	let baseUrl: string;
	let desk: FakeDesk;
	const config = {
		publicUrl: undefined as string | undefined,
		getPublicUrl() { return this.publicUrl; },
		isRunningInDevMode: () => true,
		getDeskAuthConfig: () => ({ relayUrl: 'https://relay.example' }),
	};

	async function api(method: string, path: string, body?: unknown) {
		const response = await fetch(`${baseUrl}/api/v1${path}`, {
			method,
			headers: body ? { 'Content-Type': 'application/json' } : {},
			body: body ? JSON.stringify(body) : undefined,
		});
		const text = await response.text();
		return { status: response.status, body: text ? JSON.parse(text) : undefined };
	}

	async function create(body: Record<string, unknown>, client = 'shop') {
		const created = await api('POST', `/desk-clients/${client}/interactions`, body);
		expect(created.status, JSON.stringify(created.body)).toBe(201);
		return created.body;
	}

	/** Opens the page like a browser and reads the JSON-RPC request it relays to Desk. */
	async function openPage(interactionUrl: string) {
		const response = await fetch(interactionUrl);
		expect(response.status).toBe(200);
		const html = await response.text();
		const match = html.match(/data-rpc-request="([^"]*)"/);
		return { html, rpcRequest: match ? JSON.parse(unescapeHtml(match[1])) : undefined };
	}

	async function postAnswer(interactionUrl: string, body: unknown) {
		const response = await fetch(`${interactionUrl}/answer`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		});
		return { status: response.status, body: await response.json() as any };
	}

	const interaction = async (id: string) => (await api('GET', `/desk-clients/shop/interactions/${id}`)).body;

	beforeAll(async () => {
		dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', synchronize: true, entities: ENTITIES });
		await dataSource.initialize();
		for (const entity of ENTITIES) entity.useDataSource(dataSource);

		const moduleRef = await Test.createTestingModule({
			controllers: [DeskApiController, DeskInteractionPageController, OperatorAdminUiDeskController, OidcInteractionController],
			providers: [
				{ provide: OperatorConfigService, useValue: config },
				JsonSignatureService,
				...HANDLERS,
				{ provide: DESK_INTERACTION_HANDLERS, useFactory: (...handlers: unknown[]) => handlers, inject: HANDLERS },
				DeskClientService,
				DeskInteractionService,
				OidcProviderService,
				OidcInteractionService,
			],
		}).compile();
		app = moduleRef.createNestApplication<NestExpressApplication>();
		configureApiVersioning(app);
		const viewsDir = join(__dirname, '../../views');
		app.setBaseViewsDir(viewsDir);
		app.setViewEngine('hbs');
		hbs.registerPartials(join(viewsDir, 'partials'));
		hbs.registerHelper('eq', (a: unknown, b: unknown) => a === b);
		registerAdminUiHelpers(hbs);
		mountOidcProvider(app);
		await app.listen(0, '127.0.0.1');
		baseUrl = (await app.getUrl()).replace('[::1]', '127.0.0.1');
		config.publicUrl = baseUrl;

		const clients = app.get(DeskClientService);
		await clients.create({
			slug: 'shop',
			name: 'Shop',
			displayName: 'The Shop',
			allowedInteractionTypes: [DeskInteractionType.AUTHENTICATION, DeskInteractionType.JSON_SIGNATURE],
			allowedRedirectUris: ['https://shop.example/back/'],
			interactionTtlSeconds: 300,
		});
		await clients.create({
			slug: 'auth-only',
			name: 'Auth only',
			allowedInteractionTypes: [DeskInteractionType.AUTHENTICATION],
			interactionTtlSeconds: 300,
		});
		desk = await FakeDesk.create();
	}, 60_000);

	afterAll(async () => {
		await app?.close();
		if (dataSource?.isInitialized) await dataSource.destroy();
	});

	describe('authentication', () => {
		it('authenticates the user and sends them back with the response code', async () => {
			const created = await create({ type: 'authentication', redirectUri: 'https://shop.example/back/login', externalReference: 'session-1' });
			expect(created.interactionUrl).toBe(`${baseUrl}/desk/interactions/${created.interactionId}`);
			expect(created.qrCodeDataUrl).toMatch(/^data:image\/png;base64,/);

			const { rpcRequest } = await openPage(created.interactionUrl);
			expect(rpcRequest.method).toBe('/v1/auth/pk');
			expect(rpcRequest.params).toMatchObject({ origin: 'The Shop', sigMethod: 'canonical-json' });

			const answered = await postAnswer(created.interactionUrl, { result: await desk.answer(rpcRequest) });
			expect(answered.status).toBe(201);
			expect(answered.body.status).toBe('completed');

			const state = await interaction(created.interactionId);
			expect(state.status).toBe('completed');
			expect(state.subject).toBe(desk.publicKey);
			expect(state.result.publicKey).toBe(desk.publicKey);
			expect(state.result.proof.payload.sub).toBe(rpcRequest.params.challenge);
			expect(state.openedAt).toBeDefined();
			const redirect = new URL(answered.body.redirectUrl);
			expect(redirect.origin + redirect.pathname).toBe('https://shop.example/back/login');
			expect(redirect.searchParams.get('interaction_id')).toBe(created.interactionId);
			expect(redirect.searchParams.get('response_code')).toBe(state.responseCode);
		});

		it('rejects a Desk answer signed for another challenge (replay)', async () => {
			const created = await create({ type: 'authentication' });
			const { rpcRequest } = await openPage(created.interactionUrl);
			const answered = await postAnswer(created.interactionUrl, { result: await desk.answer(rpcRequest, { challenge: 'an-old-challenge' }) });
			expect(answered.body.status).toBe('rejected');
			expect((await interaction(created.interactionId)).rejectionReason).toBe('invalid_response');
		});

		it('rejects the answer of another key than the expected one', async () => {
			const other = await FakeDesk.create();
			const created = await create({ type: 'authentication', request: { expectedPublicKey: desk.publicKey } });
			const { rpcRequest } = await openPage(created.interactionUrl);
			expect(rpcRequest.params.publicKey).toBe(desk.publicKey);
			await postAnswer(created.interactionUrl, { result: await other.answer(rpcRequest) });
			expect((await interaction(created.interactionId)).rejectionReason).toBe('unexpected_signer');
		});

		it('accepts a single answer per interaction', async () => {
			const created = await create({ type: 'authentication' });
			const { rpcRequest } = await openPage(created.interactionUrl);
			const result = await desk.answer(rpcRequest);
			expect((await postAnswer(created.interactionUrl, { result })).status).toBe(201);
			const second = await postAnswer(created.interactionUrl, { result });
			expect(second.status).toBe(400);
			const { html, rpcRequest: closed } = await openPage(created.interactionUrl);
			expect(closed).toBeUndefined();
			expect(html).toContain('This request is completed');
		});

		it('records the refusal of the user', async () => {
			const created = await create({ type: 'authentication' });
			const answered = await postAnswer(created.interactionUrl, { declined: true });
			expect(answered.body).toMatchObject({ status: 'rejected', rejectionReason: 'user_declined' });
		});
	});

	describe('json-signature', () => {
		const payload = { documentId: 'contract-42', approved: true };

		it('returns a JsonSignature of exactly the requested payload and context', async () => {
			const notValidAfter = Date.now() + 3600_000;
			const created = await create({
				type: 'json-signature',
				request: { payload, purpose: 'Approval of the contract 42', notValidAfter, allowOnChain: true, expectedPublicKey: desk.publicKey },
			});
			const { rpcRequest } = await openPage(created.interactionUrl);
			expect(rpcRequest.method).toBe('/v1/sign/json');
			expect(rpcRequest.params.context).toMatchObject({ purpose: 'Approval of the contract 42', target: 'shop', notValidAfter, allowOnChain: true });
			expect(typeof rpcRequest.params.context.requestedAt).toBe('number');

			const answered = await postAnswer(created.interactionUrl, { result: await desk.answer(rpcRequest) });
			expect(answered.body.status).toBe('completed');

			const state = await interaction(created.interactionId);
			expect(state.subject).toBe(desk.publicKey);
			const signature = state.result.signature;
			expect(signature.signatureType).toBe('json-canonical+utf8');
			expect(signature.payload).toEqual(payload);
			expect(signature.context).toMatchObject({ purpose: 'Approval of the contract 42', target: 'shop', allowOnChain: true });

			// verifiable as is by anyone, e.g. with the verification of the operator
			const verification = await new JsonSignatureService().verify(await desk.sk.getPublicKey(), signature);
			expect(verification.verified).toBe(true);
		});

		it('supports a detached payload and a signature without public key', async () => {
			const created = await create({
				type: 'json-signature',
				request: { payload, purpose: 'p', expectedPublicKey: desk.publicKey, options: { includePayload: false, includePublicKey: false, signatureEncoding: 'hex' } },
			});
			const { rpcRequest } = await openPage(created.interactionUrl);
			await postAnswer(created.interactionUrl, { result: await desk.answer(rpcRequest) });
			const state = await interaction(created.interactionId);
			expect(state.status, state.rejectionDetails).toBe('completed');
			expect(state.result.signature.payload).toBeUndefined();
			expect(state.result.signature.publicKey).toBeUndefined();
			expect(state.result.signature.signatureEncoding).toBe('hex');
		});

		it('rejects a signature whose context differs from the requested one (e.g. a Desk ignoring the extra fields)', async () => {
			const created = await create({ type: 'json-signature', request: { payload, purpose: 'p', notValidAfter: Date.now() + 60_000 } });
			const { rpcRequest } = await openPage(created.interactionUrl);
			const result = await desk.answer(rpcRequest, { context: context => { delete context.target; delete context.notValidAfter; } });
			await postAnswer(created.interactionUrl, { result });
			expect((await interaction(created.interactionId)).rejectionReason).toBe('content_mismatch');
		});

		it('rejects a signature of another payload', async () => {
			const created = await create({ type: 'json-signature', request: { payload, purpose: 'p' } });
			const { rpcRequest } = await openPage(created.interactionUrl);
			const result = await desk.answer({ ...rpcRequest, params: { ...rpcRequest.params, payload: { ...payload, approved: false } } });
			await postAnswer(created.interactionUrl, { result });
			expect((await interaction(created.interactionId)).rejectionReason).toBe('content_mismatch');
		});

		it('rejects a forged signature', async () => {
			const created = await create({ type: 'json-signature', request: { payload, purpose: 'p' } });
			const { rpcRequest } = await openPage(created.interactionUrl);
			const result = await desk.answer(rpcRequest);
			const other = await FakeDesk.create();
			result.signature.publicKey = other.publicKey;
			await postAnswer(created.interactionUrl, { result });
			expect((await interaction(created.interactionId)).rejectionReason).toBe('invalid_signature');
		});

		it('escapes the payload in the page', async () => {
			const created = await create({ type: 'json-signature', request: { payload: { note: '"><script>alert(1)</script>' }, purpose: 'p' } });
			const { html, rpcRequest } = await openPage(created.interactionUrl);
			expect(html).not.toContain('<script>alert(1)</script>');
			expect(rpcRequest.params.payload.note).toBe('"><script>alert(1)</script>');
		});

		it('validates the request', async () => {
			const invalid = [
				{ purpose: 'p' },
				{ payload, purpose: '' },
				{ payload, purpose: 'p', notValidAfter: Date.now() - 1000 },
				{ payload, purpose: 'p', options: { includePublicKey: false } },
				{ payload, purpose: 'p', unknownField: 1 },
			];
			for (const request of invalid) {
				const created = await api('POST', '/desk-clients/shop/interactions', { type: 'json-signature', request });
				expect(created.status, JSON.stringify(request)).toBe(400);
			}
		});
	});

	describe('clients', () => {
		it('refuses the types, redirect URIs and clients that are not allowed', async () => {
			expect((await api('POST', '/desk-clients/auth-only/interactions', { type: 'json-signature', request: { payload: {}, purpose: 'p' } })).status).toBe(403);
			expect((await api('POST', '/desk-clients/shop/interactions', { type: 'unknown' })).status).toBe(400);
			expect((await api('POST', '/desk-clients/shop/interactions', { type: 'authentication', redirectUri: 'https://evil.example/' })).status).toBe(400);
			expect((await api('POST', '/desk-clients/nobody/interactions', { type: 'authentication' })).status).toBe(404);
		});

		it('only shows its own interactions to a client', async () => {
			const created = await create({ type: 'authentication' });
			expect((await api('GET', `/desk-clients/auth-only/interactions/${created.interactionId}`)).status).toBe(404);
		});

		it('expires the interactions nobody answered in time', async () => {
			const created = await create({ type: 'authentication' });
			await DeskInteractionEntity.update({ id: created.interactionId }, { expiresAt: new Date(Date.now() - 1000) });
			const { html, rpcRequest } = await openPage(created.interactionUrl);
			expect(rpcRequest).toBeUndefined();
			expect(html).toContain('This request is expired');
			expect((await postAnswer(created.interactionUrl, { declined: true })).status).toBe(400);
			expect((await interaction(created.interactionId)).status).toBe('expired');
		});

		it('lists the interactions by external reference', async () => {
			await create({ type: 'authentication', externalReference: 'listed' });
			const listed = await api('GET', '/desk-clients/shop/interactions?externalReference=listed');
			expect(listed.body.total).toBe(1);
			expect(listed.body.items[0].result).toBeUndefined();
		});
	});

	describe('admin UI', () => {
		it('creates a client from the form, then shows it with its interactions', async () => {
			const form = new URLSearchParams();
			form.set('name', 'Back office');
			form.set('slug', 'back-office');
			form.append('allowedInteractionTypes', 'authentication');
			form.append('allowedInteractionTypes', 'json-signature');
			form.set('allowedRedirectUris', 'https://bo.example/callback\nhttps://bo.example/other/');
			form.set('interactionTtlSeconds', '600');
			const posted = await fetch(`${baseUrl}/admin/desk/clients`, { method: 'POST', body: form, redirect: 'manual' });
			expect(posted.status).toBe(302);
			const location = posted.headers.get('location')!;
			expect(location, decodeURIComponent(location)).toMatch(/^\/admin\/desk\/clients\/[0-9a-f-]{36}\?/);

			const client = await app.get(DeskClientService).findByReference('back-office');
			expect(client.allowedInteractionTypes).toEqual(['authentication', 'json-signature']);
			expect(client.allowedRedirectUris).toEqual(['https://bo.example/callback', 'https://bo.example/other/']);
			expect(client.displayName).toBe('Back office');

			await create({ type: 'authentication', externalReference: 'admin-visible' }, 'back-office');
			const details = await (await fetch(`${baseUrl}/admin/desk/clients/${client.id}`)).text();
			expect(details).toContain('admin-visible');
			expect(details).toContain('/api/v1/desk-clients/back-office/interactions');

			const listing = await (await fetch(`${baseUrl}/admin/desk/clients`)).text();
			expect(listing).toContain('Back office');
			expect((await fetch(`${baseUrl}/admin/desk/clients/new`)).status).toBe(200);
			expect((await fetch(`${baseUrl}/admin/desk/clients/${client.id}/edit`)).status).toBe(200);
		});
	});

	describe('admin UI tries', () => {
		it('tries a JSON signature from the admin page and follows it to its verified result', async () => {
			const client = await app.get(DeskClientService).findByReference('shop');
			const form = new URLSearchParams({ type: 'json-signature', purpose: 'Admin test', payload: '{"documentId":"contract-42"}' });
			const tried = await fetch(`${baseUrl}/admin/desk/clients/${client.id}/try`, { method: 'POST', body: form, redirect: 'manual' });
			expect(tried.status).toBe(302);
			const adminPage = new URL(tried.headers.get('location')!, baseUrl).toString();
			const interactionId = adminPage.split('/').pop()!;
			expect(adminPage).toBe(`${baseUrl}/admin/desk/clients/${client.id}/interactions/${interactionId}`);

			const awaiting = await (await fetch(adminPage)).text();
			const interactionUrl = `${baseUrl}/desk/interactions/${interactionId}`;
			expect(awaiting).toContain(`href="${interactionUrl}"`);
			expect(awaiting).toContain('data-status-url');
			expect(await (await fetch(`${adminPage}/status`)).json()).toEqual({ status: 'awaiting', opened: false });

			// the administrator opens the page and answers with Carmentis Desk
			const { rpcRequest } = await openPage(interactionUrl);
			expect(rpcRequest.params.payload).toEqual({ documentId: 'contract-42' });
			expect(rpcRequest.params.context.purpose).toBe('Admin test');
			const answered = await postAnswer(interactionUrl, { result: await desk.answer(rpcRequest) });
			expect(answered.body.status).toBe('completed');

			// and is sent back to the admin page of the interaction
			const back = await fetch(answered.body.redirectUrl, { redirect: 'manual' });
			expect(new URL(back.headers.get('location')!, baseUrl).toString()).toBe(adminPage);
			const done = await (await fetch(adminPage)).text();
			expect(done).toContain('Verified result');
			expect(done).toContain('json-canonical+utf8');
			expect(done).not.toContain('data-status-url');
			expect((await interaction(interactionId)).externalReference).toBe('admin-test');
		});

		it('refuses invalid JSON and the types the client may not use', async () => {
			const shop = await app.get(DeskClientService).findByReference('shop');
			const invalid = await fetch(`${baseUrl}/admin/desk/clients/${shop.id}/try`, {
				method: 'POST', body: new URLSearchParams({ type: 'json-signature', payload: '{oops' }), redirect: 'manual',
			});
			const flash = (response: Response) => new URL(response.headers.get('location')!, baseUrl).searchParams.get('flash');
			expect(flash(invalid)).toContain('must be valid JSON');

			const authOnly = await app.get(DeskClientService).findByReference('auth-only');
			const forbidden = await fetch(`${baseUrl}/admin/desk/clients/${authOnly.id}/try`, {
				method: 'POST', body: new URLSearchParams({ type: 'json-signature', payload: '{}' }), redirect: 'manual',
			});
			expect(flash(forbidden)).toContain('not allowed');
		});
	});

	describe('OpenID Connect', () => {
		const redirectUri = 'https://shop.example/cb';
		const secrets: Record<string, string> = {};
		let discovery: any;

		/** A browser: keeps the cookies of the operator and follows its redirects. */
		class Browser {
			private cookies = new Map<string, string>();

			async get(url: string) {
				const response = await fetch(url, { redirect: 'manual', headers: { cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ') } });
				for (const header of response.headers.getSetCookie()) {
					const [pair, ...attributes] = header.split(';');
					const [name, ...value] = pair.split('=');
					const expired = attributes.some(attribute => /expires=thu, 01 jan 1970/i.test(attribute.trim()));
					if (expired || value.join('=') === '') this.cookies.delete(name.trim());
					else this.cookies.set(name.trim(), value.join('='));
				}
				return response;
			}

			/**
			 * Follows the authorization until the operator sends the user back to the client,
			 * answering the Desk sign-in with `answer` (or declining it).
			 */
			async authorize(url: string, answer: (rpc: any) => Promise<unknown> | 'decline'): Promise<URL> {
				for (let step = 0; step < 20; step++) {
					if (url.startsWith(redirectUri)) return new URL(url);
					if (/\/desk\/interactions\/[0-9a-f-]{36}$/.test(url)) {
						const { rpcRequest } = await openPage(url);
						const outcome = answer(rpcRequest);
						const posted = await postAnswer(url, outcome === 'decline' ? { declined: true } : { result: await outcome });
						url = posted.body.redirectUrl;
						continue;
					}
					const response = await this.get(url);
					if (response.status < 300 || response.status >= 400) {
						throw new Error(`Unexpected ${response.status} on ${url}: ${await response.text()}`);
					}
					url = new URL(response.headers.get('location')!, url).toString();
				}
				throw new Error('Too many redirects');
			}
		}

		function authorizeUrl(clientId: string, overrides: Record<string, string | undefined> = {}) {
			const verifier = randomBytes(32).toString('base64url');
			const params: Record<string, string | undefined> = {
				client_id: clientId,
				redirect_uri: redirectUri,
				response_type: 'code',
				scope: 'openid carmentis',
				state: randomBytes(8).toString('hex'),
				nonce: randomBytes(8).toString('hex'),
				code_challenge: createHash('sha256').update(verifier).digest('base64url'),
				code_challenge_method: 'S256',
				...overrides,
			};
			const url = new URL(discovery.authorization_endpoint);
			for (const [name, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(name, value);
			return { url: url.toString(), verifier, state: params.state!, nonce: params.nonce! };
		}

		async function exchange(clientId: string, code: string, verifier: string, secret = secrets[clientId]) {
			const response = await fetch(discovery.token_endpoint, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
					Authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`,
				},
				body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier }),
			});
			return { status: response.status, body: await response.json() as any };
		}

		async function signIn(clientId: string, browser = new Browser(), user = desk) {
			const request = authorizeUrl(clientId);
			const back = await browser.authorize(request.url, rpc => user.answer(rpc));
			expect(back.searchParams.get('state')).toBe(request.state);
			const code = back.searchParams.get('code');
			expect(code, back.toString()).toBeTruthy();
			const tokens = await exchange(clientId, code!, request.verifier);
			expect(tokens.status, JSON.stringify(tokens.body)).toBe(200);
			const { payload } = await jwtVerify(tokens.body.id_token, createRemoteJWKSet(new URL(discovery.jwks_uri)), {
				issuer: `${baseUrl}/oidc`,
				audience: clientId,
			});
			expect(payload.nonce).toBe(request.nonce);
			return { payload, tokens: tokens.body, code: code!, verifier: request.verifier };
		}

		beforeAll(async () => {
			const clients = app.get(DeskClientService);
			for (const [slug, oidcSubjectType] of [['shop-oidc', 'pairwise'], ['other-oidc', 'pairwise'], ['public-oidc', 'public']] as const) {
				const { oidcClientSecret } = await clients.create({
					slug,
					name: slug,
					displayName: `App ${slug}`,
					allowedInteractionTypes: [DeskInteractionType.AUTHENTICATION],
					interactionTtlSeconds: 300,
					oidcEnabled: true,
					oidcRedirectUris: [redirectUri],
					oidcSubjectType,
				});
				secrets[slug] = oidcClientSecret!;
			}
			discovery = await (await fetch(`${baseUrl}/oidc/.well-known/openid-configuration`)).json();
		});

		it('publishes its metadata', () => {
			expect(discovery.issuer).toBe(`${baseUrl}/oidc`);
			expect(discovery.scopes_supported).toEqual(expect.arrayContaining(['openid', 'carmentis']));
			expect(discovery.response_types_supported).toEqual(['code']);
			expect(discovery.code_challenge_methods_supported).toContain('S256');
			expect(discovery.subject_types_supported).toEqual(expect.arrayContaining(['public', 'pairwise']));
			expect(discovery.id_token_signing_alg_values_supported).toEqual(['ES256']);
		});

		it('signs the user in with Carmentis Desk and gives their public key', async () => {
			const { payload, tokens, code, verifier } = await signIn('shop-oidc');
			expect(payload.cmts_pk).toBe(desk.publicKey);
			// pairwise: not the account id (hash of the public key)
			expect(payload.sub).not.toBe(createHash('sha256').update(desk.publicKey).digest('base64url'));

			const userinfo = await (await fetch(discovery.userinfo_endpoint, { headers: { Authorization: `Bearer ${tokens.access_token}` } })).json() as any;
			expect(userinfo).toEqual({ sub: payload.sub, cmts_pk: desk.publicKey });

			// a code is used once
			expect((await exchange('shop-oidc', code, verifier)).body.error).toBe('invalid_grant');
		});

		it('gives a different pairwise sub to each client, and the hash of the key as public sub', async () => {
			const shop = (await signIn('shop-oidc')).payload.sub;
			const other = (await signIn('other-oidc')).payload.sub;
			const pub = (await signIn('public-oidc')).payload.sub;
			expect(shop).not.toBe(other);
			expect(pub).toBe(createHash('sha256').update(desk.publicKey).digest('base64url'));
			expect((await signIn('shop-oidc')).payload.sub).toBe(shop);
		});

		it('signs in again without Desk while the session lasts', async () => {
			const browser = new Browser();
			await signIn('shop-oidc', browser);
			const request = authorizeUrl('shop-oidc');
			const back = await browser.authorize(request.url, () => { throw new Error('Desk should not be asked again'); });
			expect(back.searchParams.get('code')).toBeTruthy();
		});

		it('sends the user back with access_denied when they decline', async () => {
			const request = authorizeUrl('shop-oidc');
			const back = await new Browser().authorize(request.url, () => 'decline');
			expect(back.searchParams.get('error')).toBe('access_denied');
			expect(back.searchParams.get('state')).toBe(request.state);
			expect(back.searchParams.get('code')).toBeNull();
		});

		it('refuses an authorization without PKCE', async () => {
			const request = authorizeUrl('shop-oidc', { code_challenge: undefined, code_challenge_method: undefined });
			const back = await new Browser().authorize(request.url, () => { throw new Error('Desk should not be asked'); });
			expect(back.searchParams.get('error')).toBe('invalid_request');
		});

		it('refuses a wrong secret, and the clients without OpenID Connect', async () => {
			const browser = new Browser();
			const request = authorizeUrl('shop-oidc');
			const back = await browser.authorize(request.url, rpc => desk.answer(rpc));
			const tokens = await exchange('shop-oidc', back.searchParams.get('code')!, request.verifier, 'wrong-secret');
			expect(tokens.status).toBe(401);
			expect(tokens.body.error).toBe('invalid_client');

			const response = await fetch(authorizeUrl('shop').url, { redirect: 'manual' });
			expect(response.status).toBe(400);
			expect(await response.text()).toContain('Sign-in error');
		});
	});
});
