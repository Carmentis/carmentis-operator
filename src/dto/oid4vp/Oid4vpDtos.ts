import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { IssuerTrustRule, PresentationStatus } from '../../types/oid4vp';

export class CreatePresentationRequestDto {
	@ApiPropertyOptional({ description: 'Identifier of a presentation template of the verifier. Give either a templateId or a dcqlQuery.', example: 'proof_of_identity' })
	@IsOptional()
	@IsString()
	templateId?: string;

	@ApiPropertyOptional({
		description: 'DCQL query (OpenID4VP), when no template is used. Only dc+sd-jwt credentials are supported.',
		example: { credentials: [{ id: 'identity', format: 'dc+sd-jwt', meta: { vct_values: ['urn:example:identity:1'] }, claims: [{ path: ['given_name'] }, { path: ['family_name'] }] }] },
	})
	@IsOptional()
	@IsObject()
	dcqlQuery?: Record<string, unknown>;

	@ApiPropertyOptional({
		description: 'Public key of the user, when already known (e.g. from a previous authentication): a JWK object or a did:jwk. The presentation is rejected unless the credentials are bound to this key.',
		example: 'did:jwk:eyJrdHkiOiJFQyIsImNydiI6IlAtMjU2IiwieCI6Ii4uLiIsInkiOiIuLi4ifQ',
	})
	@IsOptional()
	expectedHolderKey?: string | Record<string, unknown>;

	@ApiPropertyOptional({ description: 'Where the wallet sends the user back after answering (same-device flow). Must be allowed by the verifier. presentation_id and response_code are appended.', example: 'https://app.example.com/login/callback' })
	@IsOptional()
	@IsString()
	@MaxLength(2048)
	redirectUri?: string;

	@ApiPropertyOptional({ description: 'Reference of the third party (e.g. a session id), used to find the presentation later', example: 'session-42' })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	externalReference?: string;

	@ApiPropertyOptional({ description: 'Lifetime of the request in seconds. Defaults to the setting of the verifier.', example: 300 })
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(30)
	@Max(24 * 3600)
	expiresInSeconds?: number;
}

export class PresentationRequestCreatedDto {
	@ApiProperty() presentationId: string;
	@ApiProperty({ enum: PresentationStatus }) status: PresentationStatus;
	@ApiProperty({ description: 'Link to open in the wallet (deep link / QR code)', example: 'openid4vp://?client_id=x509_hash%3A...&request_uri=...' })
	requestUri: string;
	@ApiProperty({ description: 'Where the wallet fetches the signed request object' }) requestObjectUri: string;
	@ApiProperty({ description: 'QR code of the request URI, as a PNG data URL' }) qrCodeDataUrl: string;
	@ApiProperty() expiresAt: Date;
}

export class HolderKeyDto {
	@ApiProperty({ description: 'Public key (JWK)' }) jwk: Record<string, unknown>;
	@ApiProperty({ description: 'The key as a did:jwk' }) didJwk: string;
	@ApiProperty({ description: 'JWK thumbprint (RFC 7638, base64url SHA-256)' }) thumbprint: string;
}

export class PresentedCredentialDto {
	@ApiProperty({ description: 'Identifier of the DCQL credential query the credential answers' }) queryId: string;
	@ApiProperty({ example: 'dc+sd-jwt' }) format: string;
	@ApiPropertyOptional({ description: 'Credential type (vct)' }) type?: string;
	@ApiProperty({ description: 'Issuer identifier (iss)' }) issuer: string;
	@ApiProperty({ enum: IssuerTrustRule, description: 'Rule of the verifier that made the issuer trusted' }) trustedBy: IssuerTrustRule;
	@ApiProperty({ description: 'Disclosed claims' }) claims: Record<string, unknown>;
	@ApiPropertyOptional() issuedAt?: string;
	@ApiPropertyOptional() validUntil?: string;
	@ApiProperty({ type: HolderKeyDto }) holder: HolderKeyDto;
}

export class PresentationErrorDto {
	@ApiProperty() reason: string;
	@ApiProperty() message: string;
}

export class PresentationDto {
	@ApiProperty() presentationId: string;
	@ApiProperty({ enum: PresentationStatus }) status: PresentationStatus;
	@ApiPropertyOptional({ description: 'Main reason of a rejection: wallet_declined, untrusted_issuer, revoked, suspended, holder_key_mismatch, query_not_satisfied...' })
	rejectionReason?: string;
	@ApiPropertyOptional({ type: [PresentationErrorDto], description: 'Every verification failure of a rejected presentation' }) errors?: PresentationErrorDto[];
	@ApiPropertyOptional() templateId?: string;
	@ApiPropertyOptional() externalReference?: string;
	@ApiProperty({ description: 'DCQL query sent to the wallet' }) dcqlQuery: Record<string, unknown>;
	@ApiProperty() createdAt: Date;
	@ApiProperty() expiresAt: Date;
	@ApiPropertyOptional({ description: 'When the wallet fetched the request' }) requestFetchedAt?: Date;
	@ApiPropertyOptional({ description: 'When the wallet answered' }) submittedAt?: Date;
	@ApiPropertyOptional({ description: 'When the answer was verified' }) validatedAt?: Date;
	@ApiPropertyOptional({ type: HolderKeyDto, description: 'Key the presented credentials are bound to (accepted presentations)' }) holder?: HolderKeyDto;
	@ApiPropertyOptional({ description: 'Whether the holder key is the expectedHolderKey, when one was given' }) holderKeyMatched?: boolean;
	@ApiPropertyOptional({ description: 'Disclosed claims by DCQL credential query id (first credential of each query)' })
	claims?: Record<string, Record<string, unknown>>;
	@ApiPropertyOptional({ type: [PresentedCredentialDto] }) credentials?: PresentedCredentialDto[];
	@ApiPropertyOptional({ description: 'Code appended to the redirect URI: compare it with the one received on your callback' }) responseCode?: string;
}

export class PresentationListDto {
	@ApiProperty() total: number;
	@ApiProperty({ type: [PresentationDto], description: 'Most recent first, without the claims' }) items: PresentationDto[];
}

export class ListPresentationsQueryDto {
	@ApiPropertyOptional() @IsOptional() @IsString() externalReference?: string;
	@ApiPropertyOptional({ enum: PresentationStatus }) @IsOptional() @IsEnum(PresentationStatus) status?: PresentationStatus;
	@ApiPropertyOptional({ default: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) limit?: number;
}

export class PresentationTemplateSummaryDto {
	@ApiProperty() templateId: string;
	@ApiProperty() name: string;
	@ApiPropertyOptional() description?: string;
	@ApiProperty() dcqlQuery: Record<string, unknown>;
}

export class Oid4vpProfileSummaryDto {
	@ApiProperty() id: string;
	@ApiProperty() slug: string;
	@ApiProperty() name: string;
	@ApiProperty() enabled: boolean;
	@ApiProperty({ description: 'client_id of the verifier (x509_hash)' }) clientId: string;
	@ApiProperty({ type: [PresentationTemplateSummaryDto] }) templates: PresentationTemplateSummaryDto[];
}
