import { BadRequestException, Injectable } from '@nestjs/common';
import * as v from 'valibot';
import type { DeskClientEntity } from '../../../entities/DeskClientEntity';
import { DeskInteractionType, DeskRejectionReason } from '../../../types/desk';
import { DeskAuthVerificationError, verifyDeskAuthResponse } from '../../../utils/DeskAuthVerification';
import {
	DeskAnswerRejected,
	DeskInteractionContext,
	DeskInteractionHandler,
	DeskRpcRequest,
	DeskVerifiedAnswer,
} from '../DeskInteractionHandler';

const RequestSchema = v.strictObject({
	/** Public key expected to answer (e.g. to re-authenticate a known user). */
	expectedPublicKey: v.optional(v.pipe(v.string(), v.minLength(1))),
});
export type DeskAuthenticationRequest = v.InferOutput<typeof RequestSchema>;

const AnswerSchema = v.object({
	publicKey: v.string(),
	signature: v.string(),
	payload: v.record(v.string(), v.unknown()),
});

export interface DeskAuthenticationResult {
	/** Public key of the user (Carmentis encoding). */
	publicKey: string;
	authenticatedAt: string;
	/** What Desk signed and its signature: lets the client verify the authentication itself. */
	proof: { payload: Record<string, unknown>; signature: string };
}

/**
 * Authentication by public key (`/v1/auth/pk`): the user proves, with Carmentis Desk, that they
 * hold the private key of a public key. The challenge of the interaction and the name of the
 * client are bound into what Desk signs.
 */
@Injectable()
export class DeskAuthenticationHandler implements DeskInteractionHandler<DeskAuthenticationRequest, DeskAuthenticationResult> {
	readonly type = DeskInteractionType.AUTHENTICATION;
	readonly title = 'Sign in with Carmentis Desk';

	parseRequest(input: unknown): DeskAuthenticationRequest {
		const parsed = v.safeParse(RequestSchema, input ?? {});
		if (!parsed.success) {
			throw new BadRequestException(`Invalid authentication request: ${v.summarize(parsed.issues)}`);
		}
		return parsed.output;
	}

	buildRpcRequest({ interaction, client, request }: DeskInteractionContext<DeskAuthenticationRequest>): DeskRpcRequest {
		return {
			method: '/v1/auth/pk',
			params: {
				origin: client.displayName,
				challenge: interaction.challenge,
				sigMethod: 'canonical-json',
				...(request.expectedPublicKey && { publicKey: request.expectedPublicKey }),
			},
		};
	}

	async verifyAnswer(
		{ interaction, client, request }: DeskInteractionContext<DeskAuthenticationRequest>,
		rpcResult: unknown,
	): Promise<DeskVerifiedAnswer<DeskAuthenticationResult>> {
		const parsed = v.safeParse(AnswerSchema, rpcResult);
		if (!parsed.success) {
			throw new DeskAnswerRejected(DeskRejectionReason.INVALID_RESPONSE, 'The answer of Carmentis Desk is not an authentication response');
		}
		const answer = parsed.output;
		try {
			await verifyDeskAuthResponse(answer, { challenge: interaction.challenge, origin: client.displayName });
		} catch (error) {
			if (!(error instanceof DeskAuthVerificationError)) throw error;
			const reason = error.kind === 'signature' ? DeskRejectionReason.INVALID_SIGNATURE : DeskRejectionReason.INVALID_RESPONSE;
			throw new DeskAnswerRejected(reason, error.message);
		}
		if (request.expectedPublicKey && request.expectedPublicKey !== answer.publicKey) {
			throw new DeskAnswerRejected(DeskRejectionReason.UNEXPECTED_SIGNER, 'The user authenticated with another key than the expected one');
		}
		return {
			subject: answer.publicKey,
			result: {
				publicKey: answer.publicKey,
				authenticatedAt: new Date().toISOString(),
				proof: { payload: answer.payload, signature: answer.signature },
			},
		};
	}
}
