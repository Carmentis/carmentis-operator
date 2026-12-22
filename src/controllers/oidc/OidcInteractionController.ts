import { Controller, Get, Param, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '../../decorators/PublicDecorator';
import { OIDC_INTERACTION_PATH_PREFIX } from '../../services/oidc/OidcProviderService';
import { OidcInteractionService } from '../../services/oidc/OidcInteractionService';

/** Pages where the users sign in with Carmentis Desk during an OpenID Connect authorization. */
@Public()
@ApiExcludeController()
@Controller(OIDC_INTERACTION_PATH_PREFIX)
export class OidcInteractionController {
	constructor(private readonly interactions: OidcInteractionService) {}

	@Get(':uid')
	async start(@Param('uid') uid: string, @Req() req: Request, @Res() res: Response) {
		res.setHeader('Cache-Control', 'no-store');
		await this.interactions.start(uid, req, res);
	}

	@Get(':uid/login')
	async login(
		@Param('uid') uid: string,
		@Query('interaction_id') deskInteractionId: string,
		@Query('response_code') responseCode: string,
		@Req() req: Request,
		@Res() res: Response,
	) {
		res.setHeader('Cache-Control', 'no-store');
		await this.interactions.finishLogin(uid, String(deskInteractionId ?? ''), String(responseCode ?? ''), req, res);
	}
}
