import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsIn, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { DeskInteractionStatus, DeskInteractionType, DeskRejectionReason } from '../../types/desk';

export class CreateDeskInteractionDto {
	@ApiProperty({ description: 'Type of interaction', enum: DeskInteractionType, example: DeskInteractionType.AUTHENTICATION })
	@IsString()
	type: string;

	@ApiPropertyOptional({
		description: [
			'Request of the interaction, depending on its type.',
			'- `authentication`: `{ expectedPublicKey? }`.',
			'- `json-signature`: `{ payload, purpose, target?, notValidBefore?, notValidAfter?, allowOnChain?, organizationId?, applicationId?, applicationLedgerId?, applicationLedgerLatestMicroblockHash?, expectedPublicKey?, options?: { includePayload?, includePublicKey?, signatureEncoding? } }`.',
			'  Dates are in milliseconds since epoch; `target` defaults to the identifier of the client.',
		].join('\n'),
		example: { payload: { documentId: 'contract-42', approved: true }, purpose: 'Approval of the contract 42' },
	})
	@IsOptional()
	@IsObject()
	request?: Record<string, unknown>;

	@ApiPropertyOptional({ description: 'Where the user is sent back once the interaction is closed. Must be allowed by the client. interaction_id and response_code are appended.', example: 'https://app.example.com/desk/callback' })
	@IsOptional()
	@IsString()
	@MaxLength(2048)
	redirectUri?: string;

	@ApiPropertyOptional({ description: 'Reference of the client (e.g. a session id), used to find the interaction later', example: 'session-42' })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	externalReference?: string;

	@ApiPropertyOptional({ description: 'Lifetime of the interaction in seconds. Defaults to the setting of the client.', example: 300 })
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(30)
	@Max(24 * 3600)
	expiresInSeconds?: number;
}

export class DeskInteractionCreatedDto {
	@ApiProperty() interactionId: string;
	@ApiProperty({ enum: DeskInteractionType }) type: string;
	@ApiProperty({ enum: DeskInteractionStatus }) status: DeskInteractionStatus;
	@ApiProperty({ description: 'Page of the operator to send the user to (link, or QR code for another device)' }) interactionUrl: string;
	@ApiProperty({ description: 'QR code of the interaction URL, as a PNG data URL' }) qrCodeDataUrl: string;
	@ApiProperty() expiresAt: Date;
}

export class DeskInteractionDto {
	@ApiProperty() interactionId: string;
	@ApiProperty({ enum: DeskInteractionType }) type: string;
	@ApiProperty({ enum: DeskInteractionStatus }) status: DeskInteractionStatus;
	@ApiPropertyOptional({ enum: DeskRejectionReason }) rejectionReason?: string;
	@ApiPropertyOptional() rejectionDetails?: string;
	@ApiPropertyOptional() externalReference?: string;
	@ApiPropertyOptional({ description: 'Public key (Carmentis encoding) of the user who answered' }) subject?: string;
	@ApiPropertyOptional({
		description: [
			'Verified result of a completed interaction.',
			'- `authentication`: `{ publicKey, authenticatedAt, proof: { payload, signature } }`.',
			'- `json-signature`: `{ publicKey, signedAt, signature }`, where `signature` is the SDK `JsonSignature` object, publishable and verifiable as is.',
		].join('\n'),
	})
	result?: Record<string, unknown>;
	@ApiPropertyOptional({ description: 'Code appended to the redirect URI: compare it to check the user coming back' }) responseCode?: string;
	@ApiProperty() createdAt: Date;
	@ApiProperty() expiresAt: Date;
	@ApiPropertyOptional({ description: 'When the user opened the page' }) openedAt?: Date;
	@ApiPropertyOptional() answeredAt?: Date;
}

export class DeskInteractionListDto {
	@ApiProperty({ type: [DeskInteractionDto] }) items: DeskInteractionDto[];
	@ApiProperty() total: number;
}

export class ListDeskInteractionsQueryDto {
	@IsOptional() @IsString() externalReference?: string;
	@IsOptional() @IsEnum(DeskInteractionStatus) status?: DeskInteractionStatus;
	@IsOptional() @IsIn(Object.values(DeskInteractionType)) type?: string;
	@IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) limit?: number;
}
