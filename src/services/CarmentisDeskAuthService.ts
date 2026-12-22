import { Injectable, UnauthorizedException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { DeskAuthChallengeService } from './DeskAuthChallengeService';
import { DeskAuthVerifyDto } from '../dto/DeskAuthVerifyDto';
import { DeskAuthVerificationError, verifyDeskAuthResponse } from '../utils/DeskAuthVerification';

/** Origin sent to Carmentis Desk by `carmentis-desk-auth.js`, signed back as the `aud` claim. */
export const DESK_AUTH_ORIGIN = 'Carmentis Operator';

/**
 * Drives the server side of the Carmentis Desk `/v1/auth/pk` exchange of the admin UI: issue a
 * random challenge, then cryptographically verify that the response really was produced by the
 * wallet holding the claimed public key, for this exact, single-use challenge.
 */
@Injectable()
export class CarmentisDeskAuthService {
	constructor(
		private readonly challenges: DeskAuthChallengeService
	) {}

	async startChallenge(): Promise<{ challenge: string }> {
		const challenge = randomBytes(32).toString('base64');
		await this.challenges.create(challenge);
		return { challenge };
	}

	/**
	 * Consumes the challenge (throwing if it is unknown, expired, or already used) and verifies
	 * the Carmentis Desk answer for it (see {@link verifyDeskAuthResponse}). Returns the public
	 * key once verified, so it can be used as the durable account identifier.
	 */
	async verifySignedChallenge(dto: DeskAuthVerifyDto): Promise<string> {
		await this.challenges.consume(dto.challenge);
		try {
			await verifyDeskAuthResponse(dto, { challenge: dto.challenge, origin: DESK_AUTH_ORIGIN });
		} catch (error) {
			if (error instanceof DeskAuthVerificationError) throw new UnauthorizedException(error.message);
			throw error;
		}
		return dto.publicKey;
	}
}
