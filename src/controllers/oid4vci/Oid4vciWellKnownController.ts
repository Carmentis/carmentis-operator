import { Controller, Get, Header, Param } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '../../decorators/PublicDecorator';
import { Oid4vciProfileService } from '../../services/oid4vci/Oid4vciProfileService';
import { Oid4vciMetadataService } from '../../services/oid4vci/Oid4vciMetadataService';
import { Oid4vciAvailabilityService } from '../../services/oid4vci/Oid4vciAvailabilityService';

/**
 * Well-known metadata of the issuers. The issuer identifier `<public_url>/oid4vci/<slug>` has a
 * path, so the well-known suffix is inserted between the host and the path (RFC 8414 §3.1).
 */
@Public()
@ApiExcludeController()
@Controller('.well-known')
export class Oid4vciWellKnownController {
	constructor(
		private readonly availability: Oid4vciAvailabilityService,
		private readonly profileService: Oid4vciProfileService,
		private readonly metadataService: Oid4vciMetadataService,
	) {}

	@Get('openid-credential-issuer/oid4vci/:slug')
	@Header('Cache-Control', 'public, max-age=60')
	async credentialIssuer(@Param('slug') slug: string) {
		this.availability.assertAvailable();
		return this.metadataService.getCredentialIssuerMetadata(await this.profileService.findBySlug(slug));
	}

	@Get('oauth-authorization-server/oid4vci/:slug')
	@Header('Cache-Control', 'public, max-age=60')
	async authorizationServer(@Param('slug') slug: string) {
		this.availability.assertAvailable();
		return this.metadataService.getAuthorizationServerMetadata(await this.profileService.findBySlug(slug));
	}

	@Get('jwt-vc-issuer/oid4vci/:slug')
	@Header('Cache-Control', 'public, max-age=60')
	async jwtVcIssuer(@Param('slug') slug: string) {
		this.availability.assertAvailable();
		return this.metadataService.getJwtVcIssuerMetadata(await this.profileService.findBySlug(slug));
	}
}
