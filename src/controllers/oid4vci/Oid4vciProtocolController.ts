import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '../../decorators/PublicDecorator';
import { Oid4vciProfileService } from '../../services/oid4vci/Oid4vciProfileService';
import { Oid4vciMetadataService } from '../../services/oid4vci/Oid4vciMetadataService';
import { Oid4vciAvailabilityService, OID4VCI_PATH_PREFIX } from '../../services/oid4vci/Oid4vciAvailabilityService';
import { Oid4vciIssuanceService } from '../../services/oid4vci/Oid4vciIssuanceService';
import { Oid4vciOfferService } from '../../services/oid4vci/Oid4vciOfferService';
import { Oid4vciStatusListService } from '../../services/oid4vci/Oid4vciStatusListService';
import { sendProtocolResponse, toProtocolRequest } from './Oid4vciProtocolUtils';

/** Wallet-facing OpenID4VCI endpoints of the issuer profiles. */
@Public()
@ApiExcludeController()
@Controller(`${OID4VCI_PATH_PREFIX}/:slug`)
export class Oid4vciProtocolController {
	constructor(
		private readonly availability: Oid4vciAvailabilityService,
		private readonly profileService: Oid4vciProfileService,
		private readonly metadataService: Oid4vciMetadataService,
		private readonly issuanceService: Oid4vciIssuanceService,
		private readonly offerService: Oid4vciOfferService,
		private readonly statusListService: Oid4vciStatusListService,
	) {}

	/** Target of the `credential_offer_uri`. */
	@Get('offers/:offerId')
	@Header('Cache-Control', 'no-store')
	async offer(@Param('slug') slug: string, @Param('offerId') offerId: string, @Query('code') code?: string) {
		this.availability.assertAvailable();
		const profile = await this.profileService.findBySlug(slug);
		return this.offerService.getCredentialOfferObject(profile, offerId, code);
	}

	@Post('token')
	async token(@Param('slug') slug: string, @Body() body: unknown, @Req() req: Request, @Res() res: Response) {
		this.availability.assertAvailable();
		const profile = await this.profileService.findBySlug(slug);
		const url = this.metadataService.getEndpoints(slug).token;
		sendProtocolResponse(res, await this.issuanceService.token(profile, body, toProtocolRequest(req, url)));
	}

	@Post('nonce')
	@HttpCode(200)
	async nonce(@Param('slug') slug: string, @Res() res: Response) {
		this.availability.assertAvailable();
		const profile = await this.profileService.findBySlug(slug);
		sendProtocolResponse(res, await this.issuanceService.nonce(profile));
	}

	@Post('credential')
	async credential(@Param('slug') slug: string, @Body() body: unknown, @Req() req: Request, @Res() res: Response) {
		this.availability.assertAvailable();
		const profile = await this.profileService.findBySlug(slug);
		const url = this.metadataService.getEndpoints(slug).credential;
		const response = await this.issuanceService.credential(profile, body, req.headers['content-type'], toProtocolRequest(req, url));
		sendProtocolResponse(res, response);
	}

	/** JWK Set of the authorization server (verification of the access tokens). */
	@Get('jwks')
	@Header('Cache-Control', 'public, max-age=60')
	async jwks(@Param('slug') slug: string) {
		this.availability.assertAvailable();
		return this.metadataService.getJwks(await this.profileService.findBySlug(slug));
	}

	/** Status list token (Token Status List, `statuslist+jwt`). */
	@Get('status/:listId')
	async status(@Param('slug') slug: string, @Param('listId') listId: string, @Res() res: Response) {
		this.availability.assertAvailable();
		const profile = await this.profileService.findBySlug(slug);
		const token = await this.statusListService.getToken(profile, listId);
		res.setHeader('Content-Type', 'application/statuslist+jwt');
		res.setHeader('Cache-Control', `public, max-age=${Math.min(60, this.statusListService.getTtlSeconds())}`);
		res.status(200).send(token);
	}
}
