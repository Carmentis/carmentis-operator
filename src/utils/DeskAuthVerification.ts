import { CryptoEncoderFactory } from '@cmts-dev/carmentis-sdk-core';
import { canonicalize } from 'json-canonicalize';
import { BinaryEncodingUtils } from './BinaryEncodingUtils';
import { BinaryEncoding } from '../dto/signature/BinaryEncoding';

/** Tolerated clock difference between Carmentis Desk and the operator. */
export const DESK_CLOCK_SKEW_SECONDS = 30;

/** Answer of Carmentis Desk to `/v1/auth/pk` with `sigMethod: canonical-json`. */
export interface DeskAuthResponse {
	publicKey: string;
	signature: string;
	payload: unknown;
}

export class DeskAuthVerificationError extends Error {
	constructor(readonly kind: 'binding' | 'signature', message: string) {
		super(message);
	}
}

/**
 * Verifies a Carmentis Desk `/v1/auth/pk` answer (`sigMethod: canonical-json`).
 *
 * Desk signs the RFC 8785 canonical form of `{ sub: challenge, iss: publicKey, aud: origin, iat,
 * exp }` and returns it along with the signature. The signature alone only proves that the key
 * signed *some* payload: the payload must also be bound to the expected challenge, key and origin
 * and still be fresh, otherwise any payload once signed by the key (here or on another site)
 * could be replayed.
 *
 * @throws DeskAuthVerificationError If the answer is not bound to the expectations, or its
 * signature does not verify.
 */
export async function verifyDeskAuthResponse(
	response: DeskAuthResponse,
	expected: { challenge: string; origin: string },
	now: number = Date.now(),
): Promise<void> {
	const payload = response.payload;
	if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
		throw new DeskAuthVerificationError('binding', 'The Carmentis Desk response carries no signed payload');
	}
	const claims = payload as Record<string, unknown>;
	if (claims.sub !== expected.challenge) {
		throw new DeskAuthVerificationError('binding', 'The Carmentis Desk response does not answer this challenge');
	}
	if (claims.iss !== response.publicKey) {
		throw new DeskAuthVerificationError('binding', 'The Carmentis Desk response was issued for another public key');
	}
	if (claims.aud !== expected.origin) {
		throw new DeskAuthVerificationError('binding', 'The Carmentis Desk response was issued for another origin');
	}
	const nowInSeconds = Math.floor(now / 1000);
	if (typeof claims.exp !== 'number' || claims.exp + DESK_CLOCK_SKEW_SECONDS < nowInSeconds) {
		throw new DeskAuthVerificationError('binding', 'The Carmentis Desk response has expired');
	}

	let verified = false;
	try {
		const publicKey = await CryptoEncoderFactory.defaultStringSignatureEncoder().decodePublicKey(response.publicKey);
		const rawPayload = new TextEncoder().encode(canonicalize(payload));
		const rawSignature = BinaryEncodingUtils.decode(response.signature, BinaryEncoding.BASE64);
		verified = await publicKey.verify(rawPayload, rawSignature);
	} catch {
		verified = false;
	}
	if (!verified) {
		throw new DeskAuthVerificationError('signature', 'Invalid Carmentis Desk signature');
	}
}
