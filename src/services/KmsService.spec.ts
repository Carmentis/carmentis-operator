import { describe, expect, it } from 'vitest';
import { BadGatewayException, BadRequestException } from '@nestjs/common';
import * as v from 'valibot';
import { KmsError } from '@cmts-dev/carmentis-sdk-core';
import { KmsService } from './KmsService';
import { PrivateKeyObjectSchema, PrivateKeyObjectType } from '../types/types';

const SERVER = { name: 'Devnet', url: 'https://kms.example.com' };

function createService() {
	return new KmsService({ getKmsServers: () => [SERVER] } as any);
}

describe('KmsService', () => {
	it('only resolves configured servers', () => {
		const service = createService();
		expect(service.resolveServerUrl(SERVER.url)).toBe(SERVER.url);
		expect(() => service.resolveServerUrl('https://evil.example.com')).toThrow(BadRequestException);
		expect(() => service.resolveServerUrl(undefined)).toThrow(BadRequestException);
	});

	it('refuses to delete a wallet without admin key', async () => {
		await expect(createService().deleteWallet({
			keyType: PrivateKeyObjectType.KMS,
			serverUrl: SERVER.url,
			kmsWalletId: 'w1',
			apiKey: 'wlt_x',
			pluginId: 'local',
		})).rejects.toThrow(BadRequestException);
	});

	it('describes KMS errors for the user', () => {
		const service = createService();
		expect(service.describeError(new TypeError('fetch failed'))).toMatch(/could not be reached/);
		const abort = new Error('aborted');
		abort.name = 'AbortError';
		expect(service.describeError(abort)).toMatch(/did not answer/);
		expect(service['toHttpException'](new TypeError('x'))).toBeInstanceOf(BadGatewayException);
		expect(KmsError).toBeDefined();
	});
});

describe('KMS private key object', () => {
	it('is accepted by the private key schema', () => {
		const parsed = v.safeParse(PrivateKeyObjectSchema, {
			keyType: 'KMS',
			serverUrl: SERVER.url,
			kmsWalletId: 'w1',
			apiKey: 'wlt_x',
			pluginId: 'local',
		});
		expect(parsed.success).toBe(true);
	});

	it('is rejected without API key', () => {
		const parsed = v.safeParse(PrivateKeyObjectSchema, { keyType: 'KMS', serverUrl: SERVER.url, kmsWalletId: 'w1', pluginId: 'local' });
		expect(parsed.success).toBe(false);
	});
});
