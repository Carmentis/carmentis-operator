import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Render, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import * as QRCode from 'qrcode';
import { OperatorConfigService } from '../../config/services/operator-config.service';
import { DeskClientEntity } from '../../entities/DeskClientEntity';
import { DeskInteractionEntity } from '../../entities/DeskInteractionEntity';
import { DeskClientInput, DeskClientService } from '../../services/desk/DeskClientService';
import { DeskInteractionService } from '../../services/desk/DeskInteractionService';
import { CARMENTIS_SCOPE, OidcProviderService } from '../../services/oidc/OidcProviderService';
import { DeskInteractionStatus, DeskInteractionType } from '../../types/desk';
import { emptyToUndefined, getErrorMessage, redirectWithFlash } from '../../utils/AdminForm';
import { OPERATOR_ADMIN_UI_PREFIX } from './OperatorAdminUiController';

const CLIENTS_PATH = `${OPERATOR_ADMIN_UI_PREFIX}/desk/clients`;
/** External reference of the interactions created from the admin UI. */
const ADMIN_TEST_REFERENCE = 'admin-test';
const EXAMPLE_PAYLOAD = { documentId: 'contract-42', approved: true };

/**
 * Carmentis Desk clients: the relying parties allowed to create interactions (authentication,
 * JSON signature…) through the API or to sign users in with OpenID Connect, and their
 * interactions. The administrator can try an interaction from here and follow it live.
 */
@Controller(CLIENTS_PATH)
export class OperatorAdminUiDeskController {
	constructor(
		private readonly clients: DeskClientService,
		private readonly interactions: DeskInteractionService,
		private readonly oidc: OidcProviderService,
		private readonly config: OperatorConfigService,
	) {}

	@Get()
	@Render('desk-clients')
	async list(@Req() req: Request): Promise<any> {
		const clients = await this.clients.list();
		const counts = await Promise.all(clients.map(client => Promise.all([
			DeskInteractionEntity.count({ where: { clientId: client.id } }),
			DeskInteractionEntity.count({ where: { clientId: client.id, status: DeskInteractionStatus.COMPLETED } }),
		])));
		return {
			...this.page(req),
			clients: clients.map((client, index) => ({
				...client,
				typeTitles: this.typeTitles(client),
				interactionCount: counts[index][0],
				completedCount: counts[index][1],
			})),
		};
	}

	@Get('new')
	@Render('desk-client-form')
	newForm(@Req() req: Request): any {
		return {
			...this.page(req),
			mode: 'create',
			client: { interactionTtlSeconds: 300, allowedRedirectUrisText: '', oidcRedirectUrisText: '', oidcSubjectType: 'pairwise' },
			interactionTypes: this.interactionTypeChoices([]),
		};
	}

	@Post()
	async create(@Req() req: Request, @Body() body: Record<string, unknown>, @Res() res: Response) {
		try {
			const { client, oidcClientSecret } = await this.clients.create(this.toInput(body, String(body.slug ?? '')));
			if (oidcClientSecret) return this.renderSecret(req, res, client, oidcClientSecret);
			return redirectWithFlash(res, `${CLIENTS_PATH}/${client.id}`, 'Desk client created. Your server can now create interactions with an API key.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${CLIENTS_PATH}/new`, getErrorMessage(error, 'Could not create the Desk client.'), 'error');
		}
	}

	@Get(':id')
	@Render('desk-client-details')
	async details(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Query() query: Record<string, string>): Promise<any> {
		const client = await this.clients.findById(id);
		const status = Object.values(DeskInteractionStatus).includes(query.status as DeskInteractionStatus) ? query.status as DeskInteractionStatus : undefined;
		const filters = { externalReference: emptyToUndefined(query.externalReference), status };
		const interactions = await this.interactions.list(id, filters, 200);
		const issuer = this.oidc.getIssuer();
		return {
			...this.page(req),
			client: { ...client, typeTitles: this.typeTitles(client) },
			interactions: interactions.items,
			interactionTotal: interactions.total,
			filters,
			statuses: Object.values(DeskInteractionStatus),
			apiBase: `${this.config.getPublicUrl() ?? ''}/api/v1/desk-clients/${client.slug}/interactions`,
			oidc: client.oidcEnabled && issuer ? { issuer, discoveryUrl: `${issuer}/.well-known/openid-configuration`, scope: `openid ${CARMENTIS_SCOPE}` } : undefined,
			tryTypes: {
				authentication: client.allowedInteractionTypes.includes(DeskInteractionType.AUTHENTICATION),
				jsonSignature: client.allowedInteractionTypes.includes(DeskInteractionType.JSON_SIGNATURE),
			},
			canTry: client.enabled && !!this.config.getPublicUrl(),
			examplePayload: JSON.stringify(EXAMPLE_PAYLOAD, null, 2),
		};
	}

	@Get(':id/edit')
	@Render('desk-client-form')
	async editForm(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string): Promise<any> {
		const client = await this.clients.findById(id);
		return {
			...this.page(req),
			mode: 'edit',
			client: {
				...client,
				allowedRedirectUrisText: client.allowedRedirectUris.join('\n'),
				oidcRedirectUrisText: (client.oidcRedirectUris ?? []).join('\n'),
			},
			interactionTypes: this.interactionTypeChoices(client.allowedInteractionTypes),
		};
	}

	@Post(':id')
	async update(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>, @Res() res: Response) {
		try {
			const current = await this.clients.findById(id);
			const { slug: _slug, ...input } = this.toInput(body, current.slug);
			const { client, oidcClientSecret } = await this.clients.update(id, { ...input, enabled: current.enabled });
			if (oidcClientSecret) return this.renderSecret(req, res, client, oidcClientSecret);
			return redirectWithFlash(res, `${CLIENTS_PATH}/${id}`, 'Desk client updated.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${CLIENTS_PATH}/${id}/edit`, getErrorMessage(error, 'Could not update the Desk client.'), 'error');
		}
	}

	@Post(':id/oidc-secret')
	async regenerateSecret(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
		try {
			const secret = await this.clients.regenerateOidcSecret(id);
			return this.renderSecret(req, res, await this.clients.findById(id), secret);
		} catch (error) {
			return redirectWithFlash(res, `${CLIENTS_PATH}/${id}`, getErrorMessage(error, 'Could not generate a new secret.'), 'error');
		}
	}

	@Post(':id/toggle')
	async toggle(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
		try {
			const client = await this.clients.findById(id);
			client.enabled = !client.enabled;
			await client.save();
			return redirectWithFlash(res, `${CLIENTS_PATH}/${id}`, client.enabled ? 'Desk client enabled.' : 'Desk client disabled.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${CLIENTS_PATH}/${id}`, getErrorMessage(error, 'Could not change the Desk client.'), 'error');
		}
	}

	@Post(':id/delete')
	async delete(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
		try {
			await this.clients.delete(id);
			return redirectWithFlash(res, CLIENTS_PATH, 'Desk client deleted.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${CLIENTS_PATH}/${id}`, getErrorMessage(error, 'Could not delete the Desk client.'), 'error');
		}
	}

	// --- tries ---

	/** Creates an interaction from the admin UI, to try the client with Carmentis Desk. */
	@Post(':id/try')
	async tryInteraction(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, string>, @Res() res: Response) {
		try {
			const client = await this.clients.findById(id);
			const type = String(body.type ?? '');
			let request: Record<string, unknown> | undefined;
			if (type === DeskInteractionType.JSON_SIGNATURE) {
				let payload: unknown;
				try {
					payload = JSON.parse(body.payload ?? '');
				} catch {
					return redirectWithFlash(res, `${CLIENTS_PATH}/${id}`, 'The data to sign must be valid JSON.', 'error');
				}
				request = { payload, purpose: emptyToUndefined(body.purpose) ?? 'Test from the operator' };
			}
			const created = await this.interactions.create(
				client,
				{ type, request, externalReference: ADMIN_TEST_REFERENCE },
				{ trustedRedirectUri: `${this.config.getPublicUrl()!.replace(/\/+$/, '')}${CLIENTS_PATH}/${id}/try/return` },
			);
			return res.redirect(`${CLIENTS_PATH}/${id}/interactions/${created.interactionId}`);
		} catch (error) {
			return redirectWithFlash(res, `${CLIENTS_PATH}/${id}`, getErrorMessage(error, 'Could not create the interaction.'), 'error');
		}
	}

	/** Where the page of a tried interaction sends the administrator back. */
	@Get(':id/try/return')
	tryReturn(@Param('id', ParseUUIDPipe) id: string, @Query('interaction_id') interactionId: string, @Res() res: Response) {
		const valid = /^[0-9a-f-]{36}$/i.test(String(interactionId ?? ''));
		return res.redirect(valid ? `${CLIENTS_PATH}/${id}/interactions/${interactionId}` : `${CLIENTS_PATH}/${id}`);
	}

	@Get(':id/interactions/:interactionId')
	@Render('desk-interaction-admin')
	async interaction(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Param('interactionId', ParseUUIDPipe) interactionId: string): Promise<any> {
		const client = await this.clients.findById(id);
		const view = await this.interactions.get(id, interactionId);
		let page: { url: string; qrCodeDataUrl: string } | undefined;
		if (view.status === DeskInteractionStatus.AWAITING) {
			const url = this.interactions.interactionUrl(interactionId);
			page = { url, qrCodeDataUrl: await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 2, width: 320 }) };
		}
		return {
			...this.page(req),
			client,
			interaction: view,
			page,
			resultJson: view.result ? JSON.stringify(view.result, null, 2) : undefined,
			apiJson: JSON.stringify(view, null, 2),
		};
	}

	/** Status of an interaction, polled by its admin page while it is awaiting. */
	@Get(':id/interactions/:interactionId/status')
	async interactionStatus(@Param('id', ParseUUIDPipe) id: string, @Param('interactionId', ParseUUIDPipe) interactionId: string) {
		const view = await this.interactions.get(id, interactionId);
		return { status: view.status, opened: !!view.openedAt };
	}

	// --- helpers ---

	private renderSecret(req: Request, res: Response, client: DeskClientEntity, secret: string) {
		const issuer = this.oidc.getIssuer();
		return res.render('desk-client-secret', {
			...this.page(req),
			client,
			secret,
			issuer,
			discoveryUrl: issuer ? `${issuer}/.well-known/openid-configuration` : undefined,
		});
	}

	private page(req: Request) {
		const publicUrl = this.config.getPublicUrl();
		return {
			currentSection: 'desk',
			user: (req as any).user,
			flash: req.query?.flash,
			flashType: req.query?.flashType,
			unavailabilityReason: publicUrl ? undefined : 'No public URL is configured (operator.public_url): the users could not reach the pages of the interactions.',
		};
	}

	private typeTitles(client: DeskClientEntity): string[] {
		const titles = new Map(this.clients.getInteractionTypes().map(({ type, title }) => [type, title]));
		return client.allowedInteractionTypes.map(type => titles.get(type) ?? type);
	}

	private interactionTypeChoices(selected: string[]) {
		return this.clients.getInteractionTypes().map(choice => ({ ...choice, checked: selected.includes(choice.type) }));
	}

	private toInput(body: Record<string, unknown>, slug: string): DeskClientInput {
		const types = body.allowedInteractionTypes;
		const lines = (value: unknown) => String(value ?? '').split(/[\s,]+/).filter(Boolean);
		return {
			slug,
			name: String(body.name ?? ''),
			displayName: emptyToUndefined(body.displayName),
			allowedInteractionTypes: Array.isArray(types) ? types.map(String) : types ? [String(types)] : [],
			allowedRedirectUris: lines(body.allowedRedirectUris),
			interactionTtlSeconds: Number(body.interactionTtlSeconds),
			oidcEnabled: body.oidcEnabled === 'on',
			oidcRedirectUris: lines(body.oidcRedirectUris),
			oidcSubjectType: body.oidcSubjectType === 'public' ? 'public' : 'pairwise',
		};
	}
}
