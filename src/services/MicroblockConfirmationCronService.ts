import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { In, IsNull } from 'typeorm';
import { IndexerService } from '../indexer/IndexerService';
import { OperatorConfigService } from '../config/services/operator-config.service';
import { MicroblockEntity } from '../entities/MicroblockEntity';
import { MicroblockAttemptEntity } from '../entities/MicroblockAttemptEntity';
import { AttemptErrorKind, AttemptOutcome, MicroblockStatus } from '../types/microblock';

const JOB_NAME = 'microblock-confirmation';

/**
 * Periodically asks the indexer whether the microblocks the operator sent are on chain:
 * found -> ANCHORED; not found after the configured delay -> FAILED; otherwise left untouched.
 *
 * It also settles the microblocks whose publication was interrupted (the process stopped
 * between the sending and its record): they are looked up by hash like the others.
 *
 * It uses the schedule and the delay of the anchor requests.
 */
@Injectable()
export class MicroblockConfirmationCronService implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger(MicroblockConfirmationCronService.name);
	private running = false;

	constructor(
		private readonly indexerService: IndexerService,
		private readonly config: OperatorConfigService,
		private readonly schedulerRegistry: SchedulerRegistry,
	) {}

	onModuleInit() {
		const { checkCronExpression } = this.config.getAnchoringConfig();
		const job = new CronJob(checkCronExpression, () => this.confirm());
		this.schedulerRegistry.addCronJob(JOB_NAME, job);
		job.start();
		this.logger.log(`Confirming the microblocks sent with schedule "${checkCronExpression}"`);
	}

	onModuleDestroy() {
		if (this.schedulerRegistry.doesExist('cron', JOB_NAME)) {
			this.schedulerRegistry.deleteCronJob(JOB_NAME);
		}
	}

	async confirm(): Promise<void> {
		if (this.running) return;
		this.running = true;
		try {
			const open = await MicroblockEntity.find({
				where: { status: In([MicroblockStatus.SUBMITTING, MicroblockStatus.SUBMITTED]) },
				relations: { wallet: true },
			});
			for (const microblock of open) {
				try {
					await this.resolve(microblock);
				} catch (error) {
					this.logger.warn(`Cannot confirm microblock ${microblock.hash}: ${error instanceof Error ? error.message : error}`);
				}
			}
		} catch (error) {
			this.logger.error(`Cannot list the microblocks to confirm: ${error instanceof Error ? error.message : error}`);
		} finally {
			this.running = false;
		}
	}

	private async resolve(microblock: MicroblockEntity) {
		if (!microblock.wallet) return;
		const onChain = await this.indexerService.for(microblock.wallet).findMicroblockByHash(microblock.hash);
		if (onChain) {
			await MicroblockEntity.update(microblock.id, {
				status: MicroblockStatus.ANCHORED,
				anchoredAt: new Date(),
				blockHeight: onChain.blockHeight,
				lastError: null,
			});
			return;
		}
		const { submittedTimeoutSeconds } = this.config.getAnchoringConfig();
		const since = (microblock.status === MicroblockStatus.SUBMITTED ? microblock.submittedAt : microblock.lastAttemptAt) ?? microblock.createdAt;
		if (Date.now() - new Date(since).getTime() > submittedTimeoutSeconds * 1000) {
			const reason = microblock.status === MicroblockStatus.SUBMITTED
				? `Not found in the indexer ${submittedTimeoutSeconds}s after its submission`
				: 'The publication was interrupted before its outcome was recorded';
			await MicroblockEntity.update(microblock.id, { status: MicroblockStatus.FAILED, lastError: reason });
			if (microblock.status === MicroblockStatus.SUBMITTING) {
				// the attempt that was running when the process stopped
				await MicroblockAttemptEntity.update(
					{ microblockId: microblock.id, finishedAt: IsNull() },
					{ finishedAt: new Date(), outcome: AttemptOutcome.FAILED, errorKind: AttemptErrorKind.TRANSIENT, errorMessage: reason },
				);
			}
			this.logger.warn(`Microblock ${microblock.hash} failed: ${reason}`);
		}
	}
}
