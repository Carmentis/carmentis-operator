import { Injectable, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { DeskClientEntity } from '../../entities/DeskClientEntity';
import { DeskInteractionEntity } from '../../entities/DeskInteractionEntity';
import { DeskInteractionStatus, DeskInteractionType } from '../../types/desk';
import { DeskInteractionService } from '../desk/DeskInteractionService';
import { OIDC_INTERACTION_PATH_PREFIX, OidcProviderService } from './OidcProviderService';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** External reference of the Desk interaction started for an OpenID Connect interaction. */
const oidcReference = (uid: string) => `oidc:${uid}`;

/**
 * User side of an OpenID Connect authorization: the provider sends the user to
 * `/desk/oidc/<uid>`, where they sign in with a Desk `authentication` interaction of the client;
 * once it is completed, the authorization goes on with the public key of the user as account.
 * The consent is implicit: the clients are configured by the administrator of the operator.
 */
@Injectable()
export class OidcInteractionService {
	private readonly logger = new Logger(OidcInteractionService.name);

	constructor(
		private readonly oidc: OidcProviderService,
		private readonly interactions: DeskInteractionService,
	) {}

	/** Entry point of an interaction: starts the Desk sign-in, or grants the consent. */
	async start(uid: string, req: Request, res: Response): Promise<void> {
		const provider = await this.oidc.getProvider();
		const details = await provider.interactionDetails(req, res);
		if (details.uid !== uid) throw new Error('This sign-in does not match the current authorization');

		if (details.prompt.name === 'login') {
			const client = await DeskClientEntity.findOneByOrFail({ slug: String(details.params.client_id) });
			const created = await this.interactions.create(
				client,
				{ type: DeskInteractionType.AUTHENTICATION, externalReference: oidcReference(uid) },
				{ trustedRedirectUri: `${this.oidc.getPublicUrl()}/${OIDC_INTERACTION_PATH_PREFIX}/${uid}/login` },
			);
			res.redirect(303, created.interactionUrl);
			return;
		}

		if (details.prompt.name === 'consent') {
			const { prompt, params, session } = details;
			const grant = details.grantId
				? (await provider.Grant.find(details.grantId))!
				: new provider.Grant({ accountId: session!.accountId, clientId: String(params.client_id) });
			const missing = prompt.details as { missingOIDCScope?: string[]; missingOIDCClaims?: string[]; missingResourceScopes?: Record<string, string[]> };
			if (missing.missingOIDCScope) grant.addOIDCScope(missing.missingOIDCScope.join(' '));
			if (missing.missingOIDCClaims) grant.addOIDCClaims(missing.missingOIDCClaims);
			for (const [indicator, scopes] of Object.entries(missing.missingResourceScopes ?? {})) {
				grant.addResourceScope(indicator, scopes.join(' '));
			}
			const grantId = await grant.save();
			await provider.interactionFinished(req, res, { consent: { grantId } }, { mergeWithLastSubmission: true });
			return;
		}

		await provider.interactionFinished(req, res, { error: 'invalid_request', error_description: `Unsupported prompt ${details.prompt.name}` });
	}

	/** Back from the Desk sign-in: finishes the login with the verified public key, or fails the authorization. */
	async finishLogin(uid: string, deskInteractionId: string, responseCode: string, req: Request, res: Response): Promise<void> {
		const provider = await this.oidc.getProvider();
		const details = await provider.interactionDetails(req, res);
		if (details.uid !== uid) throw new Error('This sign-in does not match the current authorization');

		const interaction = UUID_PATTERN.test(deskInteractionId)
			? await DeskInteractionEntity.findOneBy({ id: deskInteractionId, externalReference: oidcReference(uid) })
			: null;
		if (!interaction || !interaction.responseCode || interaction.responseCode !== responseCode) {
			await provider.interactionFinished(req, res, { error: 'access_denied', error_description: 'The Carmentis Desk sign-in does not match this authorization' });
			return;
		}
		await this.interactions.get(interaction.clientId, interaction.id); // expires it if overdue
		const current = await DeskInteractionEntity.findOneByOrFail({ id: interaction.id });

		if (current.status === DeskInteractionStatus.AWAITING) {
			res.redirect(303, `${this.oidc.getPublicUrl()}/desk/interactions/${current.id}`);
			return;
		}
		if (current.status !== DeskInteractionStatus.COMPLETED || !current.subject) {
			const reason = current.status === DeskInteractionStatus.EXPIRED ? 'expired' : current.rejectionReason ?? current.status;
			await provider.interactionFinished(req, res, { error: 'access_denied', error_description: `The Carmentis Desk sign-in failed (${reason})` });
			return;
		}

		const accountId = await this.oidc.recordAccount(current.subject);
		this.logger.log(`OpenID Connect sign-in of ${accountId} for ${details.params.client_id}`);
		await provider.interactionFinished(
			req,
			res,
			{ login: { accountId, amr: ['hwk'] } },
			{ mergeWithLastSubmission: false },
		);
	}
}
