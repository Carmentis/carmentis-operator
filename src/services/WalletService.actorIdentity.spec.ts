import { describe, expect, it, vi } from 'vitest';
import { ExternalKeyApplicationLedgerActorIdentity, PublicKeyEncryptionSchemeId } from '@cmts-dev/carmentis-sdk-core';
import { WalletService } from './WalletService';

const DEFAULT_SCHEME = PublicKeyEncryptionSchemeId.ML_KEM_768_X25519_AES_256_GCM;
const LEDGER_SCHEME = PublicKeyEncryptionSchemeId.ML_KEM_1024_P384_AES_256_GCM;

function setup() {
	const publicKey = {} as any;
	const settingsService = { getDefaultPkeScheme: vi.fn().mockResolvedValue(DEFAULT_SCHEME) };
	const service = new WalletService({} as any, {} as any, {} as any, settingsService as any);
	vi.spyOn(service, 'getPrivateKeyOfWallet').mockResolvedValue({ getPublicKey: async () => publicKey } as any);
	vi.spyOn(service, 'getActorPassphraseOfWallet').mockResolvedValue('passphrase');
	const create = vi
		.spyOn(ExternalKeyApplicationLedgerActorIdentity, 'createFromPublicSignatureKeyAndMnemonic')
		.mockResolvedValue({} as any);
	return { service, create, publicKey };
}

const vbSeed = new Uint8Array(32);

describe('WalletService.getActorIdentity PKE scheme', () => {
	it('uses the administrator default when there is no ledger yet', async () => {
		const { service, create, publicKey } = setup();
		await service.getActorIdentity('wallet', vbSeed);
		expect(create).toHaveBeenCalledWith(publicKey, 'passphrase', vbSeed, DEFAULT_SCHEME);
	});

	it('uses the administrator default when the operator is not registered in the ledger', async () => {
		const { service, create, publicKey } = setup();
		const vb = { isPublicSignatureKeyRegistered: vi.fn().mockResolvedValue(false) } as any;
		await service.getActorIdentity('wallet', vbSeed, vb);
		expect(create).toHaveBeenCalledWith(publicKey, 'passphrase', vbSeed, DEFAULT_SCHEME);
	});

	it('uses the scheme recorded in the ledger when the operator is a registered actor', async () => {
		const { service, create, publicKey } = setup();
		const vb = {
			isPublicSignatureKeyRegistered: vi.fn().mockResolvedValue(true),
			getActorIdByPublicSignatureKey: vi.fn().mockResolvedValue(3),
			getPublicKeyEncryptionSchemeIdForActorId: vi.fn().mockReturnValue(LEDGER_SCHEME),
		} as any;
		await service.getActorIdentity('wallet', vbSeed, vb);
		expect(vb.getPublicKeyEncryptionSchemeIdForActorId).toHaveBeenCalledWith(3);
		expect(create).toHaveBeenCalledWith(publicKey, 'passphrase', vbSeed, LEDGER_SCHEME);
	});
});
