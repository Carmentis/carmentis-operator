import {
	AbstractPublicEncryptionKey,
	CryptoEncoderFactory,
	PublicEncryptionKey,
	PublicSignatureKey,
} from '@cmts-dev/carmentis-sdk-core';
import { Verifier } from '@sd-jwt/core';

export class CryptoUtils {
	static async decodePublicSignatureKey(publicKey: string) {
		const encoder = CryptoEncoderFactory.defaultStringSignatureEncoder();
		return encoder.decodePublicKey(publicKey);
	}

	static async createSdJwtVerifierFromPublicKey(publicKey: PublicSignatureKey): Promise<Verifier> {
		return async (data: string, signature: string) => {
			const message = Buffer.from(data, 'utf-8');
			const sig = Buffer.from(signature, 'base64url');
			return await publicKey.verify(message, sig);
		};
	}

	static async encodePublicSignatureKey(publicSignatureKey: PublicSignatureKey) {
		const encoder = CryptoEncoderFactory.defaultStringSignatureEncoder();
		return encoder.encodePublicKey(publicSignatureKey);
	}

	static async encodePublicEncryptionKey(publicEncryptionKey: AbstractPublicEncryptionKey) {
		const encoder = CryptoEncoderFactory.defaultStringPublicKeyEncryptionEncoder();
		return encoder.encodePublicEncryptionKey(publicEncryptionKey);
	}
}