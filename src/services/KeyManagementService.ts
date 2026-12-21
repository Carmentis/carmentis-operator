import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { JwkPrivateSignatureKey, SignatureSchemeId } from '@cmts-dev/carmentis-sdk-core';
import { createSigner, jwkThumbprint, type Signer, supportedJoseAlgorithms } from '@cmts-dev/carmentis-sdk-vc';
import { PrivateKeyEntity } from '../entities/PrivateKeyEntity';
import { WalletEntity } from '../entities/WalletEntity';
import { Oid4vciProfileEntity } from '../entities/Oid4vciProfileEntity';
import { Oid4vpProfileEntity } from '../entities/Oid4vpProfileEntity';
import { CertificateEntity } from '../entities/CertificateEntity';
import { PrivateKeyObjectType } from '../types/types';
import { PrivateKeyUtils } from '../utils/PrivateKeyUtils';
import { PrivateKeyService } from './PrivateKeyService';
import { KmsService } from './KmsService';

/** Non-secret facts about a key, for display and for the issuer metadata. */
export interface KeyDescription {
	id: string;
	label?: string;
	keyType: PrivateKeyObjectType;
	/** JOSE algorithm of the signatures, `null` when the key cannot be loaded (e.g. KMS unreachable). */
	alg: string | null;
	publicJwk: Record<string, unknown> | null;
	/** JWK thumbprint (RFC 7638) of the public key. */
	thumbprint: string | null;
	createdAt: Date;
	error?: string;
}

/** Seed schemes offered when importing a Carmentis seed. */
export const SEED_SIGNATURE_SCHEMES: { id: number; name: string }[] = [
	{ id: SignatureSchemeId.SECP256K1, name: 'secp256k1 (ES256K)' },
	{ id: SignatureSchemeId.ED25519, name: 'Ed25519 (EdDSA)' },
	{ id: SignatureSchemeId.ML_DSA_65, name: 'ML-DSA-65' },
];

/**
 * The keys of the operator, shared by the wallets and the OpenID4VCI issuer profiles: listing,
 * generation, import and deletion. Private key material is never returned.
 */
@Injectable()
export class KeyManagementService {
	private readonly logger = new Logger(KeyManagementService.name);

	constructor(
		private readonly privateKeyService: PrivateKeyService,
		private readonly kmsService: KmsService,
	) {}

	/** JOSE algorithms a generated key can use: every algorithm of the SDK (EdDSA is generated as Ed25519). */
	getGenerationAlgorithms(): string[] {
		return supportedJoseAlgorithms().filter(alg => alg !== 'EdDSA');
	}

	async findEntity(id: string): Promise<PrivateKeyEntity> {
		const key = await PrivateKeyEntity.findOneBy({ id });
		if (!key) throw new NotFoundException('Key not found');
		return key;
	}

	/** Signer of a key (SDK VC), whatever its type: seed, JWK or KMS. */
	async getSigner(key: PrivateKeyEntity): Promise<Signer> {
		const privateKey = await PrivateKeyUtils.getPrivateSignatureKeyFromPrivateKeyObject(key.privateKey);
		return createSigner(privateKey);
	}

	async describe(key: PrivateKeyEntity): Promise<KeyDescription> {
		const base = { id: key.id, label: key.label, keyType: key.privateKey.keyType, createdAt: key.createdAt };
		try {
			const signer = await this.getSigner(key);
			const publicJwk = await signer.getPublicJwk();
			return {
				...base,
				alg: signer.getAlgorithm(),
				publicJwk: publicJwk as Record<string, unknown>,
				thumbprint: await jwkThumbprint(publicJwk),
			};
		} catch (error) {
			return { ...base, alg: null, publicJwk: null, thumbprint: null, error: error instanceof Error ? error.message : String(error) };
		}
	}

	async list(): Promise<(KeyDescription & { wallets: number; profiles: number; verifiers: number; certificates: number })[]> {
		const keys = await PrivateKeyEntity.find({ order: { createdAt: 'DESC' } });
		return Promise.all(keys.map(async key => ({
			...(await this.describe(key)),
			...(await this.countUsages(key.id)),
		})));
	}

	async countUsages(id: string): Promise<{ wallets: number; profiles: number; verifiers: number; certificates: number }> {
		const [wallets, profiles, verifiers, certificates] = await Promise.all([
			WalletEntity.count({ where: { privateKey: { id } } }),
			Oid4vciProfileEntity.count({ where: { privateKeyId: id } }),
			Oid4vpProfileEntity.count({ where: { privateKeyId: id } }),
			CertificateEntity.count({ where: { privateKeyId: id } }),
		]);
		return { wallets, profiles, verifiers, certificates };
	}

	/** Wallets, issuers and verifiers using a key. */
	async getUsages(id: string) {
		const [wallets, profiles, verifiers] = await Promise.all([
			WalletEntity.find({ where: { privateKey: { id } }, select: { id: true, name: true } }),
			Oid4vciProfileEntity.find({ where: { privateKeyId: id }, select: { id: true, name: true, slug: true } }),
			Oid4vpProfileEntity.find({ where: { privateKeyId: id }, select: { id: true, name: true, slug: true } }),
		]);
		return { wallets, profiles, verifiers };
	}

	async generate(label: string | undefined, algorithm: string): Promise<PrivateKeyEntity> {
		if (!this.getGenerationAlgorithms().includes(algorithm)) {
			throw new BadRequestException(`Unsupported algorithm "${algorithm}"`);
		}
		const key = await JwkPrivateSignatureKey.gen(algorithm as Parameters<typeof JwkPrivateSignatureKey.gen>[0]);
		return this.save(label, { keyType: PrivateKeyObjectType.JWK, jwk: key.getPrivateJwk() });
	}

	async importJwk(label: string | undefined, jwkJson: string): Promise<PrivateKeyEntity> {
		let jwk: unknown;
		try {
			jwk = JSON.parse(jwkJson);
		} catch {
			throw new BadRequestException('The JWK is not valid JSON');
		}
		return this.save(label, { keyType: PrivateKeyObjectType.JWK, jwk });
	}

	async importSeed(label: string | undefined, seed: string, schemeId: number): Promise<PrivateKeyEntity> {
		if (!SEED_SIGNATURE_SCHEMES.some(scheme => scheme.id === schemeId)) {
			throw new BadRequestException('Unsupported signature scheme');
		}
		return this.save(label, { keyType: PrivateKeyObjectType.SEED, schemeId, seed: seed.trim() });
	}

	async rename(id: string, label: string | undefined): Promise<void> {
		const key = await this.findEntity(id);
		key.label = label?.trim() || undefined;
		await key.save();
	}

	/**
	 * Deletes a key no wallet and no profile uses. A KMS key created by the operator is also
	 * destroyed on the KMS.
	 */
	async delete(id: string): Promise<void> {
		const key = await this.findEntity(id);
		const { wallets, profiles, verifiers } = await this.countUsages(id);
		if (wallets > 0 || profiles > 0 || verifiers > 0) {
			throw new ConflictException(
				`Cannot delete this key: ${wallets} wallet(s), ${profiles} issuer(s) and ${verifiers} verifier(s) use it.`,
			);
		}
		if (key.privateKey.keyType === PrivateKeyObjectType.KMS && key.privateKey.adminKey) {
			await this.kmsService.deleteWallet(key.privateKey);
		}
		await PrivateKeyEntity.delete(id);
		this.logger.log(`Key ${id} deleted`);
	}

	private async save(label: string | undefined, privateKey: unknown): Promise<PrivateKeyEntity> {
		const validated = await this.privateKeyService.parseAndValidate(privateKey);
		return PrivateKeyEntity.create({ label: label?.trim() || undefined, privateKey: validated }).save();
	}
}
