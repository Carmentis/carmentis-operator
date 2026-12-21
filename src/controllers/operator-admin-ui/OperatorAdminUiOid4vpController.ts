import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Render, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import * as QRCode from 'qrcode';
import { KeyManagementService } from '../../services/KeyManagementService';
import { CertificateService } from '../../services/CertificateService';
import { Oid4vciAvailabilityService } from '../../services/oid4vci/Oid4vciAvailabilityService';
import { Oid4vpProfileService, VerifierProfileInput } from '../../services/oid4vp/Oid4vpProfileService';
import { Oid4vpPresentationService } from '../../services/oid4vp/Oid4vpPresentationService';
import { Oid4vpProfileEntity } from '../../entities/Oid4vpProfileEntity';
import { Oid4vpPresentationEntity } from '../../entities/Oid4vpPresentationEntity';
import { Oid4vciProfileEntity } from '../../entities/Oid4vciProfileEntity';
import { Oid4vciCredentialConfigurationEntity } from '../../entities/Oid4vciCredentialConfigurationEntity';
import { ApiKeyEntity } from '../../entities/ApiKeyEntity';
import { IssuerTrustRule, PresentationRequestScheme, PresentationStatus } from '../../types/oid4vp';
import { emptyToUndefined, getErrorMessage, redirectWithFlash } from '../../utils/AdminForm';
import { OPERATOR_ADMIN_UI_PREFIX } from './OperatorAdminUiController';
import { PRESENTATION_EXAMPLES } from '../../services/oid4vp/presentationExamples';

const PROFILES_PATH = `${OPERATOR_ADMIN_UI_PREFIX}/oid4vp/profiles`;
const TABS = ['presentations', 'templates', 'trust', 'settings'] as const;
const PRESENTATION_FILTERS = ['externalReference', 'status'] as const;
const TRUST_RULE_LABELS: Record<string, string> = {
	[IssuerTrustRule.LOCAL]: 'Issuer of this operator',
	[IssuerTrustRule.LISTED]: 'Trusted issuer',
	[IssuerTrustRule.CERTIFICATE_AUTHORITY]: 'Trusted certification authority',
	[IssuerTrustRule.ANY]: 'Any issuer accepted',
};

/**
 * OpenID4VP verifier profiles: their templates, trust settings and presentations. The
 * administrator can try a presentation from here and follow it live.
 */
@Controller(PROFILES_PATH)
export class OperatorAdminUiOid4vpController {
	constructor(
		private readonly availability: Oid4vciAvailabilityService,
		private readonly profileService: Oid4vpProfileService,
		private readonly presentationService: Oid4vpPresentationService,
		private readonly keyManagementService: KeyManagementService,
		private readonly certificateService: CertificateService,
	) {}

	@Get()
	@Render('oid4vp-profiles')
	async list(@Req() req: Request): Promise<any> {
		const [profiles, keys, apiKeyCount] = await Promise.all([
			this.profileService.list(),
			this.keyManagementService.list(),
			ApiKeyEntity.count(),
		]);
		const thumbprints = new Map(keys.map(key => [key.id, key.thumbprint]));
		const counts = await Promise.all(profiles.map(profile => Promise.all([
			Oid4vpPresentationEntity.count({ where: { profileId: profile.id } }),
			Oid4vpPresentationEntity.count({ where: { profileId: profile.id, status: PresentationStatus.ACCEPTED } }),
		])));
		const withCertificate = keys.some(key => key.certificates > 0);
		const hasTemplate = profiles.some(profile => (profile.templates ?? []).some(template => template.enabled));
		const steps = [
			{ title: 'Key', text: 'Signs the requests.', done: keys.length > 0, href: '/admin/keys/new', action: 'Create a key' },
			{ title: 'Certificate', text: 'Identifies the verifier to wallets.', done: withCertificate, href: '/admin/keys', action: 'Add a certificate' },
			{ title: 'Verifier', text: 'Name, trust and settings.', done: profiles.length > 0, href: `${PROFILES_PATH}/new`, action: 'Create a verifier' },
			{ title: 'Template', text: 'What to ask the wallets.', done: hasTemplate, href: profiles[0] ? `${PROFILES_PATH}/${profiles[0].id}/templates/new` : undefined, action: 'Add a template' },
			{ title: 'API key', text: 'Lets your server ask for presentations.', done: apiKeyCount > 0, href: '/admin/api-keys/new', action: 'Create an API key' },
		];
		const current = steps.findIndex(step => !step.done);
		return {
			...this.page(req),
			steps: steps.map((step, index) => ({ ...step, current: index === current })),
			showSteps: current !== -1,
			profiles: profiles.map((profile, index) => ({
				...profile,
				thumbprint: thumbprints.get(profile.privateKeyId),
				templateCount: (profile.templates ?? []).filter(template => template.enabled).length,
				presentationCount: counts[index][0],
				acceptedCount: counts[index][1],
				trustSummary: this.trustSummary(profile),
			})),
		};
	}

	@Get('new')
	async newForm(@Req() req: Request, @Res() res: Response) {
		if (!this.availability.isAvailable()) {
			return redirectWithFlash(res, PROFILES_PATH, 'Verification is disabled: configure operator.public_url first.', 'error');
		}
		return res.render('oid4vp-profile-form', {
			...this.page(req),
			mode: 'create',
			profile: {
				display: { name: '' },
				requestScheme: PresentationRequestScheme.OPENID4VP,
				requestTtlSeconds: 300,
				rejectSuspended: true,
				rejectUnavailableStatus: true,
				allowedRedirectUris: [],
			},
			...(await this.keyChoices()),
		});
	}

	@Post()
	async create(@Body() body: Record<string, string>, @Res() res: Response) {
		try {
			this.availability.assertAvailable();
			const profile = await this.profileService.create(this.toProfileInput(body, body.slug));
			return redirectWithFlash(res, `${PROFILES_PATH}/${profile.id}?tab=trust`, 'Verifier created. Choose the issuers it trusts, then add a presentation template.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/new`, getErrorMessage(error, 'Could not create the verifier.'), 'error');
		}
	}

	@Get(':id')
	@Render('oid4vp-profile-details')
	async details(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Query() query: Record<string, string>): Promise<any> {
		const profile = await this.profileService.findById(id);
		const tab = (TABS as readonly string[]).includes(query.tab) ? query.tab : 'presentations';
		const statusFilter = Object.values(PresentationStatus).includes(query.status as PresentationStatus) ? query.status as PresentationStatus : undefined;
		const filters = { externalReference: emptyToUndefined(query.externalReference), status: statusFilter };
		const [presentations, presentationCount, verifierKey, identity, localIssuers] = await Promise.all([
			tab === 'presentations' ? this.presentationService.list(id, filters, 200) : { items: [], total: 0 },
			Oid4vpPresentationEntity.count({ where: { profileId: id } }),
			this.keyManagementService.findEntity(profile.privateKeyId).then(key => this.keyManagementService.describe(key)),
			this.profileService.getVerifierIdentity(profile).catch(() => undefined),
			Oid4vciProfileEntity.find({ order: { name: 'ASC' } }),
		]);
		const certificate = profile.certificate
			? { ...profile.certificate, ...this.certificateService.expiryFlags(profile.certificate) }
			: undefined;
		const templates = [...(profile.templates ?? [])].sort((a, b) => a.templateId.localeCompare(b.templateId));
		const counts: Record<string, number | undefined> = {
			presentations: presentationCount,
			templates: templates.length,
			trust: (profile.trustAnyIssuer ? 1 : 0) + profile.trustedLocalIssuerIds.length + (profile.trustedIssuers ?? []).length + (profile.trustedCas ?? []).length,
		};
		const returnQuery = new URLSearchParams(
			PRESENTATION_FILTERS.flatMap(name => (filters[name] ? [[name, filters[name] as string]] : [])),
		).toString();
		return {
			...this.page(req),
			tab,
			tabs: TABS.map(name => ({ name, active: name === tab, count: counts[name] })),
			profile: { ...profile, verifierUrl: this.availability.isAvailable() ? this.presentationService.verifierUrl(profile.slug) : undefined },
			verifierKey,
			clientId: identity?.clientId,
			certificate,
			apiPath: `/api/v1/oid4vp-profiles/${profile.slug}/presentations`,
			templates: templates.map(template => ({ ...template, credentialCount: Array.isArray((template.dcqlQuery as any).credentials) ? (template.dcqlQuery as any).credentials.length : 0 })),
			enabledTemplates: templates.filter(template => template.enabled),
			presentations: presentations.items,
			presentationTotal: presentations.total,
			filters,
			returnQuery,
			hasFilters: returnQuery !== '',
			statuses: Object.values(PresentationStatus),
			localIssuers: localIssuers.map(issuer => ({
				id: issuer.id,
				name: issuer.name,
				slug: issuer.slug,
				trusted: profile.trustedLocalIssuerIds.includes(issuer.id),
				issuerUrl: this.availability.isAvailable() ? this.availability.getIssuerUrl(issuer.slug) : undefined,
			})),
			trustedIssuers: (profile.trustedIssuers ?? []).map(entry => ({ ...entry, pinned: entry.pinnedJwk ? 'key' : entry.pinnedCertificatePem ? 'certificate' : undefined })),
			trustedCas: (profile.trustedCas ?? []).map(authority => ({ ...authority, expired: new Date(authority.notAfter).getTime() < Date.now() })),
			trustSummary: this.trustSummary(profile),
		};
	}

	@Get(':id/edit')
	async editForm(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
		const profile = await this.profileService.findById(id);
		return res.render('oid4vp-profile-form', {
			...this.page(req),
			mode: 'edit',
			profile: { ...profile, allowedRedirectUrisText: profile.allowedRedirectUris.join('\n') },
			...(await this.keyChoices()),
		});
	}

	@Post(':id')
	async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, string>, @Res() res: Response) {
		try {
			const { slug: _slug, ...input } = this.toProfileInput(body, '');
			await this.profileService.update(id, input);
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=settings`, 'Verifier updated.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}/edit`, getErrorMessage(error, 'Could not update the verifier.'), 'error');
		}
	}

	@Post(':id/toggle')
	async toggle(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
		try {
			const profile = await this.profileService.findById(id);
			await this.profileService.setEnabled(id, !profile.enabled);
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=settings`, profile.enabled ? 'Verifier disabled.' : 'Verifier enabled.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=settings`, getErrorMessage(error, 'Could not change the verifier.'), 'error');
		}
	}

	@Post(':id/delete')
	async delete(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
		try {
			await this.profileService.delete(id);
			return redirectWithFlash(res, PROFILES_PATH, 'Verifier deleted.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=settings`, getErrorMessage(error, 'Could not delete the verifier.'), 'error');
		}
	}

	// --- trust ---

	@Post(':id/trust')
	async updateTrust(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>, @Res() res: Response) {
		try {
			const local = body.trustedLocalIssuerIds;
			await this.profileService.updateTrust(id, {
				trustAnyIssuer: body.trustAnyIssuer === 'on',
				trustedLocalIssuerIds: Array.isArray(local) ? local.map(String) : typeof local === 'string' ? [local] : [],
			});
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=trust`, 'Trust settings saved.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=trust`, getErrorMessage(error, 'Could not save the trust settings.'), 'error');
		}
	}

	@Post(':id/trust/issuers')
	async addTrustedIssuer(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, string>, @Res() res: Response) {
		try {
			await this.profileService.addTrustedIssuer(id, {
				issuer: body.issuer,
				label: body.label,
				pinnedKey: body.pinning === 'key' ? body.pinnedKey : undefined,
				pinnedCertificatePem: body.pinning === 'certificate' ? body.pinnedCertificatePem : undefined,
			});
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=trust`, 'Issuer added to the trusted issuers.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=trust`, getErrorMessage(error, 'Could not add the issuer.'), 'error');
		}
	}

	@Post(':id/trust/issuers/:entryId/delete')
	async deleteTrustedIssuer(@Param('id', ParseUUIDPipe) id: string, @Param('entryId', ParseUUIDPipe) entryId: string, @Res() res: Response) {
		try {
			await this.profileService.deleteTrustedIssuer(id, entryId);
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=trust`, 'Issuer removed.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=trust`, getErrorMessage(error, 'Could not remove the issuer.'), 'error');
		}
	}

	@Post(':id/trust/cas')
	async addTrustedCa(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, string>, @Res() res: Response) {
		try {
			const created = await this.profileService.addTrustedCas(id, body.pem, body.label);
			const message = created.length === 0 ? 'These authorities were already trusted.' : `${created.length} certification ${created.length === 1 ? 'authority' : 'authorities'} added.`;
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=trust`, message, 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=trust`, getErrorMessage(error, 'Could not add the certification authority.'), 'error');
		}
	}

	@Post(':id/trust/cas/:caId/delete')
	async deleteTrustedCa(@Param('id', ParseUUIDPipe) id: string, @Param('caId', ParseUUIDPipe) caId: string, @Res() res: Response) {
		try {
			await this.profileService.deleteTrustedCa(id, caId);
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=trust`, 'Certification authority removed.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=trust`, getErrorMessage(error, 'Could not remove the certification authority.'), 'error');
		}
	}

	// --- templates ---

	@Get(':id/templates/new')
	async newTemplate(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Query('example') example: string | undefined, @Res() res: Response) {
		const profile = await this.profileService.findById(id);
		const examples = await this.templateExamples();
		const chosen = examples.find(candidate => candidate.id === example);
		return res.render('oid4vp-template-form', {
			...this.page(req),
			mode: 'create',
			profile,
			examples,
			template: chosen
				? { templateId: chosen.templateId, name: chosen.name, description: 'templateDescription' in chosen ? chosen.templateDescription : chosen.description }
				: { templateId: '', name: '', description: '' },
			dcqlJson: JSON.stringify(chosen?.dcqlQuery ?? { credentials: [] }, null, 2),
		});
	}

	@Post(':id/templates')
	async createTemplate(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, string>, @Res() res: Response) {
		try {
			const template = await this.profileService.createTemplate(id, this.toTemplateInput(body));
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}/templates/${template.id}/edit`, 'Template created. Try it with a wallet below.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}/templates/new`, getErrorMessage(error, 'Could not create the template.'), 'error');
		}
	}

	@Get(':id/templates/:templateId/edit')
	async editTemplate(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Param('templateId', ParseUUIDPipe) templateId: string, @Res() res: Response) {
		const profile = await this.profileService.findById(id);
		const template = await this.profileService.findTemplate(id, templateId);
		return res.render('oid4vp-template-form', {
			...this.page(req),
			mode: 'edit',
			profile,
			template,
			dcqlJson: JSON.stringify(template.dcqlQuery, null, 2),
			apiExample: JSON.stringify({ templateId: template.templateId, externalReference: 'your-reference' }, null, 2),
			canTry: this.availability.isAvailable() && profile.enabled && template.enabled,
		});
	}

	@Post(':id/templates/:templateId')
	async updateTemplate(@Param('id', ParseUUIDPipe) id: string, @Param('templateId', ParseUUIDPipe) templateId: string, @Body() body: Record<string, string>, @Res() res: Response) {
		try {
			await this.profileService.updateTemplate(id, templateId, this.toTemplateInput(body));
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}/templates/${templateId}/edit`, 'Template saved.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}/templates/${templateId}/edit`, getErrorMessage(error, 'Could not save the template.'), 'error');
		}
	}

	@Post(':id/templates/:templateId/toggle')
	async toggleTemplate(@Param('id', ParseUUIDPipe) id: string, @Param('templateId', ParseUUIDPipe) templateId: string, @Res() res: Response) {
		try {
			const template = await this.profileService.findTemplate(id, templateId);
			await this.profileService.setTemplateEnabled(id, templateId, !template.enabled);
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=templates`, template.enabled ? 'Template disabled.' : 'Template enabled.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=templates`, getErrorMessage(error, 'Could not change the template.'), 'error');
		}
	}

	@Post(':id/templates/:templateId/delete')
	async deleteTemplate(@Param('id', ParseUUIDPipe) id: string, @Param('templateId', ParseUUIDPipe) templateId: string, @Res() res: Response) {
		try {
			await this.profileService.deleteTemplate(id, templateId);
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=templates`, 'Template deleted.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=templates`, getErrorMessage(error, 'Could not delete the template.'), 'error');
		}
	}

	// --- presentations ---

	/** Creates a presentation request from the admin UI, to try a template with a wallet. */
	@Post(':id/try')
	async tryPresentation(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, string>, @Res() res: Response) {
		const back = body.templateUuid ? `${PROFILES_PATH}/${id}/templates/${body.templateUuid}/edit` : `${PROFILES_PATH}/${id}`;
		try {
			const created = await this.presentationService.create(id, {
				templateId: emptyToUndefined(body.templateId),
				dcqlQuery: body.templateId ? undefined : emptyToUndefined(body.dcqlQuery),
				expectedHolderKey: emptyToUndefined(body.expectedHolderKey),
				externalReference: emptyToUndefined(body.externalReference) ?? 'admin-test',
			});
			return res.redirect(`${PROFILES_PATH}/${id}/presentations/${created.presentationId}`);
		} catch (error) {
			return redirectWithFlash(res, back, getErrorMessage(error, 'Could not create the presentation request.'), 'error');
		}
	}

	@Get(':id/presentations/:presentationId')
	@Render('oid4vp-presentation')
	async presentation(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Param('presentationId', ParseUUIDPipe) presentationId: string, @Query('reveal') reveal: string | undefined): Promise<any> {
		const profile = await this.profileService.findById(id);
		const view = await this.presentationService.get(id, presentationId);
		// The claims are personal data: they are only shown when the administrator asks for them.
		const revealed = reveal === 'claims';
		let request: { requestUri: string; qrCodeDataUrl: string } | undefined;
		if (view.status === PresentationStatus.AWAITING) {
			const { requestUri } = await this.presentationService.requestLinks(profile, view.presentationId);
			request = { requestUri, qrCodeDataUrl: await QRCode.toDataURL(requestUri, { errorCorrectionLevel: 'M', margin: 2, width: 320 }) };
		}
		return {
			...this.page(req),
			profile,
			presentation: {
				...view,
				dcqlJson: JSON.stringify(view.dcqlQuery, null, 2),
				credentials: (view.credentials ?? []).map(credential => ({
					...credential,
					trustedByLabel: TRUST_RULE_LABELS[credential.trustedBy] ?? credential.trustedBy,
					claimCount: flattenClaims(credential.claims).length,
					claimRows: revealed ? flattenClaims(credential.claims) : undefined,
				})),
			},
			revealed,
			request,
			apiJson: revealed ? JSON.stringify(view, null, 2) : undefined,
		};
	}

	/** Status of a presentation, polled by the presentation page while it is awaiting. */
	@Get(':id/presentations/:presentationId/status')
	async presentationStatus(@Param('id', ParseUUIDPipe) id: string, @Param('presentationId', ParseUUIDPipe) presentationId: string) {
		const view = await this.presentationService.get(id, presentationId);
		return { status: view.status, requestFetched: !!view.requestFetchedAt };
	}

	@Post(':id/presentations/:presentationId/delete')
	@HttpCode(302)
	async deletePresentation(@Param('id', ParseUUIDPipe) id: string, @Param('presentationId', ParseUUIDPipe) presentationId: string, @Body() body: Record<string, string> | undefined, @Res() res: Response) {
		const submitted = new URLSearchParams(body?.returnQuery ?? '');
		const returnQuery = new URLSearchParams({ tab: 'presentations' });
		for (const name of PRESENTATION_FILTERS) {
			const value = submitted.get(name);
			if (value) returnQuery.set(name, value);
		}
		const back = `${PROFILES_PATH}/${id}?${returnQuery.toString()}`;
		try {
			await this.presentationService.delete(id, presentationId);
			return redirectWithFlash(res, back, 'Presentation deleted.', 'success');
		} catch (error) {
			return redirectWithFlash(res, back, getErrorMessage(error, 'Could not delete the presentation.'), 'error');
		}
	}

	// --- helpers ---

	private page(req: Request) {
		return {
			currentSection: 'oid4vp',
			user: (req as any).user,
			flash: req.query?.flash,
			flashType: req.query?.flashType,
			available: this.availability.isAvailable(),
			unavailabilityReason: this.availability.getUnavailabilityReason(),
		};
	}

	private trustSummary(profile: Oid4vpProfileEntity): string {
		if (profile.trustAnyIssuer) return 'Any issuer';
		const parts: string[] = [];
		const local = profile.trustedLocalIssuerIds.length;
		const listed = (profile.trustedIssuers ?? []).length;
		const cas = (profile.trustedCas ?? []).length;
		if (local) parts.push(`${local} local issuer${local > 1 ? 's' : ''}`);
		if (listed) parts.push(`${listed} listed issuer${listed > 1 ? 's' : ''}`);
		if (cas) parts.push(`${cas} CA${cas > 1 ? 's' : ''}`);
		return parts.length ? parts.join(', ') : 'Nobody yet';
	}

	/** Keys having a valid certificate: a verifier needs both. */
	private async keyChoices() {
		const keys = (await this.keyManagementService.list()).filter(key => key.alg);
		const withCertificates = (await Promise.all(keys.map(async key => ({
			id: key.id,
			label: `${key.label ?? 'Unnamed key'} (${key.alg})`,
			certificates: (await this.certificateService.listForKey(key.id))
				.filter(certificate => !certificate.expired)
				.map(certificate => ({ id: certificate.id, label: `${certificate.subject} (until ${new Date(certificate.notAfter).toISOString().slice(0, 10)})` })),
		})))).filter(key => key.certificates.length > 0);
		return {
			keys: withCertificates,
			keysJson: JSON.stringify(withCertificates),
			requestSchemes: Object.values(PresentationRequestScheme),
			hasKeys: keys.length > 0,
		};
	}

	/** Starting points of a template: the generic examples and the credentials of the local issuers. */
	private async templateExamples() {
		const configurations = await Oid4vciCredentialConfigurationEntity.find({ where: { enabled: true }, relations: { profile: true } });
		const local = configurations.map(configuration => {
			const name = configuration.display?.[0]?.name ?? configuration.configurationId;
			const issuerName = configuration.profile?.name ?? 'this operator';
			const required = configuration.claims.filter(claim => claim.mandatory).length;
			return {
				id: `local:${configuration.id}`,
				name,
				description: `Issued by ${issuerName}. Asks for its ${required} required claims.`,
				templateDescription: `${name}, issued by ${issuerName}.`,
				templateId: configuration.configurationId,
				dcqlQuery: {
					credentials: [{
						id: configuration.configurationId,
						format: 'dc+sd-jwt',
						meta: { vct_values: [configuration.vct] },
						claims: configuration.claims.filter(claim => claim.mandatory).map(claim => ({ path: claim.path })),
					}],
				},
				local: true,
			};
		});
		return [...local, ...PRESENTATION_EXAMPLES.map(example => ({ ...example, local: false }))];
	}

	private toTemplateInput(body: Record<string, string>) {
		return {
			templateId: body.templateId,
			name: body.name,
			description: body.description,
			dcqlQuery: body.dcqlQuery,
		};
	}

	private toProfileInput(body: Record<string, string>, slug: string): VerifierProfileInput {
		return {
			slug,
			name: body.name ?? '',
			enabled: true,
			privateKeyId: body.privateKeyId,
			certificateId: body.certificateId,
			display: { name: body.displayName ?? '', logoUri: emptyToUndefined(body.logoUri) },
			requestScheme: body.requestScheme as PresentationRequestScheme,
			requestTtlSeconds: Number(body.requestTtlSeconds),
			rejectSuspended: body.rejectSuspended === 'on',
			rejectUnavailableStatus: body.rejectUnavailableStatus === 'on',
			allowedRedirectUris: (body.allowedRedirectUris ?? '').split(/[\s,]+/).filter(Boolean),
		};
	}
}

/** Claims as rows of dotted paths and display values, for the presentation page. */
function flattenClaims(claims: Record<string, unknown>, prefix = ''): { path: string; value: string }[] {
	const rows: { path: string; value: string }[] = [];
	for (const [name, value] of Object.entries(claims)) {
		const path = prefix ? `${prefix}.${name}` : name;
		if (value !== null && typeof value === 'object' && !Array.isArray(value)) rows.push(...flattenClaims(value as Record<string, unknown>, path));
		else rows.push({ path, value: Array.isArray(value) ? value.map(item => typeof item === 'object' ? JSON.stringify(item) : String(item)).join(', ') : String(value) });
	}
	return rows;
}
