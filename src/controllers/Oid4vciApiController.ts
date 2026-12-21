import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { API_V1 } from '../api/ApiVersion';
import {
	CreateCredentialOfferDto,
	CredentialOfferCreatedDto,
	CredentialOfferStateDto,
	IssuedCredentialDto,
	IssuedCredentialListDto,
	ListIssuedCredentialsQueryDto,
	Oid4vciProfileSummaryDto,
} from '../dto/oid4vci/Oid4vciDtos';
import { Oid4vciProfileService } from '../services/oid4vci/Oid4vciProfileService';
import { Oid4vciOfferService } from '../services/oid4vci/Oid4vciOfferService';
import { Oid4vciIssuedCredentialService } from '../services/oid4vci/Oid4vciIssuedCredentialService';
import { Oid4vciAvailabilityService } from '../services/oid4vci/Oid4vciAvailabilityService';
import { Oid4vciProfileEntity } from '../entities/Oid4vciProfileEntity';
import { Oid4vciIssuedCredentialEntity } from '../entities/Oid4vciIssuedCredentialEntity';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * OpenID4VCI issuance, for third-party servers: credential offers and management of the
 * issued credentials (revocation, suspension). `:profile` is the id or the slug of a profile.
 */
@ApiSecurity('api-key')
@ApiTags('OpenID4VCI')
@Controller({ path: 'oid4vci-profiles', version: API_V1 })
export class Oid4vciApiController {
	constructor(
		private readonly availability: Oid4vciAvailabilityService,
		private readonly profileService: Oid4vciProfileService,
		private readonly offerService: Oid4vciOfferService,
		private readonly issuedCredentialService: Oid4vciIssuedCredentialService,
	) {}

	@ApiOperation({ summary: 'Lists the OpenID4VCI issuer profiles' })
	@ApiResponse({ status: 200, type: [Oid4vciProfileSummaryDto] })
	@Get()
	async listProfiles(): Promise<Oid4vciProfileSummaryDto[]> {
		this.availability.assertAvailable();
		const profiles = await this.profileService.list();
		return profiles.map(profile => ({
			id: profile.id,
			slug: profile.slug,
			name: profile.name,
			enabled: profile.enabled,
			credentialIssuer: this.availability.getIssuerUrl(profile.slug),
			credentialConfigurationIds: (profile.credentialConfigurations ?? []).filter(c => c.enabled).map(c => c.configurationId),
		}));
	}

	@ApiOperation({
		summary: 'Creates a credential offer',
		description: 'Creates a pre-authorized code credential offer. Hand the returned offer URI (or QR code) to the wallet of the user, and the transaction code, if any, through another channel.',
	})
	@ApiResponse({ status: 201, type: CredentialOfferCreatedDto })
	@Post(':profile/offers')
	async createOffer(@Param('profile') profileRef: string, @Body() body: CreateCredentialOfferDto): Promise<CredentialOfferCreatedDto> {
		const profile = await this.findProfile(profileRef);
		return this.offerService.createOffer(profile.id, {
			credentialConfigurationId: body.credentialConfigurationId,
			claims: body.claims,
			externalReference: body.externalReference,
			txCode: body.txCode,
			expiresInSeconds: body.expiresInSeconds,
			validUntil: body.validUntil ? new Date(body.validUntil) : undefined,
		});
	}

	@ApiOperation({ summary: 'Returns the state of a credential offer' })
	@ApiResponse({ status: 200, type: CredentialOfferStateDto })
	@Get(':profile/offers/:offerId')
	async getOffer(@Param('profile') profileRef: string, @Param('offerId') offerId: string): Promise<CredentialOfferStateDto> {
		const profile = await this.findProfile(profileRef);
		return this.offerService.getOffer(profile.id, offerId);
	}

	@ApiOperation({ summary: 'Lists the issued credentials (metadata only)' })
	@ApiResponse({ status: 200, type: IssuedCredentialListDto })
	@Get(':profile/credentials')
	async listCredentials(@Param('profile') profileRef: string, @Query() query: ListIssuedCredentialsQueryDto): Promise<IssuedCredentialListDto> {
		const profile = await this.findProfile(profileRef);
		const configurationId = query.credentialConfigurationId
			? (await this.profileService.findConfigurationByConfigurationId(profile.id, query.credentialConfigurationId)).id
			: undefined;
		const { items, total } = await this.issuedCredentialService.list(
			profile.id,
			{ externalReference: query.externalReference, status: query.status, configurationId },
			query.limit ?? 100,
			query.offset ?? 0,
		);
		return { items: items.map(item => this.toDto(item)), total };
	}

	@ApiOperation({ summary: 'Returns an issued credential (metadata only)' })
	@ApiResponse({ status: 200, type: IssuedCredentialDto })
	@Get(':profile/credentials/:credentialId')
	async getCredential(@Param('profile') profileRef: string, @Param('credentialId') credentialId: string): Promise<IssuedCredentialDto> {
		const profile = await this.findProfile(profileRef);
		return this.toDto(await this.issuedCredentialService.findById(profile.id, credentialId));
	}

	@ApiOperation({ summary: 'Revokes an issued credential', description: 'A revocation is definitive.' })
	@ApiResponse({ status: 200, type: IssuedCredentialDto })
	@HttpCode(200)
	@Post(':profile/credentials/:credentialId/revoke')
	async revoke(@Param('profile') profileRef: string, @Param('credentialId') credentialId: string): Promise<IssuedCredentialDto> {
		const profile = await this.findProfile(profileRef);
		await this.issuedCredentialService.revoke(profile.id, credentialId);
		return this.toDto(await this.issuedCredentialService.findById(profile.id, credentialId));
	}

	@ApiOperation({ summary: 'Suspends an issued credential' })
	@ApiResponse({ status: 200, type: IssuedCredentialDto })
	@HttpCode(200)
	@Post(':profile/credentials/:credentialId/suspend')
	async suspend(@Param('profile') profileRef: string, @Param('credentialId') credentialId: string): Promise<IssuedCredentialDto> {
		const profile = await this.findProfile(profileRef);
		await this.issuedCredentialService.suspend(profile.id, credentialId);
		return this.toDto(await this.issuedCredentialService.findById(profile.id, credentialId));
	}

	@ApiOperation({ summary: 'Reactivates a suspended credential' })
	@ApiResponse({ status: 200, type: IssuedCredentialDto })
	@HttpCode(200)
	@Post(':profile/credentials/:credentialId/reactivate')
	async reactivate(@Param('profile') profileRef: string, @Param('credentialId') credentialId: string): Promise<IssuedCredentialDto> {
		const profile = await this.findProfile(profileRef);
		await this.issuedCredentialService.reactivate(profile.id, credentialId);
		return this.toDto(await this.issuedCredentialService.findById(profile.id, credentialId));
	}

	private async findProfile(reference: string): Promise<Oid4vciProfileEntity> {
		this.availability.assertAvailable();
		return UUID_PATTERN.test(reference)
			? this.profileService.findById(reference)
			: this.profileService.findBySlug(reference);
	}

	private toDto(credential: Oid4vciIssuedCredentialEntity): IssuedCredentialDto {
		return {
			credentialId: credential.id,
			credentialConfigurationId: credential.configuration?.configurationId,
			vct: credential.vct,
			status: credential.status,
			externalReference: credential.externalReference ?? undefined,
			offerId: credential.offerId ?? undefined,
			holderJwkThumbprint: credential.holderJwkThumbprint,
			issuedAt: credential.issuedAt,
			expiresAt: credential.expiresAt ?? undefined,
			statusChangedAt: credential.statusChangedAt ?? undefined,
		};
	}
}
