import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Not, Repository } from 'typeorm';
import { WalletEntity } from '../entities/WalletEntity';
import { Oid4vciProfileEntity } from '../entities/Oid4vciProfileEntity';
import { Oid4vpProfileEntity } from '../entities/Oid4vpProfileEntity';
import { ApplicationEntity } from '../entities/ApplicationEntity';
import { OrganizationEntity } from '../entities/OrganizationEntity';
import { ApiKeyEntity } from '../entities/ApiKeyEntity';
import {
	ApplicationLedgerVb,
	Base64,
	BytesToHexEncoder,
	CryptoEncoderFactory,
	ExternalKeyApplicationLedgerActorIdentity,
	ExportedWallet,
	Hash,
	JwkPrivateSignatureKey,
	KeyType,
	PublicKeyEncryptionSchemeId,
	PublicSignatureKey,
	SeedEncoder,
	VirtualBlockchainType,
	WalletCrypto,
	WalletKeyFileService,
} from '@cmts-dev/carmentis-sdk-core';
import { WalletUpdateDto } from '../dto/admin/WalletUpdateDto';
import { PrivateKeyUtils } from '../utils/PrivateKeyUtils';
import { formatAtomicsAsCmts } from '../utils/TokenFormat';
import { Bip39Utils } from '../utils/Bip39Utils';
import { PrivateKeyService } from './PrivateKeyService';
import { SettingsService } from './SettingsService';
import { KmsService } from './KmsService';
import { PrivateKeyEntity } from '../entities/PrivateKeyEntity';
import { WalletCreationDto } from '../dto/wallet/WalletCreationDto';
import { PrivateKeyObjectType } from '../types/types';

export interface ApplicationOnChainDetails {
	application: { name: string; description: string; homepageUrl: string; logoUrl: string };
	organization: { id: string; name?: string; website?: string; city?: string; countryCode?: string };
	organizationError?: string;
}

/** Settings applied to the imported wallets whose file does not carry its own connectivity. */
export interface WalletImportDefaults {
	rpcEndpoint: string;
	indexerEndpoint: string;
	allowedEndpointsRegex?: string;
}

export type AccountStatus =
	| { attached: false }
	| { attached: true; accountId: string; balance: string };

@Injectable()
export class WalletService {
	constructor(
		@InjectRepository(WalletEntity)
		private readonly repo: Repository<WalletEntity>,
		private readonly privateKeyService: PrivateKeyService,
		private readonly kmsService: KmsService,
		private readonly settingsService: SettingsService,
	) {}

	async findAll(): Promise<WalletEntity[]> {
		return this.repo.find();
	}

	/**
	 * Creates a wallet together with its private key.
	 *
	 * The private key is validated (a sample message is signed and verified) before anything
	 * is written, and the key and the wallet are persisted atomically.
	 */
	async createWallet(dto: WalletCreationDto): Promise<WalletEntity> {
		if (!Bip39Utils.isValid(dto.actorPassphrase)) {
			throw new BadRequestException(
				'The actor passphrase must be a valid BIP39 mnemonic (English word list, correct checksum)',
			);
		}
		const actorPassphrase = Bip39Utils.normalize(dto.actorPassphrase);
		const privateKey = await this.privateKeyService.parseAndValidate(dto.privateKey);
		return this.repo.manager.transaction(async manager => {
			const privateKeyEntity = await manager.save(PrivateKeyEntity.create({ privateKey }));
			return manager.save(
				this.repo.create({
					name: dto.name,
					rpcEndpoint: dto.rpcEndpoint,
					indexerEndpoint: dto.indexerEndpoint,
					allowedEndpointsRegex: dto.allowedEndpointsRegex || undefined,
					actorPassphrase,
					privateKey: privateKeyEntity,
				}),
			);
		});
	}

	/**
	 * Imports the wallets of a password-protected key file (`*.ecw`) produced by the SDK.
	 *
	 * The whole file is decrypted and every wallet is validated (actor passphrase, usable private
	 * key) before anything is written; the wallets are then persisted atomically, so a file is
	 * imported entirely or not at all. A wallet uses the connectivity stored in the file when
	 * there is one, and `defaults` otherwise.
	 *
	 * @throws BadRequestException If the file cannot be read or decrypted (wrong password,
	 * altered or malformed file), or one of its wallets is invalid.
	 */
	async importFromKeyFile(bytes: Uint8Array, password: string, defaults: WalletImportDefaults): Promise<WalletEntity[]> {
		let payload;
		try {
			payload = await new WalletKeyFileService().import(bytes, password);
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			throw new BadRequestException(
				`The wallet file could not be decrypted (wrong password, or invalid or altered file): ${reason}`,
			);
		}

		const prepared = [];
		for (const exported of payload.wallets) {
			try {
				prepared.push(await this.prepareImportedWallet(exported, defaults));
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				throw new BadRequestException(`Wallet "${exported.name}" cannot be imported: ${reason}`);
			}
		}

		return this.repo.manager.transaction(async manager => {
			const wallets: WalletEntity[] = [];
			for (const { privateKey, ...fields } of prepared) {
				const privateKeyEntity = await manager.save(PrivateKeyEntity.create({ privateKey }));
				const wallet: WalletEntity = this.repo.create();
				Object.assign(wallet, fields, { privateKey: privateKeyEntity });
				wallets.push(await manager.save(wallet));
			}
			return wallets;
		});
	}

	private async prepareImportedWallet(exported: ExportedWallet, defaults: WalletImportDefaults) {
		if (!Bip39Utils.isValid(exported.actorPassphrase)) {
			throw new BadRequestException('its actor passphrase is not a valid BIP39 mnemonic');
		}
		const privateKey = await this.privateKeyService.parseAndValidate(this.toPrivateKeyCandidate(exported));
		return {
			name: exported.name,
			rpcEndpoint: exported.connectivity?.nodeEndpoint ?? defaults.rpcEndpoint,
			indexerEndpoint: exported.connectivity?.indexerEndpoint ?? defaults.indexerEndpoint,
			allowedEndpointsRegex: defaults.allowedEndpointsRegex || undefined,
			actorPassphrase: Bip39Utils.normalize(exported.actorPassphrase),
			privateKey,
		};
	}

	/**
	 * Converts an exported key to the (untrusted) private key object stored by the operator.
	 * The file holds the raw seed in base64, whereas the operator stores it SeedEncoder-encoded.
	 */
	private toPrivateKeyCandidate(exported: ExportedWallet): unknown {
		const key = exported.privateKey;
		if (key.keyType === KeyType.JWK) {
			return { keyType: PrivateKeyObjectType.JWK, jwk: key.jwk };
		}
		const seed = WalletCrypto.fromSeed(Base64.decodeBinary(key.seed)).encode(new SeedEncoder());
		return { keyType: PrivateKeyObjectType.SEED, schemeId: key.schemeId, seed, passphrase: key.passphrase };
	}

	/**
	 * Returns the private key entity of a wallet.
	 * @param walletId
	 */
	async getPrivateKeyEntityOfWallet(walletId: string) {
		const wallet = await WalletEntity.findOne({
			where: {
				id: walletId,
			},
			relations: {
				privateKey: true
			}
		});
		return wallet.privateKey;
	}


	/**
	 * Returns the private key of a wallet.
	 * @param walletId
	 */
	async getPrivateKeyOfWallet(walletId: string) {
		const privateKeyEntity = await this.getPrivateKeyEntityOfWallet(walletId);
		const privateKey = privateKeyEntity.privateKey;
		return PrivateKeyUtils.getPrivateSignatureKeyFromPrivateKeyObject(privateKey)
	}

	/**
	 * Returns the public key of a wallet.
	 *
	 * @param walletId
	 */
	async getPublicKeyOfWallet(walletId: string) {
		const privateKey = await this.getPrivateKeyOfWallet(walletId);
		return privateKey.getPublicKey()
	}


	/**
	 * Builds the identity under which the operator acts on an application ledger.
	 *
	 * @param vb The application ledger, when it already exists. If the operator is registered as an
	 * actor in it, the identity uses the encryption scheme recorded for that actor; otherwise (new
	 * ledger or actor not registered yet) it uses the default scheme chosen in the settings.
	 */
	async getActorIdentity(wallet: string | WalletEntity, vbSeed: Uint8Array, vb?: ApplicationLedgerVb) {
		const walletId = typeof wallet === 'string' ? wallet : wallet.id;
		const organizationPrivateKey = await this.getPrivateKeyOfWallet(walletId);
		const organizationPublicKey = await organizationPrivateKey.getPublicKey();
		const actorPassphrase = await this.getActorPassphraseOfWallet(walletId)
		const pkeSchemeId = await this.resolveActorPkeSchemeId(organizationPublicKey, vb);
		return await ExternalKeyApplicationLedgerActorIdentity.createFromPublicSignatureKeyAndMnemonic(
			organizationPublicKey,
			actorPassphrase,
			vbSeed,
			pkeSchemeId,
		)
	}

	private async resolveActorPkeSchemeId(
		publicKey: PublicSignatureKey,
		vb?: ApplicationLedgerVb,
	): Promise<PublicKeyEncryptionSchemeId> {
		if (vb && (await vb.isPublicSignatureKeyRegistered(publicKey))) {
			const actorId = await vb.getActorIdByPublicSignatureKey(publicKey);
			return vb.getPublicKeyEncryptionSchemeIdForActorId(actorId);
		}
		return this.settingsService.getDefaultPkeScheme();
	}
	/**
	 * Returns the private key of a wallet.
	 * @param walletId
	 */
	// TODO(kms-actor-seed): single access point to the actor passphrase. KMS wallets will eventually use the
	//  actor seed held by the KMS; for now, every wallet uses its locally stored passphrase.
	async getActorPassphraseOfWallet(walletId: string) {
		const wallet = await WalletEntity.findOne({
			where: {
				id: walletId,
			},
		});
		return wallet.actorPassphrase;
	}

	async getOneById(id: string) {
		return this.repo.findOneBy({ id });
	}

	async getWalletByApplicationId(applicationId: string) {
		return this.repo.findOne({
			where: {
				applications: {
					vbId: applicationId,
				},
			}
		});
	}

	/** Generates a fresh, randomly-seeded wallet secret, encoded the same way it is decoded
	 * elsewhere (see `WalletUtils.getAccountCryptoFromWallet`, which decodes via `SeedEncoder`). */
	generateSeed(): string {
		return WalletCrypto.generateWallet().encode(new SeedEncoder());
	}

	/**
	 * Generates a fresh private JWK. Only the algorithms of {@link WalletService.JWK_ALGORITHMS} are
	 * accepted, so that the form cannot be used to ask for an unsuitable key (e.g. a huge RSA modulus).
	 *
	 * @throws BadRequestException If the algorithm is not one of the offered ones.
	 */
	async generateJwk(algorithm: string = WalletService.DEFAULT_JWK_ALGORITHM): Promise<{ algorithm: string; jwk: Record<string, unknown> }> {
		const alg = WalletService.JWK_ALGORITHMS.find(candidate => candidate === algorithm);
		if (!alg) {
			throw new BadRequestException(`Unsupported JWK algorithm "${algorithm}"`);
		}
		const key = await JwkPrivateSignatureKey.gen(alg);
		return { algorithm: alg, jwk: key.getPrivateJwk() as unknown as Record<string, unknown> };
	}

	static readonly DEFAULT_JWK_ALGORITHM = 'ML-DSA-65' as const;

	/** JWK algorithms offered for a generated key. */
	static readonly JWK_ALGORITHMS = ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87', 'ES256', 'ES384', 'ES256K', 'Ed25519'] as const;

	/**
	 * Non-secret facts about the key of a wallet, for display: its type and its public key.
	 * The public key is `null` when it cannot be derived.
	 */
	async getKeyDetails(walletId: string): Promise<{
		keyType: string;
		publicKey: string | null;
		kms?: { serverUrl: string; kmsWalletId: string; pluginId: string; label?: string };
	}> {
		const privateKeyEntity = await this.getPrivateKeyEntityOfWallet(walletId);
		const key = privateKeyEntity.privateKey;
		// the API key and the admin key of a KMS wallet are never exposed
		const kms = key.keyType === PrivateKeyObjectType.KMS
			? { serverUrl: key.serverUrl, kmsWalletId: key.kmsWalletId, pluginId: key.pluginId, label: key.label }
			: undefined;
		try {
			const publicKey = await this.getPublicKeyOfWallet(walletId);
			return { keyType: key.keyType, kms, publicKey: await CryptoEncoderFactory.defaultStringSignatureEncoder().encodePublicKey(publicKey) };
		} catch {
			return { keyType: key.keyType, kms, publicKey: null };
		}
	}

	/**
	 * Looks up, through the provider of the wallet (its RPC endpoint), the on-chain account
	 * owning the wallet's public key and its balance, formatted as a CMTS amount.
	 *
	 * @throws If the node cannot be reached or does not know the account.
	 */
	async getOnChainAccount(wallet: WalletEntity): Promise<{ accountId: string; balance: string }> {
		const provider = wallet.getProvider();
		const publicKey = await this.getPublicKeyOfWallet(wallet.id);
		const accountId = await provider.getAccountIdFromPublicKey(publicKey);
		const state = await provider.getAccountState(accountId.toBytes());
		return {
			accountId: accountId.encode(new BytesToHexEncoder()),
			balance: formatAtomicsAsCmts(state.balance),
		};
	}

	/**
	 * Tells whether the wallet is attached to an on-chain account, which is required to
	 * publish anything (the account pays the fees). A wallet whose key is unknown to the
	 * network is simply "not attached": only local creation is possible for it.
	 *
	 * @throws If the node cannot be reached or fails for any other reason, so that an outage is
	 * never mistaken for a missing account.
	 */
	async getAccountStatus(wallet: WalletEntity): Promise<AccountStatus> {
		try {
			return { attached: true, ...(await this.getOnChainAccount(wallet)) };
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			if (/unknown account/i.test(reason)) {
				return { attached: false };
			}
			throw error;
		}
	}

	/**
	 * Checks, through the provider of the wallet (its RPC endpoint), that the given virtual
	 * blockchain exists on-chain and is an application, and returns the name it was given
	 * on-chain.
	 *
	 * @throws BadRequestException If the identifier is malformed, the virtual blockchain is
	 * unknown to the network, is not an application, or the network cannot be queried.
	 */
	async fetchApplicationNameFromChain(wallet: WalletEntity, vbId: string): Promise<string> {
		const provider = wallet.getProvider();
		let state;
		try {
			state = await provider.getVirtualBlockchainStatus(Hash.fromHex(vbId).toBytes());
		} catch (error) {
			throw this.chainLookupFailure(wallet, vbId, error);
		}
		if (!state) {
			throw new BadRequestException(
				`No virtual blockchain ${vbId} exists on ${wallet.rpcEndpoint}: the application must exist on-chain before being imported`,
			);
		}
		if (state.type !== VirtualBlockchainType.APPLICATION_VIRTUAL_BLOCKCHAIN) {
			throw new BadRequestException(`The virtual blockchain ${vbId} exists on-chain but is not an application`);
		}

		try {
			const applicationVb = await provider.loadApplicationVirtualBlockchain(Hash.fromHex(vbId));
			const description = await applicationVb.getApplicationDescription();
			return description.name;
		} catch (error) {
			throw this.chainLookupFailure(wallet, vbId, error);
		}
	}

	/**
	 * Reads, through the provider of the wallet (its RPC endpoint), the on-chain description of
	 * an application and of the organization owning it.
	 *
	 * The organization is looked up separately: if only that part fails, the application is
	 * still returned along with `organizationError`.
	 *
	 * @throws BadRequestException If the application itself cannot be read.
	 */
	async getApplicationOnChainDetails(wallet: WalletEntity, vbId: string): Promise<ApplicationOnChainDetails> {
		const provider = wallet.getProvider();
		let applicationVb;
		let application;
		try {
			applicationVb = await provider.loadApplicationVirtualBlockchain(Hash.fromHex(vbId));
			const description = await applicationVb.getApplicationDescription();
			application = {
				name: description.name,
				description: description.description,
				homepageUrl: description.homepageUrl,
				logoUrl: description.logoUrl,
			};
		} catch (error) {
			throw this.chainLookupFailure(wallet, vbId, error);
		}

		const organizationId = applicationVb.getOrganizationId();
		const organizationIdHex = organizationId.encode(new BytesToHexEncoder());
		try {
			const organizationVb = await provider.loadOrganizationVirtualBlockchain(organizationId);
			const description = await organizationVb.getDescription();
			return {
				application,
				organization: {
					id: organizationIdHex,
					name: description.name,
					website: description.website,
					city: description.city,
					countryCode: description.countryCode,
				},
			};
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			return { application, organization: { id: organizationIdHex }, organizationError: reason };
		}
	}

	private chainLookupFailure(wallet: WalletEntity, vbId: string, error: unknown) {
		const reason = error instanceof Error ? error.message : String(error);
		return new BadRequestException(`Could not verify the application ${vbId} on ${wallet.rpcEndpoint}: ${reason}`);
	}

	/** Generates a fresh BIP39 mnemonic, proposed (and editable) as actor passphrase in the creation form. */
	generateActorPassphrase(): string {
		return Bip39Utils.generate();
	}

	/** Partial update: only the fields actually present in `dto` are changed, everything
	 * else (including `seed` and the crypto scheme ids, which aren't part of this DTO at
	 * all) is left untouched. */
	async updateWallet(id: string, dto: WalletUpdateDto): Promise<WalletEntity> {
		const wallet = await this.repo.findOneBy({ id });
		if (!wallet) {
			throw new NotFoundException('Wallet not found');
		}
		Object.assign(wallet, dto);
		return this.repo.save(wallet);
	}

	async countDependents(id: string): Promise<{ organizations: number; applications: number; apiKeys: number }> {
		const [organizations, applications, apiKeys] = await Promise.all([
			OrganizationEntity.count({ where: { wallet: { id } } }),
			ApplicationEntity.count({ where: { wallet: { id } } }),
			ApiKeyEntity.count({ where: { wallet: { id } } }),
		]);
		return { organizations, applications, apiKeys };
	}

	/** Refuses to delete a wallet that still has applications or API keys attached, rather
	 * than silently letting the DB's `onDelete: CASCADE` wipe them out. */
	async deleteWallet(id: string): Promise<void> {
		const wallet = await this.repo.findOneBy({ id });
		if (!wallet) {
			throw new NotFoundException('Wallet not found');
		}
		const { organizations, applications, apiKeys } = await this.countDependents(id);
		if (organizations > 0 || applications > 0 || apiKeys > 0) {
			throw new ConflictException(
				`Cannot delete this wallet: ${organizations} organization(s), ${applications} application(s) and ${apiKeys} API key(s) still depend on it. Delete or reassign them first.`,
			);
		}
		// a KMS wallet is destroyed on the KMS first: if the KMS refuses, nothing is deleted locally.
		// A wallet given by the KMS administrator (no admin key) is only removed locally.
		// A key shared with another wallet, an OpenID4VCI issuer or an OpenID4VP verifier is kept.
		const privateKeyEntity = await this.getPrivateKeyEntityOfWallet(id);
		const key = privateKeyEntity.privateKey;
		const [otherWallets, issuers, verifiers] = await Promise.all([
			this.repo.count({ where: { privateKey: { id: privateKeyEntity.id }, id: Not(id) } }),
			Oid4vciProfileEntity.count({ where: { privateKeyId: privateKeyEntity.id } }),
			Oid4vpProfileEntity.count({ where: { privateKeyId: privateKeyEntity.id } }),
		]);
		const keyIsShared = otherWallets > 0 || issuers > 0 || verifiers > 0;
		if (!keyIsShared && key.keyType === PrivateKeyObjectType.KMS && key.adminKey) {
			await this.kmsService.deleteWallet(key);
		}
		await this.repo.delete(id);
		if (!keyIsShared && key.keyType === PrivateKeyObjectType.KMS) {
			// the entity holds the wallet API key: do not leave it behind
			await PrivateKeyEntity.delete(privateKeyEntity.id);
		}
	}
}
