import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { In, IsNull, Not } from 'typeorm';
import { AnchorRequestEntity } from '../entities/AnchorRequestEntity';
import { MicroblockEntity } from '../entities/MicroblockEntity';
import { MicroblockUtils } from '../utils/MicroblockUtils';
import { VbUtils } from '../utils/VbUtils';
import { AnchorRequestStatus } from '../utils/AnchorRequestStatus';
import { MicroblockChain, MicroblockOrigin, MicroblockStatus } from '../types/microblock';

const BATCH_SIZE = 200;

const STATUS_OF_ANCHOR_REQUEST: Partial<Record<AnchorRequestStatus, MicroblockStatus>> = {
	[AnchorRequestStatus.ANCHORED]: MicroblockStatus.ANCHORED,
	[AnchorRequestStatus.FAILED]: MicroblockStatus.FAILED,
};

/**
 * Fills the journal with the microblocks of the anchor requests that were published before the
 * journal existed. Their attempts are unknown: they are imported without attempt.
 *
 * Idempotent: an anchor request already in the journal is skipped, so it runs at every start.
 */
@Injectable()
export class MicroblockJournalBackfillService implements OnApplicationBootstrap {
	private readonly logger = new Logger(MicroblockJournalBackfillService.name);

	async onApplicationBootstrap() {
		try {
			const imported = await this.backfill();
			if (imported > 0) this.logger.log(`${imported} microblock(s) of existing anchor requests added to the journal`);
		} catch (error) {
			this.logger.error(`Cannot fill the microblock journal: ${error instanceof Error ? error.message : error}`);
		}
	}

	/** @returns The number of microblocks added. */
	async backfill(): Promise<number> {
		let imported = 0;
		for (let offset = 0; ; offset += BATCH_SIZE) {
			const requests = await AnchorRequestEntity.find({
				where: { submittedMicroblockHash: Not(IsNull()) },
				relations: { application: { wallet: true, organization: true } },
				order: { createdAt: 'ASC', anchorRequestId: 'ASC' },
				skip: offset,
				take: BATCH_SIZE,
			});
			if (requests.length === 0) break;
			const known = new Set((await MicroblockEntity.find({
				where: { anchorRequestId: In(requests.map(request => request.anchorRequestId)) },
				select: { anchorRequestId: true },
			})).map(microblock => microblock.anchorRequestId));
			for (const request of requests) {
				if (known.has(request.anchorRequestId)) continue;
				if (await this.importRequest(request)) imported++;
			}
			if (requests.length < BATCH_SIZE) break;
		}
		return imported;
	}

	private async importRequest(request: AnchorRequestEntity): Promise<boolean> {
		const application = request.application;
		const hash = request.submittedMicroblockHash;
		if (!hash || !request.virtualBlockchainId || request.submittedMicroblockHeight == null) return false;
		// the same microblock may already be journaled by the publication itself, without its link
		const walletId = application?.wallet?.id;
		const existing = walletId ? await MicroblockEntity.findOneBy({ walletId, hash }) : null;
		if (existing) {
			if (!existing.anchorRequestId) await MicroblockEntity.update(existing.id, { anchorRequestId: request.anchorRequestId });
			return false;
		}

		const microblock = Object.assign(new MicroblockEntity(), {
			hash,
			vbId: VbUtils.normalizeVbId(request.virtualBlockchainId),
			chain: MicroblockChain.APPLICATION_LEDGER,
			height: request.submittedMicroblockHeight,
			origin: MicroblockOrigin.ANCHOR_REQUEST,
			status: STATUS_OF_ANCHOR_REQUEST[request.status] ?? MicroblockStatus.SUBMITTED,
			walletId: application?.wallet?.id ?? null,
			organizationId: application?.organization?.id ?? null,
			applicationId: application?.id ?? null,
			anchorRequestId: request.anchorRequestId,
			attemptCount: 0,
			submittedAt: request.submittedAt ? new Date(Number(request.submittedAt)) : null,
			previousHash: null,
		});
		if (request.status === AnchorRequestStatus.ANCHORED) microblock.anchoredAt = microblock.submittedAt;
		if (request.status === AnchorRequestStatus.FAILED) microblock.lastError = 'Not found in the indexer: failed before the journal existed';
		if (request.submittedMicroblock) {
			try {
				const decoded = MicroblockUtils.decodeMicroblock(request.submittedMicroblock);
				microblock.content = request.submittedMicroblock;
				microblock.size = request.submittedMicroblock.length / 2;
				microblock.gas = decoded.getGas();
				microblock.gasPriceAtomics = decoded.getGasPrice().getAmountAsAtomic();
				microblock.feesAtomics = decoded.getFees().getAmountAsAtomic();
				if (!decoded.isGenesisMicroblock()) microblock.previousHash = decoded.getPreviousHash().encode();
			} catch (error) {
				this.logger.warn(`Cannot read the microblock of anchor request ${request.anchorRequestId}: ${error instanceof Error ? error.message : error}`);
			}
		}
		await microblock.save();
		return true;
	}
}
