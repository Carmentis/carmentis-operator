import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Render, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { supportedJoseAlgorithms } from '@cmts-dev/carmentis-sdk-vc';
import { KeyManagementService } from '../../services/KeyManagementService';
import { CertificateService } from '../../services/CertificateService';
import { Oid4vciAvailabilityService } from '../../services/oid4vci/Oid4vciAvailabilityService';
import { Oid4vciProfileService, ProfileInput } from '../../services/oid4vci/Oid4vciProfileService';
import { Oid4vciMetadataService } from '../../services/oid4vci/Oid4vciMetadataService';
import { Oid4vciOfferService } from '../../services/oid4vci/Oid4vciOfferService';
import { Oid4vciIssuedCredentialService } from '../../services/oid4vci/Oid4vciIssuedCredentialService';
import { Oid4vciStatusListService } from '../../services/oid4vci/Oid4vciStatusListService';
import { CredentialConfigurationDefinition } from '../../services/oid4vci/Oid4vciCredentialSchemaService';
import { CREDENTIAL_TEMPLATES, findCredentialTemplate } from '../../services/oid4vci/credentialTemplates';
import { Oid4vciProfileEntity } from '../../entities/Oid4vciProfileEntity';
import { Oid4vciCredentialConfigurationEntity } from '../../entities/Oid4vciCredentialConfigurationEntity';
import { Oid4vciIssuedCredentialEntity } from '../../entities/Oid4vciIssuedCredentialEntity';
import { Oid4vciOfferEntity } from '../../entities/Oid4vciOfferEntity';
import { CertificateEntity } from '../../entities/CertificateEntity';
import { ApiKeyEntity } from '../../entities/ApiKeyEntity';
import { CredentialOfferScheme, IssuedCredentialStatus } from '../../types/oid4vci';
import { emptyToUndefined, getErrorMessage, redirectWithFlash } from '../../utils/AdminForm';
import { OPERATOR_ADMIN_UI_PREFIX } from './OperatorAdminUiController';

const PROFILES_PATH = `${OPERATOR_ADMIN_UI_PREFIX}/oid4vci/profiles`;
const TABS = ['configurations', 'offers', 'credentials', 'settings'] as const;
const DAY = 24 * 3600;
/** Filters of the issued credentials tab, kept when an action redirects back to it. */
const CREDENTIAL_FILTERS = ['externalReference', 'status', 'configurationId'] as const;

/**
 * OpenID4VCI issuer profiles: each profile is a credential issuer with its key, its
 * certificate and its credential configurations; the credentials it issued can be suspended
 * and revoked from here.
 */
@Controller(PROFILES_PATH)
export class OperatorAdminUiOid4vciController {
	constructor(
		private readonly availability: Oid4vciAvailabilityService,
		private readonly profileService: Oid4vciProfileService,
		private readonly metadataService: Oid4vciMetadataService,
		private readonly offerService: Oid4vciOfferService,
		private readonly issuedCredentialService: Oid4vciIssuedCredentialService,
		private readonly statusListService: Oid4vciStatusListService,
		private readonly keyManagementService: KeyManagementService,
		private readonly certificateService: CertificateService,
	) {}

	@Get()
	@Render('oid4vci-profiles')
	async list(@Req() req: Request): Promise<any> {
		const [profiles, keys, certificateCount, apiKeyCount] = await Promise.all([
			this.profileService.list(),
			this.keyManagementService.list(),
			CertificateEntity.count(),
			ApiKeyEntity.count(),
		]);
		const thumbprints = new Map(keys.map(key => [key.id, key.thumbprint]));
		const issuedCounts = await Promise.all(profiles.map(profile => Oid4vciIssuedCredentialEntity.count({ where: { profileId: profile.id } })));
		const hasConfiguration = profiles.some(profile => (profile.credentialConfigurations ?? []).some(c => c.enabled));
		// Path to a first issued credential: shown until every step is done.
		const steps = [
			{ title: 'Key', text: 'Signs the credentials.', done: keys.length > 0, href: '/admin/keys/new', action: 'Create a key' },
			{ title: 'Certificate', text: 'Sent in x5c, required by HAIP.', done: certificateCount > 0, href: '/admin/keys', action: 'Add a certificate' },
			{ title: 'Issuer', text: 'Publishes the metadata.', done: profiles.length > 0, href: `${PROFILES_PATH}/new`, action: 'Create an issuer' },
			{ title: 'Configuration', text: 'Declares a credential type.', done: hasConfiguration, href: profiles[0] ? `${PROFILES_PATH}/${profiles[0].id}` : undefined, action: 'Add a configuration' },
			{ title: 'API key', text: 'Lets your server create offers.', done: apiKeyCount > 0, href: '/admin/api-keys/new', action: 'Create an API key' },
		];
		const current = steps.findIndex(step => !step.done);
		return {
			...this.page(req),
			steps: steps.map((step, index) => ({ ...step, current: index === current })),
			showSteps: current !== -1,
			profiles: profiles.map((profile, index) => ({
				...profile,
				thumbprint: thumbprints.get(profile.privateKeyId),
				haip: !!profile.certificateId,
				issuerUrl: this.issuerUrl(profile),
				enabledConfigurations: (profile.credentialConfigurations ?? []).filter(c => c.enabled).length,
				issuedCount: issuedCounts[index],
			})),
		};
	}

	@Get('new')
	async newForm(@Req() req: Request, @Res() res: Response) {
		if (!this.availability.isAvailable()) {
			return redirectWithFlash(res, PROFILES_PATH, 'OpenID4VCI is disabled: configure operator.public_url first.', 'error');
		}
		return res.render('oid4vci-profile-form', {
			...this.page(req),
			mode: 'create',
			profile: {
				offerScheme: CredentialOfferScheme.OPENID_CREDENTIAL_OFFER,
				dpopRequired: true,
				walletAttestationRequired: false,
				preAuthorizedCodeTtlSeconds: 600,
				display: [{ locale: 'en', name: '' }],
			},
			...(await this.keyChoices()),
		});
	}

	@Post()
	async create(@Body() body: Record<string, string>, @Res() res: Response) {
		try {
			this.availability.assertAvailable();
			const profile = await this.profileService.create(this.toProfileInput(body, body.slug));
			return redirectWithFlash(res, `${PROFILES_PATH}/${profile.id}`, 'Issuer created. Add a credential configuration to start issuing.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/new`, getErrorMessage(error, 'Could not create the issuer.'), 'error');
		}
	}

	@Get(':id')
	@Render('oid4vci-profile-details')
	async details(
		@Req() req: Request,
		@Param('id', ParseUUIDPipe) id: string,
		@Query() query: Record<string, string>,
	): Promise<any> {
		const profile = await this.profileService.findById(id);
		const tab = (TABS as readonly string[]).includes(query.tab) ? query.tab : 'configurations';
		const configurations = [...(profile.credentialConfigurations ?? [])].sort((a, b) => a.configurationId.localeCompare(b.configurationId));
		const issuedCounts = await Promise.all(configurations.map(c => this.profileService.hasIssued(c.id)));

		const statusFilter = Object.values(IssuedCredentialStatus).includes(query.status as IssuedCredentialStatus)
			? query.status as IssuedCredentialStatus
			: undefined;
		const filters = {
			externalReference: emptyToUndefined(query.externalReference),
			status: statusFilter,
			configurationId: emptyToUndefined(query.configurationId),
		};
		const [offers, issued, statusLists, issuerKey, offerCount, credentialCount] = await Promise.all([
			tab === 'offers' ? this.offerService.listForProfile(id, 100) : [],
			tab === 'credentials' ? this.issuedCredentialService.list(id, filters, 200) : { items: [], total: 0 },
			tab === 'settings' ? this.statusListService.listForProfile(id) : [],
			this.keyManagementService.findEntity(profile.privateKeyId).then(key => this.keyManagementService.describe(key)),
			Oid4vciOfferEntity.count({ where: { profileId: id } }),
			Oid4vciIssuedCredentialEntity.count({ where: { profileId: id } }),
		]);
		const counts: Record<string, number | undefined> = {
			configurations: configurations.length,
			offers: offerCount,
			credentials: credentialCount,
		};
		const returnQuery = new URLSearchParams(
			CREDENTIAL_FILTERS.flatMap(name => (filters[name] ? [[name, filters[name] as string]] : [])),
		).toString();
		const endpoints = this.availability.isAvailable() ? this.metadataService.getEndpoints(profile.slug) : undefined;
		const publicUrl = this.availability.isAvailable() ? this.availability.getPublicUrl() : undefined;
		const certificate = profile.certificate
			? { ...profile.certificate, ...this.certificateService.expiryFlags(profile.certificate) }
			: undefined;

		return {
			...this.page(req),
			tab,
			tabs: TABS.map(name => ({ name, active: name === tab, count: counts[name] })),
			returnQuery,
			hasFilters: returnQuery !== '',
			profile: { ...profile, haip: !!profile.certificateId, issuerUrl: this.issuerUrl(profile) },
			issuerKey,
			certificate,
			endpoints,
			wellKnown: publicUrl && {
				credentialIssuer: `${publicUrl}/.well-known/openid-credential-issuer/oid4vci/${profile.slug}`,
				authorizationServer: `${publicUrl}/.well-known/oauth-authorization-server/oid4vci/${profile.slug}`,
				jwtVcIssuer: `${publicUrl}/.well-known/jwt-vc-issuer/oid4vci/${profile.slug}`,
			},
			apiPath: `/api/v1/oid4vci-profiles/${profile.slug}/offers`,
			configurations: configurations.map((configuration, index) => ({
				...configuration,
				hasIssued: issuedCounts[index],
				claimCount: configuration.claims.length,
				displayName: configuration.display[0]?.name ?? configuration.configurationId,
			})),
			templates: CREDENTIAL_TEMPLATES,
			offers,
			issued: issued.items,
			issuedTotal: issued.total,
			filters,
			statuses: Object.values(IssuedCredentialStatus),
			statusLists,
		};
	}

	@Get(':id/edit')
	async editForm(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
		const profile = await this.profileService.findById(id);
		return res.render('oid4vci-profile-form', {
			...this.page(req),
			mode: 'edit',
			profile,
			...(await this.keyChoices()),
		});
	}

	@Post(':id')
	async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, string>, @Res() res: Response) {
		try {
			const { slug: _slug, ...input } = this.toProfileInput(body, '');
			await this.profileService.update(id, input);
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=settings`, 'Issuer updated.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}/edit`, getErrorMessage(error, 'Could not update the issuer.'), 'error');
		}
	}

	@Post(':id/toggle')
	async toggle(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
		try {
			const profile = await this.profileService.findById(id);
			await this.profileService.setEnabled(id, !profile.enabled);
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=settings`, profile.enabled ? 'Issuer disabled.' : 'Issuer enabled.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=settings`, getErrorMessage(error, 'Could not change the issuer.'), 'error');
		}
	}

	@Post(':id/delete')
	async delete(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
		try {
			await this.profileService.delete(id);
			return redirectWithFlash(res, PROFILES_PATH, 'Issuer deleted.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}?tab=settings`, getErrorMessage(error, 'Could not delete the issuer.'), 'error');
		}
	}

	// --- credential configurations ---

	@Get(':id/configurations/new')
	async newConfigurationForm(
		@Req() req: Request,
		@Param('id', ParseUUIDPipe) id: string,
		@Query('template') templateId: string | undefined,
		@Res() res: Response,
	) {
		const profile = await this.profileService.findById(id);
		const template = findCredentialTemplate(templateId);
		const definition: CredentialConfigurationDefinition = template?.definition ?? {
			configurationId: '',
			vct: '',
			claims: [],
			objectDisclosures: [],
			display: [{ locale: 'en', name: '' }],
			defaultValiditySeconds: 365 * DAY,
			maxValiditySeconds: 5 * 365 * DAY,
			txCodeRequired: false,
			allowedProofAlgs: null,
		};
		return res.render('oid4vci-configuration-form', this.configurationFormModel(req, profile, 'create', definition, false));
	}

	@Post(':id/configurations')
	@HttpCode(200)
	async createConfiguration(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, string>, @Res() res: Response) {
		try {
			const configuration = await this.profileService.createConfiguration(id, this.parseDefinition(body.definition));
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}/configurations/${configuration.id}/edit`, 'Credential configuration created.', 'success');
		} catch (error) {
			return this.renderConfigurationError(res, id, 'create', body.definition, error);
		}
	}

	@Get(':id/configurations/:configurationId/edit')
	async editConfigurationForm(
		@Req() req: Request,
		@Param('id', ParseUUIDPipe) id: string,
		@Param('configurationId', ParseUUIDPipe) configurationId: string,
		@Res() res: Response,
	) {
		const profile = await this.profileService.findById(id);
		const configuration = await this.profileService.findConfiguration(id, configurationId);
		const model = this.configurationFormModel(req, profile, 'edit', this.toDefinition(configuration), await this.profileService.hasIssued(configuration.id));
		return res.render('oid4vci-configuration-form', {
			...model,
			configuration,
			offerExample: JSON.stringify({
				credentialConfigurationId: configuration.configurationId,
				claims: this.exampleClaims(configuration),
				externalReference: 'your-reference',
			}, null, 2),
			canTryOffer: this.availability.isAvailable() && profile.enabled && configuration.enabled,
			offerClaimsJson: JSON.stringify(this.exampleClaims(configuration), null, 2),
		});
	}

	@Post(':id/configurations/:configurationId')
	@HttpCode(200)
	async updateConfiguration(
		@Param('id', ParseUUIDPipe) id: string,
		@Param('configurationId', ParseUUIDPipe) configurationId: string,
		@Body() body: Record<string, string>,
		@Res() res: Response,
	) {
		try {
			await this.profileService.updateConfiguration(id, configurationId, this.parseDefinition(body.definition));
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}/configurations/${configurationId}/edit`, 'Credential configuration saved.', 'success');
		} catch (error) {
			return this.renderConfigurationError(res, id, 'edit', body.definition, error, configurationId);
		}
	}

	@Post(':id/configurations/:configurationId/toggle')
	async toggleConfiguration(
		@Param('id', ParseUUIDPipe) id: string,
		@Param('configurationId', ParseUUIDPipe) configurationId: string,
		@Res() res: Response,
	) {
		try {
			const configuration = await this.profileService.findConfiguration(id, configurationId);
			await this.profileService.setConfigurationEnabled(id, configurationId, !configuration.enabled);
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}`, configuration.enabled ? 'Configuration disabled.' : 'Configuration enabled.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}`, getErrorMessage(error, 'Could not change the configuration.'), 'error');
		}
	}

	@Post(':id/configurations/:configurationId/delete')
	async deleteConfiguration(
		@Param('id', ParseUUIDPipe) id: string,
		@Param('configurationId', ParseUUIDPipe) configurationId: string,
		@Res() res: Response,
	) {
		try {
			await this.profileService.deleteConfiguration(id, configurationId);
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}`, 'Configuration deleted.', 'success');
		} catch (error) {
			return redirectWithFlash(res, `${PROFILES_PATH}/${id}`, getErrorMessage(error, 'Could not delete the configuration.'), 'error');
		}
	}

	/** Creates an offer from the admin UI, to try a configuration with a wallet. */
	@Post(':id/configurations/:configurationId/test-offer')
	@HttpCode(200)
	async testOffer(
		@Req() req: Request,
		@Param('id', ParseUUIDPipe) id: string,
		@Param('configurationId', ParseUUIDPipe) configurationId: string,
		@Body() body: Record<string, string>,
		@Res() res: Response,
	) {
		const target = `${PROFILES_PATH}/${id}/configurations/${configurationId}/edit`;
		try {
			const profile = await this.profileService.findById(id);
			const configuration = await this.profileService.findConfiguration(id, configurationId);
			let claims: unknown;
			try {
				claims = JSON.parse(body.claims ?? '');
			} catch {
				throw new BadRequestException('The claims are not valid JSON');
			}
			const offer = await this.offerService.createOffer(id, {
				credentialConfigurationId: configuration.configurationId,
				claims: claims as Record<string, unknown>,
				externalReference: emptyToUndefined(body.externalReference),
				txCode: body.txCode === 'on',
			});
			return res.render('oid4vci-offer-created', { ...this.page(req), profile, configuration, offer });
		} catch (error) {
			return redirectWithFlash(res, target, getErrorMessage(error, 'Could not create the offer.'), 'error');
		}
	}

	// --- issued credentials ---

	@Post(':id/credentials/:credentialId/:action')
	async changeCredentialStatus(
		@Param('id', ParseUUIDPipe) id: string,
		@Param('credentialId', ParseUUIDPipe) credentialId: string,
		@Param('action') action: string,
		@Body() body: Record<string, string>,
		@Res() res: Response,
	) {
		// Only the known filters are kept: the redirection stays on this page.
		const submitted = new URLSearchParams(body?.returnQuery ?? '');
		const returnQuery = new URLSearchParams({ tab: 'credentials' });
		for (const name of CREDENTIAL_FILTERS) {
			const value = submitted.get(name);
			if (value) returnQuery.set(name, value);
		}
		const back = `${PROFILES_PATH}/${id}?${returnQuery.toString()}`;
		try {
			if (action === 'revoke') await this.issuedCredentialService.revoke(id, credentialId);
			else if (action === 'suspend') await this.issuedCredentialService.suspend(id, credentialId);
			else if (action === 'reactivate') await this.issuedCredentialService.reactivate(id, credentialId);
			else throw new BadRequestException('Unknown action');
			const done = { revoke: 'revoked', suspend: 'suspended', reactivate: 'reactivated' }[action];
			return redirectWithFlash(res, back, `Credential ${done}.`, 'success');
		} catch (error) {
			return redirectWithFlash(res, back, getErrorMessage(error, 'Could not change the status of the credential.'), 'error');
		}
	}

	// --- helpers ---

	private page(req: Request) {
		return {
			currentSection: 'oid4vci',
			user: (req as any).user,
			flash: req.query?.flash,
			flashType: req.query?.flashType,
			available: this.availability.isAvailable(),
			unavailabilityReason: this.availability.getUnavailabilityReason(),
		};
	}

	private issuerUrl(profile: Oid4vciProfileEntity): string | undefined {
		return this.availability.isAvailable() ? this.availability.getIssuerUrl(profile.slug) : undefined;
	}

	/** Keys that can sign credentials, with their certificates. */
	private async keyChoices() {
		const keys = (await this.keyManagementService.list()).filter(key => key.alg);
		const withCertificates = await Promise.all(keys.map(async key => ({
			id: key.id,
			label: `${key.label ?? 'Unnamed key'} (${key.alg})`,
			certificates: (await this.certificateService.listForKey(key.id))
				.filter(certificate => !certificate.expired)
				.map(certificate => ({ id: certificate.id, label: `${certificate.subject} (until ${new Date(certificate.notAfter).toISOString().slice(0, 10)}, ${certificate.source})` })),
		})));
		return {
			keys: withCertificates,
			keysJson: JSON.stringify(withCertificates),
			offerSchemes: Object.values(CredentialOfferScheme),
		};
	}

	private toProfileInput(body: Record<string, string>, slug: string): ProfileInput {
		const display = [0, 1, 2]
			.map(index => ({
				locale: emptyToUndefined(body[`display_${index}_locale`])?.trim(),
				name: (body[`display_${index}_name`] ?? '').trim(),
				logoUri: emptyToUndefined(body[`display_${index}_logoUri`])?.trim(),
			}))
			.filter(entry => entry.name);
		return {
			slug,
			name: body.name ?? '',
			enabled: true,
			privateKeyId: body.privateKeyId,
			certificateId: emptyToUndefined(body.certificateId) ?? null,
			display,
			offerScheme: body.offerScheme as CredentialOfferScheme,
			dpopRequired: body.dpopRequired === 'on',
			walletAttestationRequired: body.walletAttestationRequired === 'on',
			preAuthorizedCodeTtlSeconds: Number(body.preAuthorizedCodeTtlSeconds),
		};
	}

	private parseDefinition(json: string | undefined): CredentialConfigurationDefinition {
		let parsed: unknown;
		try {
			parsed = JSON.parse(json ?? '');
		} catch {
			throw new BadRequestException('The configuration is not valid JSON');
		}
		if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
			throw new BadRequestException('The configuration must be a JSON object');
		}
		const definition = parsed as Partial<CredentialConfigurationDefinition>;
		if (!Array.isArray(definition.claims)) throw new BadRequestException('"claims" must be an array');
		return {
			configurationId: String(definition.configurationId ?? ''),
			vct: String(definition.vct ?? ''),
			claims: definition.claims.map(claim => ({
				path: Array.isArray(claim?.path) ? claim.path.map(String) : [],
				type: claim?.type,
				array: claim?.array === true,
				mandatory: claim?.mandatory === true,
				selectivelyDisclosable: claim?.selectivelyDisclosable !== false,
				display: Array.isArray(claim?.display) ? claim.display : [],
			})),
			objectDisclosures: Array.isArray(definition.objectDisclosures) ? definition.objectDisclosures : [],
			display: Array.isArray(definition.display) ? definition.display : [],
			defaultValiditySeconds: Number(definition.defaultValiditySeconds),
			maxValiditySeconds: Number(definition.maxValiditySeconds),
			txCodeRequired: definition.txCodeRequired === true,
			allowedProofAlgs: Array.isArray(definition.allowedProofAlgs) && definition.allowedProofAlgs.length > 0
				? definition.allowedProofAlgs.map(String)
				: null,
		};
	}

	private toDefinition(configuration: Oid4vciCredentialConfigurationEntity): CredentialConfigurationDefinition {
		return {
			configurationId: configuration.configurationId,
			vct: configuration.vct,
			claims: configuration.claims,
			objectDisclosures: configuration.objectDisclosures ?? [],
			display: configuration.display,
			defaultValiditySeconds: configuration.defaultValiditySeconds,
			maxValiditySeconds: configuration.maxValiditySeconds,
			txCodeRequired: configuration.txCodeRequired,
			allowedProofAlgs: configuration.allowedProofAlgs ?? null,
		};
	}

	private configurationFormModel(req: Request, profile: Oid4vciProfileEntity, mode: 'create' | 'edit', definition: CredentialConfigurationDefinition | string, locked: boolean) {
		return {
			...this.page(req),
			mode,
			profile,
			locked,
			definitionJson: typeof definition === 'string' ? definition : JSON.stringify(definition, null, 2),
			proofAlgorithmsJson: JSON.stringify(supportedJoseAlgorithms()),
			templates: CREDENTIAL_TEMPLATES,
		};
	}

	/** Shows the form again with what was submitted, so that nothing typed is lost. */
	private async renderConfigurationError(res: Response, profileId: string, mode: 'create' | 'edit', submitted: string | undefined, error: unknown, configurationId?: string) {
		const req = res.req as Request;
		const profile = await this.profileService.findById(profileId);
		const configuration = configurationId ? await this.profileService.findConfiguration(profileId, configurationId) : undefined;
		const locked = configuration ? await this.profileService.hasIssued(configuration.id) : false;
		return res.render('oid4vci-configuration-form', {
			...this.configurationFormModel(req, profile, mode, submitted ?? '{}', locked),
			configuration,
			flash: getErrorMessage(error, 'Could not save the configuration.'),
			flashType: 'error',
		});
	}

	/** Example claims of a configuration, for the API documentation shown in the admin UI. */
	private exampleClaims(configuration: Oid4vciCredentialConfigurationEntity): Record<string, unknown> {
		const claims: Record<string, unknown> = {};
		for (const claim of configuration.claims) {
			let node = claims;
			claim.path.slice(0, -1).forEach(segment => {
				node[segment] = node[segment] ?? {};
				node = node[segment] as Record<string, unknown>;
			});
			const example = { string: 'text', number: 1, boolean: true, date: '2000-01-31' }[claim.type];
			node[claim.path[claim.path.length - 1]] = claim.array ? [example] : example;
		}
		return claims;
	}
}
