import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { OperatorConfigService } from '../../config/services/operator-config.service';
import { Oid4vciOfferService } from './Oid4vciOfferService';
import { Oid4vpPresentationService } from '../oid4vp/Oid4vpPresentationService';

const JOB_NAME = 'oid4vci-cleanup';

/**
 * Periodically marks expired credential offers, purges their pending claims and deletes expired nonces;
 * marks the presentation requests nobody answered as expired, and drops their decryption keys.
 */
@Injectable()
export class Oid4vciCleanupService implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger(Oid4vciCleanupService.name);
	private running = false;

	constructor(
		private readonly offerService: Oid4vciOfferService,
		private readonly presentationService: Oid4vpPresentationService,
		private readonly config: OperatorConfigService,
		private readonly schedulerRegistry: SchedulerRegistry,
	) {}

	onModuleInit() {
		const { cleanupCronExpression } = this.config.getOid4vciConfig();
		const job = new CronJob(cleanupCronExpression, () => this.cleanup());
		this.schedulerRegistry.addCronJob(JOB_NAME, job);
		job.start();
	}

	onModuleDestroy() {
		if (this.schedulerRegistry.doesExist('cron', JOB_NAME)) {
			this.schedulerRegistry.deleteCronJob(JOB_NAME);
		}
	}

	async cleanup() {
		if (this.running) return;
		this.running = true;
		try {
			await this.offerService.purgeExpired();
			await this.presentationService.expireOverdue();
		} catch (e) {
			this.logger.error(`OID4VCI cleanup failed: ${e instanceof Error ? e.message : e}`);
		} finally {
			this.running = false;
		}
	}
}
