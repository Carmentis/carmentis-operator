import { X509Certificate } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
	ApplicationDescriptionSection,
	CMTSToken,
	Hash,
	JsonObject,
	Microblock,
	OrganizationDescriptionSection,
	SectionType,
} from '@cmts-dev/carmentis-sdk-core';
import { OrganizationEntity } from '../entities/OrganizationEntity';
import { ApplicationEntity } from '../entities/ApplicationEntity';
import { WalletEntity } from '../entities/WalletEntity';
import { WalletService } from './WalletService';
import { VbUtils } from '../utils/VbUtils';
import { MicroblockJournalService } from './MicroblockJournalService';
import { AttemptTrigger, MicroblockChain, MicroblockOrigin } from '../types/microblock';

/** What the journal needs to know about a microblock to publish. `vbId` is undefined for a genesis microblock. */
interface PublicationTarget {
	wallet: WalletEntity;
	chain: MicroblockChain;
	origin: MicroblockOrigin;
	trigger: AttemptTrigger;
	vbId?: Hash;
	organizationId?: string;
	applicationId?: string;
}

/** Same price as the one used when publishing from Carmentis Desk. */
const PUBLICATION_GAS_PRICE = CMTSToken.createMilliToken(1);

/**
 * Publishes organizations and applications of the local registry on-chain, creating their
 * virtual blockchain the first time and appending a new description microblock afterwards.
 *
 * Publishing requires the wallet to be attached to an on-chain account, which pays the fees.
 */
@Injectable()
export class OnChainPublicationService {
	private readonly logger = new Logger(OnChainPublicationService.name);

	/** Guards against two concurrent publications of the same object (which would create two virtual blockchains). */
	private readonly inProgress = new Set<string>();

	constructor(
		@InjectRepository(OrganizationEntity)
		private readonly organizationRepository: Repository<OrganizationEntity>,
		@InjectRepository(ApplicationEntity)
		private readonly applicationRepository: Repository<ApplicationEntity>,
		private readonly walletService: WalletService,
		private readonly journal: MicroblockJournalService,
	) {}

	async publishOrganization(organizationId: string): Promise<OrganizationEntity> {
		return this.exclusively(`organization:${organizationId}`, async () => {
			const organization = await this.organizationRepository.findOne({
				where: { id: organizationId },
				relations: { wallet: true },
			});
			if (!organization) throw new NotFoundException('Organization not found');

			const { provider, sk, accountId } = await this.getPublisher(organization.wallet);
			const description: OrganizationDescriptionSection = {
				type: SectionType.ORG_DESCRIPTION,
				name: organization.name,
				city: organization.city,
				countryCode: organization.countryCode,
				website: organization.website,
			};

			if (organization.vbId) {
				const organizationVb = await provider.loadOrganizationVirtualBlockchain(Hash.fromHex(organization.vbId));
				const mb = await organizationVb.createMicroblock();
				mb.addSection(description);
				await this.sealAndPublish(provider, mb, sk, accountId, {
					wallet: organization.wallet,
					chain: MicroblockChain.ORGANIZATION,
					origin: MicroblockOrigin.ORGANIZATION_PUBLICATION,
					trigger: AttemptTrigger.ADMIN,
					vbId: Hash.fromHex(organization.vbId),
					organizationId: organization.id,
				});
				return organization;
			}

			const mb = Microblock.createGenesisOrganizationMicroblock();
			mb.addSections([{ type: SectionType.ORG_CREATION, accountId: accountId.toBytes() }, description]);
			const hash = await this.sealAndPublish(provider, mb, sk, accountId, {
				wallet: organization.wallet,
				chain: MicroblockChain.ORGANIZATION,
				origin: MicroblockOrigin.ORGANIZATION_PUBLICATION,
				trigger: AttemptTrigger.ADMIN,
				organizationId: organization.id,
			});

			// persisted right away: from here on the organization exists on-chain
			organization.vbId = VbUtils.normalizeVbId(hash.encode());
			await this.organizationRepository.save(organization);
			await this.awaitAnchoring(provider, hash);
			return organization;
		});
	}

	async publishApplication(applicationId: string): Promise<ApplicationEntity> {
		return this.exclusively(`application:${applicationId}`, async () => {
			const application = await this.applicationRepository.findOne({
				where: { id: applicationId },
				relations: { wallet: true, organization: true },
			});
			if (!application) throw new NotFoundException('Application not found');
			if (!application.organization.vbId) {
				throw new ConflictException(
					`The organization "${application.organization.name}" must be published before its applications`,
				);
			}

			const { provider, sk, accountId } = await this.getPublisher(application.wallet);
			const organizationVbId = Hash.fromHex(application.organization.vbId);
			if (!(await provider.getVirtualBlockchainStatus(organizationVbId.toBytes()))) {
				throw new ConflictException(
					`The organization "${application.organization.name}" is not anchored on-chain yet: retry in a few seconds`,
				);
			}

			const description: ApplicationDescriptionSection = {
				type: SectionType.APP_DESCRIPTION,
				name: application.name,
				description: application.description,
				homepageUrl: application.homepageUrl,
				logoUrl: application.logoUrl,
			};

			if (application.vbId) {
				const applicationVb = await provider.loadApplicationVirtualBlockchain(Hash.fromHex(application.vbId));
				const mb = await applicationVb.createMicroblock();
				mb.addSection(description);
				await this.sealAndPublish(provider, mb, sk, accountId, {
					wallet: application.wallet,
					chain: MicroblockChain.APPLICATION,
					origin: MicroblockOrigin.APPLICATION_PUBLICATION,
					trigger: AttemptTrigger.ADMIN,
					vbId: Hash.fromHex(application.vbId),
					organizationId: application.organization.id,
					applicationId: application.id,
				});
				return application;
			}

			const mb = Microblock.createGenesisApplicationMicroblock();
			mb.addSections([{ type: SectionType.APP_CREATION, organizationId: organizationVbId.toBytes() }, description]);
			const hash = await this.sealAndPublish(provider, mb, sk, accountId, {
				wallet: application.wallet,
				chain: MicroblockChain.APPLICATION,
				origin: MicroblockOrigin.APPLICATION_PUBLICATION,
				trigger: AttemptTrigger.ADMIN,
				organizationId: application.organization.id,
				applicationId: application.id,
			});

			application.vbId = VbUtils.normalizeVbId(hash.encode());
			await this.applicationRepository.save(application);
			await this.awaitAnchoring(provider, hash);
			return application;
		});
	}

	/**
	 * Publishes a custom JSON section on the virtual blockchain of an organization owned by the wallet.
	 *
	 * @throws NotFoundException If the organization is unknown or not owned by the wallet.
	 */
	async publishCustomSection(
		wallet: WalletEntity,
		organizationVbId: string,
		json: JsonObject,
	): Promise<{ microblockHash: string; height: number }> {
		const vbId = VbUtils.normalizeVbId(organizationVbId);
		return this.exclusively(`organization-custom:${vbId}`, async () => {
			const organization = await this.organizationRepository.findOne({
				where: { vbId, wallet: { id: wallet.id } },
			});
			if (!organization) throw new NotFoundException('Organization not found for this wallet');

			const { provider, sk, accountId } = await this.getPublisher(wallet);
			const organizationVb = await provider.loadOrganizationVirtualBlockchain(Hash.fromHex(vbId));
			const mb = await organizationVb.createMicroblock();
			// `type` comes last so that the payload cannot override the section type
			mb.addSection({ ...json, type: SectionType.CUSTOM });
			const hash = await this.sealAndPublish(provider, mb, sk, accountId, {
				wallet,
				chain: MicroblockChain.ORGANIZATION,
				origin: MicroblockOrigin.CUSTOM_SECTION,
				trigger: AttemptTrigger.API,
				vbId: Hash.fromHex(vbId),
				organizationId: organization.id,
			});
			return { microblockHash: hash.encode(), height: mb.getHeight() };
		});
	}

	/**
	 * Publishes an X.509 certificate (PEM) on the virtual blockchain of an organization owned by the wallet,
	 * as the custom section `{ __certificate__: { type: 'PEM', content } }`.
	 *
	 * @throws BadRequestException If the content is not a valid PEM X.509 certificate.
	 */
	async publishCertificate(
		wallet: WalletEntity,
		organizationVbId: string,
		pemCertificate: string,
	): Promise<{ microblockHash: string; height: number }> {
		try {
			new X509Certificate(pemCertificate);
		} catch (error) {
			throw new BadRequestException(`The certificate is not a valid PEM X.509 certificate: ${error instanceof Error ? error.message : error}`);
		}
		return this.publishCustomSection(wallet, organizationVbId, {
			__certificate__: { type: 'PEM', pem: pemCertificate },
		});
	}

	/** @throws ConflictException If the wallet is not attached to an on-chain account. */
	private async getPublisher(wallet: WalletEntity) {
		const status = await this.walletService.getAccountStatus(wallet);
		if (!status.attached) {
			throw new ConflictException(
				`The wallet "${wallet.name}" is not attached to an on-chain account: publishing is not available`,
			);
		}
		return {
			provider: wallet.getProvider(),
			sk: await this.walletService.getPrivateKeyOfWallet(wallet.id),
			accountId: Hash.fromHex(status.accountId),
		};
	}

	private async sealAndPublish(
		provider: ReturnType<WalletEntity['getProvider']>,
		mb: Microblock,
		sk: Awaited<ReturnType<WalletService['getPrivateKeyOfWallet']>>,
		accountId: Hash,
		target: PublicationTarget,
	): Promise<Hash> {
		mb.setGasPrice(PUBLICATION_GAS_PRICE);
		await mb.setGasAndSeal(provider, sk, { feesPayerAccount: accountId.toBytes() });
		const { vbId, ...context } = target;
		return this.journal.publish(provider, mb, { ...context, vbId: vbId ?? mb.getHash() });
	}

	/** The object is already published at this point: a slow anchoring must not turn into a failure. */
	private async awaitAnchoring(provider: ReturnType<WalletEntity['getProvider']>, hash: Hash) {
		try {
			await provider.awaitMicroblockAnchoring(hash.toBytes());
		} catch (error) {
			this.logger.warn(`Could not confirm the anchoring of microblock ${hash.encode()}: ${error}`);
		}
	}

	private async exclusively<T>(key: string, task: () => Promise<T>): Promise<T> {
		if (this.inProgress.has(key)) {
			throw new ConflictException('A publication of this object is already in progress');
		}
		this.inProgress.add(key);
		try {
			return await task();
		} finally {
			this.inProgress.delete(key);
		}
	}
}
