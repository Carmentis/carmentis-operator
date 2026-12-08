import { PrivateKeyObject, PrivateKeyObjectType } from '../types/types';
import { WalletUtils } from './WalletUtils';
import { CarmentisKmsClient, JwkPrivateSignatureKey, KmsPrivateSignatureKey, SignatureJwk } from '@cmts-dev/carmentis-sdk-core';

export class PrivateKeyUtils {

	/**
	 * Generatest the private signature key from the private signature key object stored in the database.
	 * @param privateKey
	 */
	static async getPrivateSignatureKeyFromPrivateKeyObject(privateKey: PrivateKeyObject) {
		if (privateKey.keyType === PrivateKeyObjectType.SEED) {
			const seed = privateKey.seed;
			const accountCrypto = await WalletUtils.getAccountCryptoFromSeed(seed);
			return accountCrypto.getPrivateSignatureKey(privateKey.schemeId)
		} else if (privateKey.keyType === PrivateKeyObjectType.KMS) {
			const wallet = new CarmentisKmsClient({ baseUrl: privateKey.serverUrl })
				.wallet(privateKey.kmsWalletId, privateKey.apiKey);
			return KmsPrivateSignatureKey.fromWallet(wallet, privateKey.publicJwk as SignatureJwk | undefined);
		} else {
			const jwk = privateKey.jwk;
			return JwkPrivateSignatureKey.fromJwk(jwk);
		}
	}
}