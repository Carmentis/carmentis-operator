import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { API_V1 } from '../api/ApiVersion';
import {
	CreateDeskInteractionDto,
	DeskInteractionCreatedDto,
	DeskInteractionDto,
	DeskInteractionListDto,
	ListDeskInteractionsQueryDto,
} from '../dto/desk/DeskDtos';
import { DeskClientService } from '../services/desk/DeskClientService';
import { DeskInteractionService } from '../services/desk/DeskInteractionService';

/**
 * Carmentis Desk interactions (authentication, JSON signature…), for third-party servers.
 * `:client` is the id or the identifier (slug) of a Desk client.
 */
@ApiSecurity('api-key')
@ApiTags('Carmentis Desk')
@Controller({ path: 'desk-clients', version: API_V1 })
export class DeskApiController {
	constructor(
		private readonly clients: DeskClientService,
		private readonly interactions: DeskInteractionService,
	) {}

	@ApiOperation({
		summary: 'Creates an interaction with the Carmentis Desk of a user',
		description: 'Send the user to the returned interaction URL (link, or QR code), then poll the interaction until it is no longer "awaiting", or wait for the user to come back to the redirect URI.',
	})
	@ApiResponse({ status: 201, type: DeskInteractionCreatedDto })
	@Post(':client/interactions')
	async create(@Param('client') clientRef: string, @Body() body: CreateDeskInteractionDto): Promise<DeskInteractionCreatedDto> {
		const client = await this.clients.findByReference(clientRef);
		return this.interactions.create(client, body);
	}

	@ApiOperation({
		summary: 'Returns an interaction: status and verified result',
		description: 'Status: awaiting (not answered yet), completed (result available), rejected (see rejectionReason) or expired.',
	})
	@ApiResponse({ status: 200, type: DeskInteractionDto })
	@Get(':client/interactions/:interactionId')
	async get(@Param('client') clientRef: string, @Param('interactionId') interactionId: string): Promise<DeskInteractionDto> {
		const client = await this.clients.findByReference(clientRef);
		return this.interactions.get(client.id, interactionId);
	}

	@ApiOperation({ summary: 'Lists the interactions of a client (without results)' })
	@ApiResponse({ status: 200, type: DeskInteractionListDto })
	@Get(':client/interactions')
	async list(@Param('client') clientRef: string, @Query() query: ListDeskInteractionsQueryDto): Promise<DeskInteractionListDto> {
		const client = await this.clients.findByReference(clientRef);
		return this.interactions.list(client.id, query, query.limit ?? 100);
	}

	@ApiOperation({ summary: 'Deletes an interaction and its result' })
	@ApiResponse({ status: 204 })
	@HttpCode(204)
	@Delete(':client/interactions/:interactionId')
	async delete(@Param('client') clientRef: string, @Param('interactionId') interactionId: string): Promise<void> {
		const client = await this.clients.findByReference(clientRef);
		await this.interactions.delete(client.id, interactionId);
	}
}
