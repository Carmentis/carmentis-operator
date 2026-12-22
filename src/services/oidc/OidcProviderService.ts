import { INestApplication, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createHash, randomBytes } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { calculateJwkThumbprint, exportJWK, generateKeyPair, type JWK } from 'jose';
import Provider, { type Configuration, type KoaContextWithOIDC } from 'oidc-provider';
import { OperatorConfigService } from '../../config/services/operator-config.service';
import { OidcAccountEntity } from '../../entities/OidcAccountEntity';
import { OidcSecretEntity } from '../../entities/OidcSecretEntity';
import { OidcTypeormAdapter } from './OidcTypeormAdapter';

/** Path under which the OpenID Connect provider is served (its issuer is `<public_url>/oidc`). */
export const OIDC_PATH_PREFIX = 'oidc';
/** Path of the pages where the users sign in during an OpenID Connect authorization. */
export const OIDC_INTERACTION_PATH_PREFIX = 'desk/oidc';
/** Scope giving the `cmts_pk` claim: the Carmentis public key of the user. */
export const CARMENTIS_SCOPE = 'carmentis';

/**
 * OpenID Connect provider of the operator ("Sign in with Carmentis Desk"), built on
 * `oidc-provider`: authorization code flow with PKCE, for the Desk clients for which OpenID
 * Connect is enabled. Users sign in with a Desk `authentication` interaction (see
 * `OidcInteractionService`).
 *
 * The provider is built on first use from the configured public URL; its signing and cookie keys
 * are generated once and kept, encrypted, in the database.
 */
@Injectable()
export class OidcProviderService {
	private readonly logger = new Logger(OidcProviderService.name);
	private provider?: { issuer: string; instance: Promise<Provider> };

	constructor(private readonly config: OperatorConfigService) {}

	/** `<public_url>/oidc`, or `undefined` when no public URL is configured (the provider is then disabled). */
	getIssuer(): string | undefined {
		const publicUrl = this.getPublicUrl();
		return publicUrl ? `${publicUrl}/${OIDC_PATH_PREFIX}` : undefined;
	}

	getPublicUrl(): string | undefined {
		return this.config.getPublicUrl()?.replace(/\/+$/, '');
	}

	/** The provider for the current public URL. @throws Error when no public URL is configured. */
	async getProvider(): Promise<Provider> {
		const issuer = this.getIssuer();
		if (!issuer) throw new Error('OpenID Connect is disabled: no public URL is configured (operator.public_url)');
		if (this.provider?.issuer !== issuer) {
			const instance = this.createProvider(issuer);
			this.provider = { issuer, instance };
			instance.catch(() => { if (this.provider?.instance === instance) this.provider = undefined; });
		}
		return this.provider.instance;
	}

	/** Express handler of the provider endpoints, mounted under `/oidc`. */
	async handle(req: Request, res: Response): Promise<void> {
		if (!this.getIssuer()) {
			res.status(503).json({ error: 'temporarily_unavailable', error_description: 'OpenID Connect is disabled: no public URL is configured' });
			return;
		}
		const provider = await this.getProvider();
		await provider.callback()(req, res);
	}

	/** Records the user who just signed in, and returns their account id (hash of the public key). */
	async recordAccount(publicKey: string): Promise<string> {
		const id = createHash('sha256').update(publicKey).digest('base64url');
		await OidcAccountEntity.save(Object.assign(new OidcAccountEntity(), { id, publicKey, lastAuthenticatedAt: new Date() }));
		return id;
	}

	@Cron(CronExpression.EVERY_HOUR)
	async deleteExpired(): Promise<void> {
		const deleted = await OidcTypeormAdapter.deleteExpired();
		if (deleted) this.logger.debug(`Deleted ${deleted} expired OpenID Connect object(s)`);
	}

	private async createProvider(issuer: string): Promise<Provider> {
		const publicUrl = this.getPublicUrl()!;
		const [signingJwk, cookieKeys, pairwiseSalt] = await Promise.all([
			this.secret('id-token-signing-jwk', generateSigningJwk),
			this.secret('cookie-keys', async () => [randomBytes(32).toString('base64url')]),
			this.secret('pairwise-salt', async () => randomBytes(32).toString('base64url')),
		]);
		const secure = publicUrl.startsWith('https://');

		const configuration: Configuration = {
			adapter: (name: string) => new OidcTypeormAdapter(name),
			clients: [],
			jwks: { keys: [signingJwk as any] },
			cookies: {
				keys: cookieKeys as string[],
				long: { signed: true, secure, sameSite: 'lax' },
				short: { signed: true, secure, sameSite: 'lax' },
			},
			scopes: ['openid', CARMENTIS_SCOPE],
			claims: { openid: ['sub'], [CARMENTIS_SCOPE]: ['cmts_pk'] },
			// the claims of the granted scopes are also in the ID token, not only from userinfo
			conformIdTokenClaims: false,
			responseTypes: ['code'],
			pkce: { required: () => true },
			clientAuthMethods: ['client_secret_basic', 'client_secret_post'],
			clientDefaults: {
				grant_types: ['authorization_code'],
				response_types: ['code'],
				token_endpoint_auth_method: 'client_secret_basic',
				id_token_signed_response_alg: 'ES256',
			},
			enabledJWA: { idTokenSigningAlgValues: ['ES256'] },
			features: {
				devInteractions: { enabled: false },
				userinfo: { enabled: true },
				rpInitiatedLogout: { enabled: false },
			},
			subjectTypes: ['public', 'pairwise'],
			pairwiseIdentifier: (_ctx: KoaContextWithOIDC, accountId: string, client) =>
				createHash('sha256').update(`${client.clientId}|${accountId}|${pairwiseSalt}`).digest('base64url'),
			findAccount: async (_ctx: KoaContextWithOIDC, sub: string) => {
				const account = await OidcAccountEntity.findOneBy({ id: sub });
				if (!account) return undefined;
				return { accountId: account.id, claims: async () => ({ sub: account.id, cmts_pk: account.publicKey }) };
			},
			interactions: {
				url: (_ctx: KoaContextWithOIDC, interaction) => `${publicUrl}/${OIDC_INTERACTION_PATH_PREFIX}/${interaction.uid}`,
			},
			ttl: {
				AccessToken: 600,
				AuthorizationCode: 60,
				IdToken: 600,
				Interaction: 900,
				Session: 24 * 3600,
				Grant: 24 * 3600,
			},
			renderError: (ctx: KoaContextWithOIDC, out) => {
				ctx.type = 'html';
				ctx.body = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Sign-in error</title><link rel="stylesheet" href="/admin/static/admin.css"></head>`
					+ `<body class="login-page"><div class="login-container"><div class="login-card"><h1>Sign-in error</h1>`
					+ `<div class="flash flash-error">${escapeHtml(String(out.error_description ?? out.error))}</div></div></div></body></html>`;
			},
		};

		const provider = new Provider(issuer, configuration);
		provider.proxy = true;
		provider.on('server_error', (_ctx, error) => this.logger.error(`OpenID Connect server error: ${error.message}`, error.stack));
		this.logger.log(`OpenID Connect provider ready at ${issuer}`);
		return provider;
	}

	/** Reads a secret of the provider, creating it on first use (a concurrent creation keeps the first one). */
	private async secret<T>(name: string, create: () => Promise<T>): Promise<T> {
		const existing = await OidcSecretEntity.findOneBy({ name });
		if (existing) return existing.value as T;
		try {
			await OidcSecretEntity.insert(Object.assign(new OidcSecretEntity(), { name, value: await create() }));
		} catch {
			// created concurrently: the stored one wins
		}
		return (await OidcSecretEntity.findOneByOrFail({ name })).value as T;
	}
}

/** Serves the provider under `/oidc` (raw Express middleware, outside of the Nest guards). */
export function mountOidcProvider(app: INestApplication): void {
	app.use(`/${OIDC_PATH_PREFIX}`, (req: Request, res: Response, next: NextFunction) => {
		app.get(OidcProviderService).handle(req, res).catch(next);
	});
}

async function generateSigningJwk(): Promise<JWK> {
	const { privateKey } = await generateKeyPair('ES256', { extractable: true });
	const jwk = await exportJWK(privateKey);
	return { ...jwk, alg: 'ES256', use: 'sig', kid: await calculateJwkThumbprint(jwk) };
}

function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}
