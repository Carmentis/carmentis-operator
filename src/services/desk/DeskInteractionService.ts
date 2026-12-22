import {
	BadRequestException,
	ForbiddenException,
	Inject,
	Injectable,
	Logger,
	NotFoundException,
	ServiceUnavailableException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { randomBytes } from 'crypto';
import { LessThan } from 'typeorm';
import * as QRCode from 'qrcode';
import { OperatorConfigService } from '../../config/services/operator-config.service';
import { DeskClientEntity } from '../../entities/DeskClientEntity';
import { DeskInteractionEntity } from '../../entities/DeskInteractionEntity';
import { DeskInteractionStatus, DeskRejectionReason } from '../../types/desk';
import { DeskClientService, MAX_INTERACTION_TTL_SECONDS, MIN_INTERACTION_TTL_SECONDS } from './DeskClientService';
import {
	DESK_INTERACTION_HANDLERS,
	DeskAnswerRejected,
	DeskInteractionContext,
	DeskInteractionHandler,
	DeskRpcRequest,
} from './DeskInteractionHandler';

/** Path of the pages where the users answer the interactions. */
export const DESK_INTERACTION_PATH_PREFIX = 'desk/interactions';

export interface CreateDeskInteraction {
	type: string;
	/** Request of the interaction, validated by its handler. */
	request?: unknown;
	/** Where the user is sent back once the interaction is closed. Must be allowed by the client. */
	redirectUri?: string;
	externalReference?: string;
	expiresInSeconds?: number;
}

/** Options of the operator itself, never taken from a request of a client. */
export interface DeskInteractionInternalOptions {
	/**
	 * Where to send the user back, without checking the redirect URIs allowed by the client:
	 * only for the pages of the operator (OpenID Connect sign-in, tries from the admin UI).
	 */
	trustedRedirectUri?: string;
}

export interface CreatedDeskInteraction {
	interactionId: string;
	type: string;
	status: DeskInteractionStatus;
	/** Page to send the user to (link or QR code). */
	interactionUrl: string;
	qrCodeDataUrl: string;
	expiresAt: Date;
}

/** What the client gets back about an interaction. */
export interface DeskInteractionView {
	interactionId: string;
	type: string;
	status: DeskInteractionStatus;
	rejectionReason?: string;
	rejectionDetails?: string;
	externalReference?: string;
	/** Public key of the user who answered. */
	subject?: string;
	/** Verified result (completed interactions), whose shape depends on the type. */
	result?: Record<string, unknown>;
	/** Code appended to the redirect URI, to check the user coming back. */
	responseCode?: string;
	createdAt: Date;
	expiresAt: Date;
	openedAt?: Date;
	answeredAt?: Date;
}

/** What the page of an interaction needs. */
export interface DeskInteractionPage {
	interactionId: string;
	title: string;
	clientName: string;
	status: DeskInteractionStatus;
	expiresAt: Date;
	relayUrl: string;
	/** Request to relay to Carmentis Desk, while the interaction is awaiting. */
	rpcRequest?: DeskRpcRequest;
	/** Where to send the user once the interaction is closed. */
	redirectUrl?: string;
}

/** Answer posted by the page: the `result` of the JSON-RPC answer of Desk, or a refusal. */
export type DeskInteractionAnswer = { result: unknown } | { declined: true };

/**
 * Lifecycle of the Carmentis Desk interactions: created by a client through the API, answered by
 * the user on a page of the operator (which relays the JSON-RPC request to Desk), verified by the
 * handler of their type, and read back by the client.
 */
@Injectable()
export class DeskInteractionService {
	private readonly logger = new Logger(DeskInteractionService.name);
	private readonly handlers: Map<string, DeskInteractionHandler>;

	constructor(
		@Inject(DESK_INTERACTION_HANDLERS) handlers: DeskInteractionHandler[],
		private readonly clients: DeskClientService,
		private readonly config: OperatorConfigService,
	) {
		this.handlers = new Map(handlers.map(handler => [handler.type, handler]));
	}

	async create(client: DeskClientEntity, input: CreateDeskInteraction, internal: DeskInteractionInternalOptions = {}): Promise<CreatedDeskInteraction> {
		this.getPublicUrl();
		if (!client.enabled) throw new ForbiddenException('This Desk client is disabled');
		const handler = this.handlers.get(input.type);
		if (!handler) throw new BadRequestException(`Unknown interaction type "${input.type}"`);
		if (!client.allowedInteractionTypes.includes(handler.type)) {
			throw new ForbiddenException(`The Desk client is not allowed to create "${handler.type}" interactions`);
		}
		const request = handler.parseRequest(input.request, client) as Record<string, unknown>;

		const redirectUri = internal.trustedRedirectUri ?? (input.redirectUri?.trim() || null);
		if (redirectUri && !internal.trustedRedirectUri && !this.clients.isAllowedRedirect(client, redirectUri)) {
			throw new BadRequestException('The redirectUri is not allowed by the Desk client: add it to its allowed redirect URLs');
		}
		const ttl = input.expiresInSeconds ?? client.interactionTtlSeconds;
		if (!Number.isInteger(ttl) || ttl < MIN_INTERACTION_TTL_SECONDS || ttl > MAX_INTERACTION_TTL_SECONDS) {
			throw new BadRequestException(`expiresInSeconds must be between ${MIN_INTERACTION_TTL_SECONDS} and ${MAX_INTERACTION_TTL_SECONDS}`);
		}

		const interaction = await Object.assign(new DeskInteractionEntity(), {
			clientId: client.id,
			type: handler.type,
			request,
			challenge: randomToken(),
			externalReference: input.externalReference?.trim() || null,
			redirectUri,
			responseCode: redirectUri ? randomToken() : null,
			status: DeskInteractionStatus.AWAITING,
			expiresAt: new Date(Date.now() + ttl * 1000),
		}).save();

		const interactionUrl = this.interactionUrl(interaction.id);
		this.logger.log(`Desk interaction ${interaction.id} (${handler.type}) created for ${client.slug}`);
		return {
			interactionId: interaction.id,
			type: interaction.type,
			status: interaction.status,
			interactionUrl,
			qrCodeDataUrl: await QRCode.toDataURL(interactionUrl, { errorCorrectionLevel: 'M', margin: 2, width: 320 }),
			expiresAt: interaction.expiresAt,
		};
	}

	/** Page where the user answers an interaction. */
	interactionUrl(interactionId: string): string {
		return `${this.getPublicUrl()}/${DESK_INTERACTION_PATH_PREFIX}/${interactionId}`;
	}

	async get(clientId: string, interactionId: string): Promise<DeskInteractionView> {
		const interaction = await DeskInteractionEntity.findOneBy({ id: interactionId, clientId });
		if (!interaction) throw new NotFoundException('Interaction not found');
		await this.expireIfOverdue(interaction);
		return this.toView(interaction);
	}

	async list(
		clientId: string,
		filters: { externalReference?: string; status?: DeskInteractionStatus; type?: string } = {},
		limit = 100,
	): Promise<{ items: DeskInteractionView[]; total: number }> {
		await this.expireOverdue();
		const [items, total] = await DeskInteractionEntity.findAndCount({
			where: {
				clientId,
				...(filters.externalReference && { externalReference: filters.externalReference }),
				...(filters.status && { status: filters.status }),
				...(filters.type && { type: filters.type }),
			},
			order: { createdAt: 'DESC' },
			take: limit,
		});
		return { items: items.map(item => this.toView(item, false)), total };
	}

	async delete(clientId: string, interactionId: string): Promise<void> {
		const result = await DeskInteractionEntity.delete({ id: interactionId, clientId });
		if (!result.affected) throw new NotFoundException('Interaction not found');
	}

	/** Model of the page of an interaction; records when it is first opened. */
	async getPage(interactionId: string): Promise<DeskInteractionPage> {
		const { interaction, client, handler } = await this.load(interactionId);
		await this.expireIfOverdue(interaction);
		const awaiting = interaction.status === DeskInteractionStatus.AWAITING;
		if (awaiting && !interaction.openedAt) {
			interaction.openedAt = new Date();
			await DeskInteractionEntity.update({ id: interaction.id }, { openedAt: interaction.openedAt });
		}
		return {
			interactionId: interaction.id,
			title: handler.title,
			clientName: client.displayName,
			status: interaction.status,
			expiresAt: interaction.expiresAt,
			relayUrl: this.config.getDeskAuthConfig().relayUrl,
			rpcRequest: awaiting ? handler.buildRpcRequest(this.context(interaction, client)) : undefined,
			redirectUrl: awaiting ? undefined : this.redirectUrl(interaction),
		};
	}

	/**
	 * Closes an interaction with the answer of the user: verified by the handler, it completes
	 * the interaction; a refusal or an invalid answer rejects it. An interaction is answered once.
	 */
	async answer(interactionId: string, answer: DeskInteractionAnswer): Promise<{ status: DeskInteractionStatus; rejectionReason?: string; redirectUrl?: string }> {
		const { interaction, client, handler } = await this.load(interactionId);
		await this.expireIfOverdue(interaction);
		if (interaction.status !== DeskInteractionStatus.AWAITING) {
			throw new BadRequestException(`This interaction is ${interaction.status}`);
		}

		let values: Partial<DeskInteractionEntity>;
		if ('declined' in answer && answer.declined) {
			values = { status: DeskInteractionStatus.REJECTED, rejectionReason: DeskRejectionReason.USER_DECLINED, rejectionDetails: 'The user declined the request' };
		} else {
			try {
				const verified = await handler.verifyAnswer(this.context(interaction, client), (answer as { result: unknown }).result);
				values = { status: DeskInteractionStatus.COMPLETED, subject: verified.subject, result: verified.result as Record<string, unknown> };
			} catch (error) {
				if (!(error instanceof DeskAnswerRejected)) throw error;
				values = { status: DeskInteractionStatus.REJECTED, rejectionReason: error.reason, rejectionDetails: error.message };
			}
		}

		const result = await DeskInteractionEntity.update(
			{ id: interaction.id, status: DeskInteractionStatus.AWAITING },
			{ ...values, answeredAt: new Date() } as any,
		);
		if (!result.affected) throw new BadRequestException('This interaction has already been answered');
		Object.assign(interaction, values);
		this.logger.log(`Desk interaction ${interaction.id} ${values.status}${values.rejectionReason ? `: ${values.rejectionReason}` : ''}`);
		return {
			status: values.status!,
			rejectionReason: values.rejectionReason ?? undefined,
			redirectUrl: this.redirectUrl(interaction),
		};
	}

	/** Marks the interactions nobody answered in time as expired. */
	@Cron(CronExpression.EVERY_10_MINUTES)
	async expireOverdue(): Promise<number> {
		const result = await DeskInteractionEntity.update(
			{ status: DeskInteractionStatus.AWAITING, expiresAt: LessThan(new Date()) },
			{ status: DeskInteractionStatus.EXPIRED },
		);
		return result.affected ?? 0;
	}

	toView(interaction: DeskInteractionEntity, withResult = true): DeskInteractionView {
		return {
			interactionId: interaction.id,
			type: interaction.type,
			status: interaction.status,
			rejectionReason: interaction.rejectionReason ?? undefined,
			rejectionDetails: interaction.rejectionDetails ?? undefined,
			externalReference: interaction.externalReference ?? undefined,
			subject: interaction.subject ?? undefined,
			result: withResult ? interaction.result ?? undefined : undefined,
			responseCode: interaction.responseCode ?? undefined,
			createdAt: interaction.createdAt,
			expiresAt: interaction.expiresAt,
			openedAt: interaction.openedAt ?? undefined,
			answeredAt: interaction.answeredAt ?? undefined,
		};
	}

	// --- internals ---

	private getPublicUrl(): string {
		const publicUrl = this.config.getPublicUrl();
		if (!publicUrl) {
			throw new ServiceUnavailableException('Carmentis Desk interactions are disabled: no public URL is configured (operator.public_url), the users could not reach their pages.');
		}
		return publicUrl.replace(/\/+$/, '');
	}

	private async load(interactionId: string) {
		const interaction = await DeskInteractionEntity.findOne({ where: { id: interactionId }, relations: { client: true } });
		if (!interaction) throw new NotFoundException('Unknown interaction');
		const handler = this.handlers.get(interaction.type);
		if (!handler) throw new ServiceUnavailableException(`The interaction type "${interaction.type}" is no longer supported`);
		return { interaction, client: interaction.client, handler };
	}

	private context(interaction: DeskInteractionEntity, client: DeskClientEntity): DeskInteractionContext<any> {
		return { interaction, client, request: interaction.request };
	}

	private async expireIfOverdue(interaction: DeskInteractionEntity): Promise<void> {
		if (interaction.status === DeskInteractionStatus.AWAITING && new Date(interaction.expiresAt).getTime() < Date.now()) {
			interaction.status = DeskInteractionStatus.EXPIRED;
			await DeskInteractionEntity.update({ id: interaction.id, status: DeskInteractionStatus.AWAITING }, { status: DeskInteractionStatus.EXPIRED });
		}
	}

	private redirectUrl(interaction: DeskInteractionEntity): string | undefined {
		if (!interaction.redirectUri) return undefined;
		const url = new URL(interaction.redirectUri);
		url.searchParams.set('interaction_id', interaction.id);
		if (interaction.responseCode) url.searchParams.set('response_code', interaction.responseCode);
		return url.toString();
	}
}

function randomToken(): string {
	return randomBytes(32).toString('base64url');
}
