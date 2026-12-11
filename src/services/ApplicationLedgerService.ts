import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AnchorRequestEntity } from '../entities/AnchorRequestEntity';

export interface ApplicationLedgerSummary {
	virtualBlockchainId: string;
	anchorRequestCount: number;
	lastActivity: Date | string;
	application?: { id: string; name: string };
}

export interface ApplicationLedgerPage {
	ledgers: ApplicationLedgerSummary[];
	total: number;
	page: number;
	pageSize: number;
	pageCount: number;
}

/**
 * The operator does not store application ledgers as such: they are known through the anchor
 * requests that were made on them, grouped by `virtualBlockchainId`. Anchor requests that never
 * reached a ledger (no `virtualBlockchainId` yet) do not belong to any ledger.
 */
@Injectable()
export class ApplicationLedgerService {
	constructor(
		@InjectRepository(AnchorRequestEntity)
		private readonly anchorRequestRepository: Repository<AnchorRequestEntity>,
	) {}

	async list(page: number, pageSize: number): Promise<ApplicationLedgerPage> {
		const base = () =>
			this.anchorRequestRepository
				.createQueryBuilder('ar')
				.where('ar.virtualBlockchainId IS NOT NULL');

		const { total } = await base().select('COUNT(DISTINCT ar.virtualBlockchainId)', 'total').getRawOne();
		const pageCount = Math.max(1, Math.ceil(Number(total) / pageSize));
		const currentPage = Math.min(Math.max(1, page), pageCount);

		const groups: { virtualBlockchainId: string; anchorRequestCount: string; lastActivity: Date | string }[] =
			await base()
				.select('ar.virtualBlockchainId', 'virtualBlockchainId')
				.addSelect('COUNT(*)', 'anchorRequestCount')
				.addSelect('MAX(ar.createdAt)', 'lastActivity')
				.groupBy('ar.virtualBlockchainId')
				.orderBy('MAX(ar.createdAt)', 'DESC')
				.addOrderBy('ar.virtualBlockchainId', 'ASC')
				.offset((currentPage - 1) * pageSize)
				.limit(pageSize)
				.getRawMany();

		const ledgers: ApplicationLedgerSummary[] = [];
		for (const group of groups) {
			const sample = await this.anchorRequestRepository.findOne({
				where: { virtualBlockchainId: group.virtualBlockchainId },
				select: { anchorRequestId: true, application: { id: true, name: true } },
				relations: { application: true },
			});
			ledgers.push({
				virtualBlockchainId: group.virtualBlockchainId,
				anchorRequestCount: Number(group.anchorRequestCount),
				lastActivity: group.lastActivity,
				application: sample?.application ? { id: sample.application.id, name: sample.application.name } : undefined,
			});
		}
		return { ledgers, total: Number(total), page: currentPage, pageSize, pageCount };
	}

	/** @throws NotFoundException If no anchor request refers to this ledger. */
	async get(virtualBlockchainId: string) {
		const anchorRequests = await this.anchorRequestRepository.find({
			where: { virtualBlockchainId },
			// The received request (user data) and the microblocks are not needed to describe a ledger.
			select: {
				anchorRequestId: true,
				status: true,
				createdAt: true,
				submittedAt: true,
				submittedMicroblockHeight: true,
				submittedMicroblockHash: true,
				virtualBlockchainExpiration: true,
				application: { id: true, name: true, vbId: true, wallet: { id: true, name: true }, organization: { id: true, name: true } },
			},
			relations: { application: { wallet: true, organization: true } },
			order: { createdAt: 'DESC' },
		});
		if (anchorRequests.length === 0) {
			throw new NotFoundException('Application ledger not found');
		}
		const statusCounts: Record<string, number> = {};
		for (const request of anchorRequests) {
			statusCounts[request.status] = (statusCounts[request.status] ?? 0) + 1;
		}
		return {
			virtualBlockchainId,
			application: anchorRequests[0].application,
			anchorRequests,
			statusCounts: Object.entries(statusCounts).map(([status, count]) => ({ status, count })),
		};
	}

	/**
	 * Forgets a ledger by deleting the anchor requests that refer to it. Only the local history
	 * is removed: the ledger itself stays on-chain.
	 * @returns The number of deleted anchor requests.
	 */
	async delete(virtualBlockchainId: string): Promise<number> {
		const { affected } = await this.anchorRequestRepository.delete({ virtualBlockchainId });
		if (!affected) {
			throw new NotFoundException('Application ledger not found');
		}
		return affected;
	}
}
