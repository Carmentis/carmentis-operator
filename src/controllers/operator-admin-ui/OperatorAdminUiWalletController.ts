import {
	BadRequestException,
	Body,
	Controller,
	Get,
	NotFoundException,
	Param,
	ParseUUIDPipe,
	Post,
	Render,
	Req,
	Res,
	UploadedFile,
	UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request, Response } from 'express';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SignatureSchemeId } from '@cmts-dev/carmentis-sdk-core';
import { WalletEntity } from '../../entities/WalletEntity';
import { WalletBalanceService } from '../../services/WalletBalanceService';
import { WalletService } from '../../services/WalletService';
import { KmsService } from '../../services/KmsService';
import { WalletCreationDto } from '../../dto/wallet/WalletCreationDto';
import { WalletUpdateDto } from '../../dto/admin/WalletUpdateDto';
import { KmsKeyObject, PrivateKeyObjectType } from '../../types/types';
import { CUSTOM_NETWORK_ID, DEFAULT_NETWORK_ID, resolveNetwork, WALLET_NETWORKS } from '../../config/WalletNetworks';
import { OPERATOR_ADMIN_UI_PREFIX } from './OperatorAdminUiController';
import {
	emptyToUndefined,
	getErrorMessage,
	redirectWithFlash,
	validateForm,
} from '../../utils/AdminForm';

/** Maximum size of an uploaded wallet file: a key file only holds a few keys. */
const MAX_WALLET_FILE_BYTES = 1024 * 1024;

/** The part of a multer file used here (kept local: `@types/multer` is not a dependency). */
interface UploadedWalletFile {
	buffer: Buffer;
}

const WALLETS_PATH = `${OPERATOR_ADMIN_UI_PREFIX}/wallets`;

@Controller(WALLETS_PATH)
export class OperatorAdminUiWalletController {
	constructor(
		@InjectRepository(WalletEntity)
		private readonly walletRepository: Repository<WalletEntity>,
		private readonly walletService: WalletService,
		private readonly walletBalanceService: WalletBalanceService,
		private readonly kmsService: KmsService,
	) {}

	@Get()
	@Render('wallets')
	async list(@Req() req: Request): Promise<any> {
		// Explicit column selection: the encrypted columns (actorPassphrase) and the private
		// key relation must never be fetched just to render a list.
		const wallets = await this.walletRepository.find({
			select: {
				id: true,
				name: true,
				rpcEndpoint: true,
				indexerEndpoint: true,
				createdAt: true,
			},
			order: { createdAt: 'DESC' },
		});

		return {
			currentSection: 'wallets',
			user: (req as any).user,
			flash: req.query?.flash,
			flashType: req.query?.flashType,
			wallets,
		};
	}

	@Get('new')
	@Render('wallet-form')
	async newForm(@Req() req: Request): Promise<any> {
		return {
			currentSection: 'wallets',
			user: (req as any).user,
			mode: 'create',
			keyType: PrivateKeyObjectType.SEED,
			...this.buildCreationDefaults(DEFAULT_NETWORK_ID),
		};
	}

	@Get('import')
	@Render('wallet-import')
	async importForm(@Req() req: Request): Promise<any> {
		return {
			currentSection: 'wallets',
			user: (req as any).user,
			flash: req.query?.flash,
			flashType: req.query?.flashType,
			...this.buildImportDefaults(DEFAULT_NETWORK_ID),
		};
	}

	/** Imports the wallets of an encrypted wallet file (`*.ecw`), decrypted with the given password. */
	@Post('import')
	@UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_WALLET_FILE_BYTES, files: 1 } }))
	async importWallets(
		@Req() req: Request,
		@Body() body: Record<string, string>,
		@UploadedFile() file: UploadedWalletFile | undefined,
		@Res() res: Response,
	) {
		try {
			if (!file?.buffer?.length) {
				throw new BadRequestException('Choose the wallet file (.ecw) to import');
			}
			if (!body.password) {
				throw new BadRequestException('Enter the password of the wallet file');
			}
			const endpoints = this.resolveEndpoints(body);
			const wallets = await this.walletService.importFromKeyFile(new Uint8Array(file.buffer), body.password, {
				...endpoints,
				allowedEndpointsRegex: emptyToUndefined(body.allowedEndpointsRegex),
			});
			const count = wallets.length;
			return redirectWithFlash(
				res,
				WALLETS_PATH,
				`${count} wallet${count === 1 ? '' : 's'} imported.`,
				'success',
			);
		} catch (error) {
			// The file and the password are never echoed back.
			return res.status(400).render('wallet-import', {
				currentSection: 'wallets',
				user: (req as any).user,
				...this.buildImportDefaults(body.network),
				flash: getErrorMessage(error, 'Could not import this wallet file.'),
				flashType: 'error',
				form: {
					rpcEndpoint: body.rpcEndpoint,
					indexerEndpoint: body.indexerEndpoint,
					allowedEndpointsRegex: body.allowedEndpointsRegex,
				},
			});
		}
	}

	/** Stateless helper for the "regenerate" button of the actor passphrase: nothing is persisted. */
	@Post('passphrase')
	generatePassphrase(): { passphrase: string } {
		return { passphrase: this.walletService.generateActorPassphrase() };
	}

	/** Stateless helper for the "generate" button of the creation form: nothing is persisted. */
	@Post('seed')
	generateSeed(): { seed: string } {
		return { seed: this.walletService.generateSeed() };
	}

	/** Stateless helper for the KMS form: the plugins of a configured KMS server able to create wallets. */
	@Post('kms/plugins')
	async listKmsPlugins(@Body() body: Record<string, string>) {
		const url = this.kmsService.resolveServerUrl(body.serverUrl);
		const plugins = await this.kmsService.listPlugins(url);
		return plugins.map(plugin => ({
			id: plugin.id,
			name: plugin.name,
			description: plugin.description,
			builtin: plugin.builtin,
			keyCreationParams: plugin.capabilities.find(c => c.method === 'key/create')?.params,
		}));
	}

	/** Stateless helper for the JWK part of the creation form: generates a private JWK, nothing is persisted. */
	@Post('jwk')
	generateJwk(@Body() body: { algorithm?: string }) {
		return this.walletService.generateJwk(body?.algorithm || undefined);
	}

	@Post()
	async create(@Req() req: Request, @Body() body: Record<string, string>, @Res() res: Response) {
		// KMS wallet created by this request: it must be destroyed if the Operator wallet can't be saved,
		// since the KMS returns its API key only once.
		let createdKmsKey: KmsKeyObject | undefined;
		try {
			const endpoints = this.resolveEndpoints(body);
			const privateKey = await this.buildPrivateKeyObject(body);
			if (privateKey.keyType === PrivateKeyObjectType.KMS && privateKey.adminKey) {
				createdKmsKey = privateKey;
			}
			const dto = await validateForm(WalletCreationDto, {
				name: body.name,
				rpcEndpoint: endpoints.rpcEndpoint,
				indexerEndpoint: endpoints.indexerEndpoint,
				allowedEndpointsRegex: emptyToUndefined(body.allowedEndpointsRegex),
				actorPassphrase: body.actorPassphrase,
				privateKey,
			});
			await this.walletService.createWallet(dto);
			return redirectWithFlash(res, WALLETS_PATH, 'Wallet created.', 'success');
		} catch (error) {
			if (createdKmsKey) {
				await this.kmsService.deleteWallet(createdKmsKey).catch(() => undefined);
			}
			// Re-render the form (rather than redirecting) so the user does not lose the
			// pasted key; the secret fields are deliberately not echoed back.
			return res.status(400).render('wallet-form', {
				currentSection: 'wallets',
				user: (req as any).user,
				mode: 'create',
				keyType: [PrivateKeyObjectType.JWK, PrivateKeyObjectType.KMS].includes(body.keyType as PrivateKeyObjectType)
					? body.keyType
					: PrivateKeyObjectType.SEED,
				...this.buildCreationDefaults(body.network),
				flash: getErrorMessage(error, 'Could not create this wallet.'),
				flashType: 'error',
				wallet: undefined,
				form: {
					name: body.name,
					rpcEndpoint: body.rpcEndpoint,
					indexerEndpoint: body.indexerEndpoint,
					allowedEndpointsRegex: body.allowedEndpointsRegex,
				},
			});
		}
	}

	@Get(':id')
	@Render('wallet-details')
	async details(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string): Promise<any> {
		// Explicit selection: neither the encrypted actor passphrase nor any API key value is
		// ever fetched for display.
		const wallet = await this.walletRepository.findOne({
			where: { id },
			select: {
				id: true,
				name: true,
				rpcEndpoint: true,
				indexerEndpoint: true,
				allowedEndpointsRegex: true,
				createdAt: true,
				organizations: { id: true, vbId: true, name: true },
				applications: { id: true, vbId: true, name: true },
				apiKeys: { id: true, name: true, isActive: true, activeUntil: true },
			},
			relations: { organizations: true, applications: true, apiKeys: true },
		});
		if (!wallet) {
			throw new NotFoundException('Wallet not found');
		}
		return {
			currentSection: 'wallets',
			user: (req as any).user,
			flash: req.query?.flash,
			flashType: req.query?.flashType,
			wallet,
			key: await this.walletService.getKeyDetails(id),
		};
	}

	/**
	 * Live on-chain data of the wallet, fetched by the details page after it has loaded so
	 * that a slow or unreachable node never blocks the page itself.
	 */
	@Get(':id/account')
	async account(@Param('id', ParseUUIDPipe) id: string) {
		const wallet = await this.walletRepository.findOne({
			where: { id },
			select: { id: true, rpcEndpoint: true, indexerEndpoint: true },
		});
		if (!wallet) {
			throw new NotFoundException('Wallet not found');
		}
		try {
			return await this.walletBalanceService.getBalances(wallet);
		} catch (error) {
			return { error: getErrorMessage(error, 'The account could not be retrieved from the node.') };
		}
	}

	@Get(':id/edit')
	@Render('wallet-form')
	async editForm(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string): Promise<any> {
		const wallet = await this.walletRepository.findOne({
			where: { id },
			select: { id: true, name: true, rpcEndpoint: true, indexerEndpoint: true, allowedEndpointsRegex: true },
		});
		if (!wallet) {
			throw new NotFoundException('Wallet not found');
		}
		return {
			currentSection: 'wallets',
			user: (req as any).user,
			mode: 'edit',
			wallet,
			flash: req.query?.flash,
			flashType: req.query?.flashType,
		};
	}

	@Post(':id/update')
	async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, string>, @Res() res: Response) {
		try {
			const dto = await validateForm(WalletUpdateDto, {
				name: body.name,
				rpcEndpoint: body.rpcEndpoint,
				indexerEndpoint: body.indexerEndpoint,
				allowedEndpointsRegex: body.allowedEndpointsRegex ?? '',
			});
			await this.walletService.updateWallet(id, dto);
			return redirectWithFlash(res, WALLETS_PATH, 'Wallet updated.', 'success');
		} catch (error) {
			return redirectWithFlash(
				res,
				`${WALLETS_PATH}/${id}/edit`,
				getErrorMessage(error, 'Could not save this wallet.'),
				'error',
			);
		}
	}

	@Post(':id/delete')
	async delete(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
		try {
			await this.walletService.deleteWallet(id);
			return redirectWithFlash(res, WALLETS_PATH, 'Wallet deleted.', 'success');
		} catch (error) {
			return redirectWithFlash(res, WALLETS_PATH, getErrorMessage(error, 'Could not delete this wallet.'), 'error');
		}
	}

	/** Network choices and the generated passphrase shown by the creation form. */
	private buildCreationDefaults(network: string | undefined) {
		return {
			networks: WALLET_NETWORKS,
			network: network === CUSTOM_NETWORK_ID || resolveNetwork(network) ? network : DEFAULT_NETWORK_ID,
			actorPassphrase: this.walletService.generateActorPassphrase(),
			kmsServers: this.kmsService.getServers(),
			// generated up front: the form ignores it when another key type is chosen
			seed: this.walletService.generateSeed(),
			jwkAlgorithms: WalletService.JWK_ALGORITHMS,
			defaultJwkAlgorithm: WalletService.DEFAULT_JWK_ALGORITHM,
		};
	}

	private buildImportDefaults(network: string | undefined) {
		return {
			networks: WALLET_NETWORKS,
			network: network === CUSTOM_NETWORK_ID || resolveNetwork(network) ? network : DEFAULT_NETWORK_ID,
		};
	}

	/**
	 * A preset network always wins over the posted URLs, so a tampered form cannot point a
	 * preset at another node; only the custom network uses what the user typed.
	 */
	private resolveEndpoints(body: Record<string, string>) {
		if (body.network === CUSTOM_NETWORK_ID) {
			return { rpcEndpoint: body.rpcEndpoint, indexerEndpoint: body.indexerEndpoint };
		}
		const preset = resolveNetwork(body.network);
		if (!preset) {
			throw new BadRequestException('Choose a network');
		}
		return { rpcEndpoint: preset.rpcEndpoint, indexerEndpoint: preset.indexerEndpoint };
	}

	/** Turns the flat form fields into the nested private key object (validated by the service). */
	private async buildPrivateKeyObject(body: Record<string, string>): Promise<any> {
		if (body.keyType === PrivateKeyObjectType.KMS) {
			const url = this.kmsService.resolveServerUrl(body.kmsServerUrl);
			if (body.kmsSource === 'existing') {
				if (!body.kmsWalletId?.trim() || !body.kmsApiKey?.trim()) {
					throw new BadRequestException('Enter the id and the API key of the KMS wallet');
				}
				return this.kmsService.importWallet(url, body.kmsWalletId, body.kmsApiKey);
			}
			if (!body.kmsPluginId) {
				throw new BadRequestException('Choose a KMS plugin');
			}
			let params: Record<string, unknown> | undefined;
			if (body.kmsParams?.trim()) {
				try {
					params = JSON.parse(body.kmsParams);
				} catch {
					throw new BadRequestException('The KMS key parameters are not valid JSON');
				}
			}
			return this.kmsService.createWallet(url, {
				pluginId: body.kmsPluginId,
				params,
				label: emptyToUndefined(body.kmsLabel),
			});
		}
		if (body.keyType === PrivateKeyObjectType.JWK) {
			let jwk: unknown;
			try {
				jwk = JSON.parse(body.jwk ?? '');
			} catch {
				throw new BadRequestException('The JWK is not valid JSON');
			}
			return { keyType: PrivateKeyObjectType.JWK, jwk };
		}
		if (body.keyType === PrivateKeyObjectType.SEED) {
			return {
				keyType: PrivateKeyObjectType.SEED,
				schemeId: SignatureSchemeId.SECP256K1,
				seed: (body.seed ?? '').trim(),
			};
		}
		throw new BadRequestException('Choose a key type (seed or JWK)');
	}
}
