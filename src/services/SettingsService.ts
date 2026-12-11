import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PublicKeyEncryptionSchemeId } from '@cmts-dev/carmentis-sdk-core';
import { SettingEntity } from '../entities/SettingEntity';

const DEFAULT_PKE_SCHEME_KEY = 'defaultPkeScheme';

/** What the settings page shows for each scheme of the SDK's `PublicKeyEncryptionSchemeId`. */
const PKE_SCHEME_DESCRIPTIONS: Record<PublicKeyEncryptionSchemeId, { title: string; description: string }> = {
	[PublicKeyEncryptionSchemeId.ML_KEM_768_AES_256_GCM]: {
		title: 'ML-KEM-768',
		description: 'ML-KEM-768 (FIPS 203) alone with AES-256-GCM. Not hybrid, so not aligned with ANSSI recommendations; kept for compatibility with existing keys and data.',
	},
	[PublicKeyEncryptionSchemeId.ML_KEM_768_X25519_AES_256_GCM]: {
		title: 'ML-KEM-768 + X25519 (X-Wing)',
		description: 'Hybrid ML-KEM-768 and X25519 (X-Wing) with AES-256-GCM. Secure as long as either component is.',
	},
	[PublicKeyEncryptionSchemeId.ML_KEM_768_P256_AES_256_GCM]: {
		title: 'ML-KEM-768 + P-256',
		description: 'Hybrid ML-KEM-768 and ECDH P-256, combined with the ETSI CatKDF over HKDF-SHA-384, with AES-256-GCM.',
	},
	[PublicKeyEncryptionSchemeId.ML_KEM_1024_P384_AES_256_GCM]: {
		title: 'ML-KEM-1024 + P-384',
		description: 'Hybrid ML-KEM-1024 and ECDH P-384, combined with the ETSI CatKDF over HKDF-SHA-384, with AES-256-GCM. Preferred for ANSSI-oriented deployments (NIST security level 5).',
	},
};

export interface PkeSchemeOption {
	id: PublicKeyEncryptionSchemeId;
	title: string;
	description: string;
}

@Injectable()
export class SettingsService {
	constructor(
		@InjectRepository(SettingEntity)
		private readonly settingRepository: Repository<SettingEntity>,
	) {}

	/** Every scheme defined by the SDK, derived from its enum so new schemes show up automatically. */
	getPkeSchemeOptions(): PkeSchemeOption[] {
		return Object.values(PublicKeyEncryptionSchemeId)
			.filter((value): value is PublicKeyEncryptionSchemeId => typeof value === 'number')
			.map(id => ({
				id,
				title: PKE_SCHEME_DESCRIPTIONS[id]?.title ?? PublicKeyEncryptionSchemeId[id],
				description: PKE_SCHEME_DESCRIPTIONS[id]?.description ?? '',
			}));
	}

	/** The SDK documents ML_KEM_768_AES_256_GCM as its default, hence ours until an administrator chooses. */
	async getDefaultPkeScheme(): Promise<PublicKeyEncryptionSchemeId> {
		const setting = await this.settingRepository.findOne({ where: { key: DEFAULT_PKE_SCHEME_KEY } });
		const stored = setting === null ? NaN : Number(setting.value);
		return this.isSupportedPkeScheme(stored) ? stored : PublicKeyEncryptionSchemeId.ML_KEM_768_AES_256_GCM;
	}

	async setDefaultPkeScheme(value: unknown): Promise<PublicKeyEncryptionSchemeId> {
		const scheme = typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
		if (!this.isSupportedPkeScheme(scheme)) {
			throw new BadRequestException('Unsupported public key encryption scheme.');
		}
		await this.settingRepository.save({ key: DEFAULT_PKE_SCHEME_KEY, value: String(scheme) });
		return scheme;
	}

	private isSupportedPkeScheme(value: number): value is PublicKeyEncryptionSchemeId {
		return this.getPkeSchemeOptions().some(option => option.id === value);
	}
}
