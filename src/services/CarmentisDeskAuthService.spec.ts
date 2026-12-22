import { UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { canonicalize } from 'json-canonicalize';
import { CryptoEncoderFactory, JwkPrivateSignatureKey } from '@cmts-dev/carmentis-sdk-core';
import { CarmentisDeskAuthService, DESK_AUTH_ORIGIN } from './CarmentisDeskAuthService';
import { DeskAuthVerifyDto } from '../dto/DeskAuthVerifyDto';

/** Answers a challenge the way Carmentis Desk does for `/v1/auth/pk` with `sigMethod: canonical-json`. */
async function deskAnswer(challenge: string, overrides: Record<string, unknown> = {}) {
	const sk = await JwkPrivateSignatureKey.gen('Ed25519');
	const publicKey = await CryptoEncoderFactory.defaultStringSignatureEncoder().encodePublicKey(await sk.getPublicKey());
	const now = Math.floor(Date.now() / 1000);
	const payload = { sub: challenge, iss: publicKey, aud: DESK_AUTH_ORIGIN, iat: now, exp: now + 60, ...overrides };
	const signature = Buffer.from(await sk.sign(new TextEncoder().encode(canonicalize(payload)))).toString('base64');
	return { challenge, publicKey, signature, payload } as DeskAuthVerifyDto;
}

function buildService() {
	const challenges = { consume: vi.fn(async () => ({})) };
	return { service: new CarmentisDeskAuthService(challenges as any), challenges };
}

describe('CarmentisDeskAuthService.verifySignedChallenge', () => {
	it('accepts a fresh Desk answer to the issued challenge', async () => {
		const { service, challenges } = buildService();
		const dto = await deskAnswer('challenge-1');
		await expect(service.verifySignedChallenge(dto)).resolves.toBe(dto.publicKey);
		expect(challenges.consume).toHaveBeenCalledWith('challenge-1');
	});

	it('refuses a validly signed payload replayed with another challenge', async () => {
		const { service } = buildService();
		const old = await deskAnswer('old-challenge');
		const replay = { ...old, challenge: 'fresh-challenge' } as DeskAuthVerifyDto;
		await expect(service.verifySignedChallenge(replay)).rejects.toThrow(UnauthorizedException);
	});

	it('refuses a payload signed for another origin', async () => {
		const { service } = buildService();
		const dto = await deskAnswer('challenge-2', { aud: 'Some other site' });
		await expect(service.verifySignedChallenge(dto)).rejects.toThrow(/another origin/);
	});

	it('refuses a payload issued for another public key', async () => {
		const { service } = buildService();
		const dto = await deskAnswer('challenge-3');
		const other = await deskAnswer('challenge-3');
		await expect(service.verifySignedChallenge({ ...dto, publicKey: other.publicKey } as DeskAuthVerifyDto))
			.rejects.toThrow(/another public key/);
	});

	it('refuses an expired payload', async () => {
		const { service } = buildService();
		const dto = await deskAnswer('challenge-4', { exp: Math.floor(Date.now() / 1000) - 3600 });
		await expect(service.verifySignedChallenge(dto)).rejects.toThrow(/expired/);
	});

	it('refuses a payload whose signature does not match', async () => {
		const { service } = buildService();
		const dto = await deskAnswer('challenge-5');
		const tampered = { ...dto, payload: { ...(dto.payload as object), iat: 0 } } as DeskAuthVerifyDto;
		await expect(service.verifySignedChallenge(tampered)).rejects.toThrow(/Invalid Carmentis Desk signature/);
	});
});
