import { Injectable, NotFoundException } from '@nestjs/common';
import { Between, FindOptionsSelect, FindOptionsWhere, In, MoreThanOrEqual, Raw } from 'typeorm';
import { MicroblockEntity } from '../entities/MicroblockEntity';
import { MicroblockAttemptEntity } from '../entities/MicroblockAttemptEntity';
import { AttemptOutcome, MicroblockChain, MicroblockStatus } from '../types/microblock';

const DAY_MS = 24 * 3600 * 1000;
const HISTOGRAM_DAYS = 14;
const TOP_ERRORS = 5;
const MAX_PAGE_SIZE = 200;

export interface MicroblockFilters {
	status?: MicroblockStatus;
	chain?: MicroblockChain;
	walletId?: string;
	organizationId?: string;
	applicationId?: string;
	vbId?: string;
	/** A part of the hash. */
	hash?: string;
	anchorRequestId?: string;
	from?: Date;
	to?: Date;
}

export interface MicroblockPage {
	items: MicroblockEntity[];
	total: number;
	page: number;
	pageSize: number;
	pageCount: number;
}

export interface MicroblockStats {
	total: number;
	byStatus: Record<MicroblockStatus, number>;
	byChain: { chain: MicroblockChain; total: number; failed: number }[];
	last24h: { published: number; failed: number };
	last7d: { published: number; failed: number };
	/** Share of the microblocks sent in the last 7 days that the node accepted, null when none was sent. */
	successRate7d: number | null;
	/** Mean number of attempts of the microblocks that were tried. */
	meanAttempts: number | null;
	/** Age in seconds of the oldest microblock that is neither anchored, failed nor abandoned. */
	oldestOpenAgeSeconds: number | null;
	gas: number;
	feesAtomics: number;
	/** Microblocks per day over the last days, oldest first. */
	perDay: { day: string; anchored: number; submitted: number; failed: number; total: number }[];
	topErrors: { message: string; count: number }[];
}

/** Reads of the microblock journal for the administration console. */
@Injectable()
export class MicroblockQueryService {
	async list(filters: MicroblockFilters, page = 1, pageSize = 50): Promise<MicroblockPage> {
		const size = Math.min(Math.max(1, Math.floor(pageSize) || 50), MAX_PAGE_SIZE);
		const requested = Math.max(1, Math.floor(page) || 1);
		const where = toWhere(filters);
		const total = await MicroblockEntity.countBy(where);
		const pageCount = Math.max(1, Math.ceil(total / size));
		const current = Math.min(requested, pageCount);
		const items = await MicroblockEntity.find({
			where,
			select: withoutContent(),
			relations: { wallet: true, organization: true, application: true },
			order: { createdAt: 'DESC', height: 'DESC' },
			skip: (current - 1) * size,
			take: size,
		});
		return { items, total, page: current, pageSize: size, pageCount };
	}

	async get(id: string): Promise<{ microblock: MicroblockEntity; attempts: MicroblockAttemptEntity[] }> {
		const microblock = await MicroblockEntity.findOne({
			where: { id },
			select: withoutContent(),
			relations: { wallet: true, organization: true, application: true },
		});
		if (!microblock) throw new NotFoundException('Microblock not found');
		const attempts = await MicroblockAttemptEntity.find({ where: { microblockId: id }, order: { number: 'DESC' } });
		return { microblock, attempts };
	}

	/** Microblocks that share the virtual blockchain of one, by height. */
	async siblings(microblock: MicroblockEntity): Promise<MicroblockEntity[]> {
		return MicroblockEntity.find({
			where: { vbId: microblock.vbId },
			select: { id: true, hash: true, height: true, status: true } as any,
			order: { height: 'ASC', createdAt: 'ASC' },
			take: 100,
		});
	}

	async stats(now = new Date()): Promise<MicroblockStats> {
		const since24h = new Date(now.getTime() - DAY_MS);
		const since7d = new Date(now.getTime() - 7 * DAY_MS);
		const sinceHistogram = startOfDay(new Date(now.getTime() - (HISTOGRAM_DAYS - 1) * DAY_MS));
		const since30d = new Date(now.getTime() - 30 * DAY_MS);

		const grouped = await MicroblockEntity.createQueryBuilder('m')
			.select('m.status', 'status')
			.addSelect('m.chain', 'chain')
			.addSelect('COUNT(*)', 'count')
			.addSelect('SUM(m.gas)', 'gas')
			.addSelect('SUM(m.feesAtomics)', 'fees')
			.addSelect('SUM(m.attemptCount)', 'attempts')
			.addSelect('SUM(CASE WHEN m.attemptCount > 0 THEN 1 ELSE 0 END)', 'tried')
			.groupBy('m.status')
			.addGroupBy('m.chain')
			.getRawMany<{ status: MicroblockStatus; chain: MicroblockChain; count: string; gas: string | null; fees: string | null; attempts: string | null; tried: string | null }>();

		const byStatus = Object.fromEntries(Object.values(MicroblockStatus).map(status => [status, 0])) as Record<MicroblockStatus, number>;
		const chains = new Map<MicroblockChain, { total: number; failed: number }>(Object.values(MicroblockChain).map(chain => [chain, { total: 0, failed: 0 }]));
		let total = 0, gas = 0, fees = 0, attempts = 0, tried = 0;
		for (const row of grouped) {
			const count = Number(row.count);
			total += count;
			byStatus[row.status] = (byStatus[row.status] ?? 0) + count;
			const chain = chains.get(row.chain) ?? { total: 0, failed: 0 };
			chain.total += count;
			if (row.status === MicroblockStatus.FAILED) chain.failed += count;
			chains.set(row.chain, chain);
			gas += Number(row.gas ?? 0);
			fees += Number(row.fees ?? 0);
			attempts += Number(row.attempts ?? 0);
			tried += Number(row.tried ?? 0);
		}

		const window = async (since: Date) => {
			const attemptsInWindow = await MicroblockAttemptEntity.createQueryBuilder('a')
				.select('a.outcome', 'outcome')
				.addSelect('COUNT(*)', 'count')
				.where('a.finishedAt >= :since', { since })
				.groupBy('a.outcome')
				.getRawMany<{ outcome: AttemptOutcome | null; count: string }>();
			const count = (outcome: AttemptOutcome) => Number(attemptsInWindow.find(row => row.outcome === outcome)?.count ?? 0);
			return { published: count(AttemptOutcome.SUBMITTED), failed: count(AttemptOutcome.FAILED) };
		};
		const [last24h, last7d] = await Promise.all([window(since24h), window(since7d)]);
		const sent7d = last7d.published + last7d.failed;

		const oldestOpen = await MicroblockEntity.findOne({
			where: { status: In([MicroblockStatus.PENDING, MicroblockStatus.SUBMITTING, MicroblockStatus.SUBMITTED]) },
			select: { id: true, createdAt: true },
			order: { createdAt: 'ASC' },
		});

		const recent = await MicroblockEntity.find({
			where: { createdAt: MoreThanOrEqual(sinceHistogram) },
			select: { id: true, status: true, createdAt: true },
		});
		const perDay = Array.from({ length: HISTOGRAM_DAYS }, (_, index) => ({
			day: dayKey(new Date(sinceHistogram.getTime() + index * DAY_MS)),
			anchored: 0, submitted: 0, failed: 0, total: 0,
		}));
		for (const microblock of recent) {
			const bucket = perDay.find(entry => entry.day === dayKey(new Date(microblock.createdAt)));
			if (!bucket) continue;
			bucket.total++;
			if (microblock.status === MicroblockStatus.ANCHORED) bucket.anchored++;
			else if (microblock.status === MicroblockStatus.FAILED) bucket.failed++;
			else bucket.submitted++;
		}

		const errors = await MicroblockEntity.createQueryBuilder('m')
			.select('m.lastError', 'message')
			.addSelect('COUNT(*)', 'count')
			.where('m.status = :status', { status: MicroblockStatus.FAILED })
			.andWhere('m.lastError IS NOT NULL')
			.andWhere('m.updatedAt >= :since', { since: since30d })
			.groupBy('m.lastError')
			.orderBy('COUNT(*)', 'DESC')
			.limit(TOP_ERRORS)
			.getRawMany<{ message: string; count: string }>();

		return {
			total,
			byStatus,
			byChain: [...chains].map(([chain, value]) => ({ chain, ...value })),
			last24h,
			last7d,
			successRate7d: sent7d > 0 ? last7d.published / sent7d : null,
			meanAttempts: tried > 0 ? attempts / tried : null,
			oldestOpenAgeSeconds: oldestOpen ? Math.max(0, Math.round((now.getTime() - new Date(oldestOpen.createdAt).getTime()) / 1000)) : null,
			gas,
			feesAtomics: fees,
			perDay,
			topErrors: errors.map(row => ({ message: row.message, count: Number(row.count) })),
		};
	}
}

function toWhere(filters: MicroblockFilters): FindOptionsWhere<MicroblockEntity> {
	const where: FindOptionsWhere<MicroblockEntity> = {};
	if (filters.status) where.status = filters.status;
	if (filters.chain) where.chain = filters.chain;
	if (filters.walletId) where.walletId = filters.walletId;
	if (filters.organizationId) where.organizationId = filters.organizationId;
	if (filters.applicationId) where.applicationId = filters.applicationId;
	if (filters.anchorRequestId) where.anchorRequestId = filters.anchorRequestId;
	if (filters.vbId) where.vbId = filters.vbId.trim().toUpperCase();
	if (filters.hash) {
		where.hash = Raw(alias => `LOWER(${alias}) LIKE :pattern ESCAPE '!'`, { pattern: `%${escapeLike(filters.hash!.trim().toLowerCase())}%` });
	}
	if (filters.from && filters.to) where.createdAt = Between(filters.from, filters.to);
	else if (filters.from) where.createdAt = MoreThanOrEqual(filters.from);
	else if (filters.to) where.createdAt = Between(new Date(0), filters.to);
	return where;
}

function escapeLike(text: string): string {
	return text.replace(/[!%_]/g, character => `!${character}`);
}

function startOfDay(date: Date): Date {
	return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function dayKey(date: Date): string {
	return date.toISOString().slice(0, 10);
}

/** Every column but the content (encrypted and heavy), which the administration console does not show. */
function withoutContent(): FindOptionsSelect<MicroblockEntity> {
	return Object.fromEntries(
		MicroblockEntity.getRepository().metadata.columns
			.filter(column => column.propertyName !== 'content')
			.map(column => [column.propertyName, true]),
	) as FindOptionsSelect<MicroblockEntity>;
}
