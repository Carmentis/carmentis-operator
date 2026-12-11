import { describe, expect, it } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { WalletService } from './WalletService';

function createService() {
	return new WalletService({} as any, {} as any, {} as any, {} as any);
}

describe('WalletService.generateJwk', () => {
	it('generates an ML-DSA-65 key by default', async () => {
		const { algorithm, jwk } = await createService().generateJwk();
		expect(algorithm).toBe('ML-DSA-65');
		expect(jwk.kty).toBe('AKP');
		expect(jwk.alg).toBe('ML-DSA-65');
		expect(jwk.priv).toBeDefined();
	});

	it('generates a fresh key at each call', async () => {
		const service = createService();
		const [a, b] = await Promise.all([service.generateJwk('ES256'), service.generateJwk('ES256')]);
		expect(a.jwk.d).not.toEqual(b.jwk.d);
	});

	it('rejects an algorithm that is not offered', async () => {
		await expect(createService().generateJwk('RS256')).rejects.toThrow(BadRequestException);
	});
});
