import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { API_V1 } from '../api/ApiVersion';
import {
	CreatePresentationRequestDto,
	ListPresentationsQueryDto,
	Oid4vpProfileSummaryDto,
	PresentationDto,
	PresentationListDto,
	PresentationRequestCreatedDto,
} from '../dto/oid4vp/Oid4vpDtos';
import { Oid4vciAvailabilityService } from '../services/oid4vci/Oid4vciAvailabilityService';
import { Oid4vpProfileService } from '../services/oid4vp/Oid4vpProfileService';
import { Oid4vpPresentationService } from '../services/oid4vp/Oid4vpPresentationService';

/**
 * OpenID4VP verification, for third-party servers: presentation requests and their outcome
 * (status, holder key, disclosed claims). `:profile` is the id or the slug of a verifier.
 */
@ApiSecurity('api-key')
@ApiTags('OpenID4VP')
@Controller({ path: 'oid4vp-profiles', version: API_V1 })
export class Oid4vpApiController {
	constructor(
		private readonly availability: Oid4vciAvailabilityService,
		private readonly profileService: Oid4vpProfileService,
		private readonly presentationService: Oid4vpPresentationService,
	) {}

	@ApiOperation({ summary: 'Lists the OpenID4VP verifier profiles and their presentation templates' })
	@ApiResponse({ status: 200, type: [Oid4vpProfileSummaryDto] })
	@Get()
	async listProfiles(): Promise<Oid4vpProfileSummaryDto[]> {
		this.availability.assertAvailable();
		const profiles = await this.profileService.list();
		return Promise.all(profiles.map(async profile => ({
			id: profile.id,
			slug: profile.slug,
			name: profile.name,
			enabled: profile.enabled,
			clientId: (await this.profileService.getVerifierIdentity(profile).catch(() => undefined))?.clientId ?? '',
			templates: (profile.templates ?? []).filter(template => template.enabled).map(template => ({
				templateId: template.templateId,
				name: template.name,
				description: template.description ?? undefined,
				dcqlQuery: template.dcqlQuery,
			})),
		})));
	}

	@ApiOperation({
		summary: 'Creates a presentation request',
		description: 'Asks a wallet for credentials, described by a template of the verifier or by a DCQL query. Show the returned request URI (or QR code) to the user, then poll the presentation until it is no longer "awaiting".',
	})
	@ApiResponse({ status: 201, type: PresentationRequestCreatedDto })
	@Post(':profile/presentations')
	async create(@Param('profile') profileRef: string, @Body() body: CreatePresentationRequestDto): Promise<PresentationRequestCreatedDto> {
		const profile = await this.profileService.findByReference(profileRef);
		return this.presentationService.create(profile.id, body);
	}

	@ApiOperation({
		summary: 'Returns a presentation: status, holder key and disclosed claims',
		description: 'Status: awaiting (the wallet has not answered), accepted (claims and holder key available), rejected (see rejectionReason and errors) or expired.',
	})
	@ApiResponse({ status: 200, type: PresentationDto })
	@Get(':profile/presentations/:presentationId')
	async get(@Param('profile') profileRef: string, @Param('presentationId') presentationId: string): Promise<PresentationDto> {
		const profile = await this.profileService.findByReference(profileRef);
		return this.presentationService.get(profile.id, presentationId);
	}

	@ApiOperation({ summary: 'Lists the presentations of a verifier (without claims)' })
	@ApiResponse({ status: 200, type: PresentationListDto })
	@Get(':profile/presentations')
	async list(@Param('profile') profileRef: string, @Query() query: ListPresentationsQueryDto): Promise<PresentationListDto> {
		const profile = await this.profileService.findByReference(profileRef);
		return this.presentationService.list(profile.id, { externalReference: query.externalReference, status: query.status }, query.limit ?? 100);
	}

	@ApiOperation({ summary: 'Deletes a presentation and its claims' })
	@ApiResponse({ status: 204 })
	@HttpCode(204)
	@Delete(':profile/presentations/:presentationId')
	async delete(@Param('profile') profileRef: string, @Param('presentationId') presentationId: string): Promise<void> {
		const profile = await this.profileService.findByReference(profileRef);
		await this.presentationService.delete(profile.id, presentationId);
	}
}
