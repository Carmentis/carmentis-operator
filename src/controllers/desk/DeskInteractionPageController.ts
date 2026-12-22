import { BadRequestException, Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../../decorators/PublicDecorator';
import { DESK_INTERACTION_PATH_PREFIX, DeskInteractionAnswer, DeskInteractionService } from '../../services/desk/DeskInteractionService';

/**
 * Pages where the users answer the Carmentis Desk interactions. The page relays the JSON-RPC
 * request of the interaction to Desk (through the relay, in the browser) and posts the answer
 * back; it is the knowledge of the (random) interaction id that gives access to it.
 */
@Public()
@ApiExcludeController()
@Controller(DESK_INTERACTION_PATH_PREFIX)
export class DeskInteractionPageController {
	constructor(private readonly interactions: DeskInteractionService) {}

	@Get(':interactionId')
	@Header('Cache-Control', 'no-store')
	@Header('Referrer-Policy', 'no-referrer')
	async page(@Param('interactionId', ParseUUIDPipe) interactionId: string, @Res() res: Response) {
		const page = await this.interactions.getPage(interactionId);
		return res.render('desk-interaction', {
			...page,
			awaiting: page.status === 'awaiting',
			rpcRequestJson: page.rpcRequest ? JSON.stringify(page.rpcRequest) : undefined,
		});
	}

	@Post(':interactionId/answer')
	@Header('Cache-Control', 'no-store')
	async answer(@Param('interactionId', ParseUUIDPipe) interactionId: string, @Body() body: Record<string, unknown>) {
		let answer: DeskInteractionAnswer;
		if (body?.declined === true) {
			answer = { declined: true };
		} else if (body && 'result' in body) {
			answer = { result: body.result };
		} else {
			throw new BadRequestException('Post either { result } (answer of Carmentis Desk) or { declined: true }');
		}
		return this.interactions.answer(interactionId, answer);
	}
}
