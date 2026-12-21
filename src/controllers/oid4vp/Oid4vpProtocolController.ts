import { Body, Controller, Get, HttpException, Param, Post, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../../decorators/PublicDecorator';
import { Oid4vciAvailabilityService } from '../../services/oid4vci/Oid4vciAvailabilityService';
import { OID4VP_PATH_PREFIX, Oid4vpPresentationService } from '../../services/oid4vp/Oid4vpPresentationService';

/** Wallet-facing OpenID4VP endpoints of the verifier profiles. */
@Public()
@ApiExcludeController()
@Controller(`${OID4VP_PATH_PREFIX}/:slug`)
export class Oid4vpProtocolController {
	constructor(
		private readonly availability: Oid4vciAvailabilityService,
		private readonly presentationService: Oid4vpPresentationService,
	) {}

	/** Target of the `request_uri`: the signed request object. */
	@Get('requests/:presentationId')
	async requestObject(@Param('slug') slug: string, @Param('presentationId') presentationId: string, @Res() res: Response) {
		try {
			this.availability.assertAvailable();
			const jwt = await this.presentationService.getRequestObject(slug, presentationId);
			res.status(200).setHeader('Content-Type', 'application/oauth-authz-req+jwt').setHeader('Cache-Control', 'no-store').send(jwt);
		} catch (error) {
			const status = error instanceof HttpException ? error.getStatus() : 500;
			res.status(status).setHeader('Cache-Control', 'no-store').json({
				error: 'invalid_request',
				error_description: error instanceof Error ? error.message : 'Cannot serve the request',
			});
		}
	}

	/** `response_uri`: the wallet posts its (encrypted) response here. */
	@Post('responses/:presentationId')
	async response(
		@Param('slug') slug: string,
		@Param('presentationId') presentationId: string,
		@Body() body: Record<string, unknown>,
		@Res() res: Response,
	) {
		this.availability.assertAvailable();
		const result = await this.presentationService.handleWalletResponse(slug, presentationId, body ?? {});
		res.status(result.status).setHeader('Cache-Control', 'no-store').json(result.body);
	}
}
