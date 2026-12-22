import { BadRequestException, Injectable } from '@nestjs/common';
import * as v from 'valibot';
import { canonicalize } from 'json-canonicalize';
import {
	BinaryEncoding,
	CryptoEncoderFactory,
	JsonCanonicalUtf8SignatureSchema,
	PublicSignatureKey,
	SignatureType,
} from '@cmts-dev/carmentis-sdk-core';
import type { DeskClientEntity } from '../../../entities/DeskClientEntity';
import { DeskInteractionType, DeskRejectionReason } from '../../../types/desk';
import { DESK_CLOCK_SKEW_SECONDS } from '../../../utils/DeskAuthVerification';
import { JsonSignatureService } from '../../JsonSignatureService';
import {
	DeskAnswerRejected,
	DeskInteractionContext,
	DeskInteractionHandler,
	DeskRpcRequest,
	DeskVerifiedAnswer,
} from '../DeskInteractionHandler';

const optionalString = v.optional(v.pipe(v.string(), v.minLength(1)));
const timestamp = v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)));

const RequestSchema = v.pipe(
	v.strictObject({
		/** The JSON value to sign. */
		payload: v.pipe(v.unknown(), v.check(payload => payload !== undefined, 'payload is required')),
		/** What the signature is for, shown to the user and signed. */
		purpose: v.pipe(v.string(), v.minLength(1)),
		/** Who or what the signature is intended for. Defaults to the slug of the client. */
		target: optionalString,
		/** Validity window of the signature, in ms since epoch. */
		notValidBefore: timestamp,
		notValidAfter: timestamp,
		allowOnChain: v.optional(v.boolean()),
		organizationId: optionalString,
		applicationId: optionalString,
		applicationLedgerId: optionalString,
		applicationLedgerLatestMicroblockHash: optionalString,
		/** Public key (Carmentis encoding) expected to sign. */
		expectedPublicKey: optionalString,
		options: v.optional(v.strictObject({
			includePayload: v.optional(v.boolean()),
			includePublicKey: v.optional(v.boolean()),
			signatureEncoding: v.optional(v.enum(BinaryEncoding)),
		})),
	}),
	v.check(
		request => request.notValidBefore === undefined || request.notValidAfter === undefined || request.notValidBefore <= request.notValidAfter,
		'notValidBefore must not be after notValidAfter',
	),
	v.check(
		request => request.notValidAfter === undefined || request.notValidAfter > Date.now(),
		'notValidAfter is already over',
	),
	v.check(
		request => request.options?.includePublicKey !== false || request.expectedPublicKey !== undefined,
		'Without the public key in the signature (includePublicKey: false), give the expectedPublicKey',
	),
);
type RequestInput = v.InferOutput<typeof RequestSchema>;

/** Context fields the client chooses, signed as is by Desk (alongside `signedAt`). */
const CONTEXT_FIELDS = [
	'purpose', 'target', 'notValidBefore', 'notValidAfter', 'allowOnChain',
	'organizationId', 'applicationId', 'applicationLedgerId', 'applicationLedgerLatestMicroblockHash',
] as const;

/** Stored request: the payload, and the exact context (without `signedAt`) Desk must sign. */
export interface DeskJsonSignatureRequest {
	payload: unknown;
	context: Record<string, unknown>;
	expectedPublicKey?: string;
	options?: RequestInput['options'];
}

export interface DeskJsonSignatureResult {
	/** Public key of the signer (Carmentis encoding). */
	publicKey: string;
	signedAt: string;
	/** The `JsonSignature` object produced by Desk, as is: publishable and verifiable by the proof checker. */
	signature: Record<string, unknown>;
}

/**
 * Signature of a JSON value by the user (`/v1/sign/json`), in the `JsonSignature` format of the
 * SDK (`json-canonical+utf8`). The operator fixes the context: `target` (the client unless the
 * client gives one) and `requestedAt` are added to the fields given by the client, and the answer
 * is only accepted if Desk signed exactly this payload and this context.
 */
@Injectable()
export class DeskJsonSignatureHandler implements DeskInteractionHandler<DeskJsonSignatureRequest, DeskJsonSignatureResult> {
	readonly type = DeskInteractionType.JSON_SIGNATURE;
	readonly title = 'Sign with Carmentis Desk';

	constructor(private readonly jsonSignatureService: JsonSignatureService) {}

	parseRequest(input: unknown, client: DeskClientEntity): DeskJsonSignatureRequest {
		const parsed = v.safeParse(RequestSchema, input ?? {});
		if (!parsed.success) {
			throw new BadRequestException(`Invalid JSON signature request: ${v.summarize(parsed.issues)}`);
		}
		const request = parsed.output;
		const context: Record<string, unknown> = { target: client.slug, requestedAt: Date.now() };
		for (const field of CONTEXT_FIELDS) {
			if (request[field] !== undefined) context[field] = request[field];
		}
		return {
			payload: request.payload,
			context,
			...(request.expectedPublicKey && { expectedPublicKey: request.expectedPublicKey }),
			...(request.options && { options: request.options }),
		};
	}

	buildRpcRequest({ request }: DeskInteractionContext<DeskJsonSignatureRequest>): DeskRpcRequest {
		return {
			method: '/v1/sign/json',
			params: {
				payload: request.payload,
				context: request.context,
				signatureType: SignatureType.JSON_CANONICAL_UTF8,
				...(request.expectedPublicKey && { publicKey: request.expectedPublicKey }),
				...(request.options && { options: request.options }),
			},
		};
	}

	async verifyAnswer(
		{ interaction, request }: DeskInteractionContext<DeskJsonSignatureRequest>,
		rpcResult: unknown,
	): Promise<DeskVerifiedAnswer<DeskJsonSignatureResult>> {
		const signatureObject = (rpcResult as { signature?: unknown } | null)?.signature;
		const parsed = v.safeParse(JsonCanonicalUtf8SignatureSchema, signatureObject);
		if (!parsed.success) {
			throw new DeskAnswerRejected(DeskRejectionReason.INVALID_RESPONSE, 'The answer of Carmentis Desk is not a json-canonical+utf8 signature');
		}
		const signature = parsed.output;

		// signed now, for this request
		const { signedAt, ...signedContext } = signature.context;
		const createdAt = new Date(interaction.createdAt).getTime();
		const skew = DESK_CLOCK_SKEW_SECONDS * 1000;
		if (signedAt < createdAt - skew || signedAt > Date.now() + skew) {
			throw new DeskAnswerRejected(DeskRejectionReason.INVALID_RESPONSE, 'The signature was not made during this interaction');
		}

		// exactly what was requested
		if (canonicalize(signedContext) !== canonicalize(request.context)) {
			throw new DeskAnswerRejected(DeskRejectionReason.CONTENT_MISMATCH, 'Carmentis Desk signed another context than the requested one');
		}
		if (signature.payload !== undefined && canonicalize(signature.payload) !== canonicalize(request.payload)) {
			throw new DeskAnswerRejected(DeskRejectionReason.CONTENT_MISMATCH, 'Carmentis Desk signed another payload than the requested one');
		}

		// by the expected key
		const publicKey = signature.publicKey ?? request.expectedPublicKey;
		if (!publicKey) {
			throw new DeskAnswerRejected(DeskRejectionReason.INVALID_RESPONSE, 'The signature does not tell its public key');
		}
		if (request.expectedPublicKey && publicKey !== request.expectedPublicKey) {
			throw new DeskAnswerRejected(DeskRejectionReason.UNEXPECTED_SIGNER, 'The data was signed with another key than the expected one');
		}
		let pk: PublicSignatureKey;
		try {
			pk = await CryptoEncoderFactory.defaultStringSignatureEncoder().decodePublicKey(publicKey);
		} catch {
			throw new DeskAnswerRejected(DeskRejectionReason.INVALID_RESPONSE, 'The public key of the signature cannot be read');
		}

		// checked at the first instant the signature is valid
		const notValidBefore = typeof signedContext.notValidBefore === 'number' ? signedContext.notValidBefore : 0;
		const verification = await this.jsonSignatureService.verify(
			pk,
			signature,
			signature.payload === undefined ? request.payload : undefined,
			{ verifiedAt: Math.max(signedAt, notValidBefore) },
		);
		if (verification.verified === false) {
			throw new DeskAnswerRejected(DeskRejectionReason.INVALID_SIGNATURE, `The signature does not verify: ${verification.errors.join('; ')}`);
		}

		return {
			subject: publicKey,
			result: { publicKey, signedAt: new Date(signedAt).toISOString(), signature: signatureObject as Record<string, unknown> },
		};
	}
}
