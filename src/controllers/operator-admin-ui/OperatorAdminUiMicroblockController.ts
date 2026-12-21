import { Controller, Get, Param, ParseUUIDPipe, Query, Render, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CMTSToken } from '@cmts-dev/carmentis-sdk-core';
import { MicroblockFilters, MicroblockQueryService } from '../../services/MicroblockQueryService';
import { MicroblockEntity } from '../../entities/MicroblockEntity';
import { WalletEntity } from '../../entities/WalletEntity';
import { OrganizationEntity } from '../../entities/OrganizationEntity';
import { ApplicationEntity } from '../../entities/ApplicationEntity';
import { MicroblockChain, MicroblockOrigin, MicroblockStatus } from '../../types/microblock';
import { OPERATOR_ADMIN_UI_PREFIX } from './OperatorAdminUiController';

const MICROBLOCKS_PATH = `${OPERATOR_ADMIN_UI_PREFIX}/microblocks`;
const PAGE_SIZE = 25;
const FILTER_NAMES = ['status', 'chain', 'walletId', 'organizationId', 'applicationId', 'vbId', 'hash', 'from', 'to'] as const;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VB_ID_PATTERN = /^[0-9a-fA-F]{1,128}$/;

export const CHAIN_LABELS: Record<MicroblockChain, string> = {
	[MicroblockChain.ACCOUNT]: 'Account',
	[MicroblockChain.ORGANIZATION]: 'Organization',
	[MicroblockChain.APPLICATION]: 'Application',
	[MicroblockChain.APPLICATION_LEDGER]: 'Application ledger',
};

const ORIGIN_LABELS: Record<MicroblockOrigin, string> = {
	[MicroblockOrigin.ORGANIZATION_PUBLICATION]: 'Organization publication',
	[MicroblockOrigin.APPLICATION_PUBLICATION]: 'Application publication',
	[MicroblockOrigin.CUSTOM_SECTION]: 'Custom section',
	[MicroblockOrigin.ANCHOR_REQUEST]: 'Anchor request',
};

const STATUS_LABELS: Record<MicroblockStatus, string> = {
	[MicroblockStatus.PENDING]: 'Pending',
	[MicroblockStatus.SUBMITTING]: 'Sending',
	[MicroblockStatus.SUBMITTED]: 'Submitted',
	[MicroblockStatus.ANCHORED]: 'Anchored',
	[MicroblockStatus.FAILED]: 'Failed',
	[MicroblockStatus.ABANDONED]: 'Abandoned',
};

/** Journal of the microblocks published from this operator: statistics, history and attempts. */
@Controller(MICROBLOCKS_PATH)
export class OperatorAdminUiMicroblockController {
	constructor(private readonly queries: MicroblockQueryService) {}

	@Get()
	@Render('microblocks')
	async list(@Req() req: Request, @Query() query: Record<string, string>): Promise<any> {
		const filters = parseFilters(query);
		const page = Number.parseInt(query.page ?? '1', 10);
		const [stats, result, wallets, organizations, applications] = await Promise.all([
			this.queries.stats(),
			this.queries.list(filters, Number.isNaN(page) ? 1 : page, PAGE_SIZE),
			WalletEntity.find({ select: { id: true, name: true }, order: { name: 'ASC' } }),
			OrganizationEntity.find({ select: { id: true, name: true }, order: { name: 'ASC' } }),
			ApplicationEntity.find({ select: { id: true, name: true }, order: { name: 'ASC' } }),
		]);

		const filterQuery = new URLSearchParams();
		for (const name of FILTER_NAMES) {
			const value = query[name];
			if (value && isValidFilter(name, value)) filterQuery.set(name, value);
		}
		const baseQuery = filterQuery.toString();
		const link = (target: number) => `${MICROBLOCKS_PATH}?${baseQuery ? `${baseQuery}&` : ''}page=${target}`;

		const busiest = Math.max(1, ...stats.perDay.map(day => day.total));
		return {
			...this.page(req),
			stats: {
				...stats,
				byStatusList: Object.values(MicroblockStatus).map(status => ({ status, label: STATUS_LABELS[status], count: stats.byStatus[status] })),
				byChain: stats.byChain.map(entry => ({ ...entry, label: CHAIN_LABELS[entry.chain] })),
				inProgress: stats.byStatus[MicroblockStatus.PENDING] + stats.byStatus[MicroblockStatus.SUBMITTING] + stats.byStatus[MicroblockStatus.SUBMITTED],
				successRatePercent: stats.successRate7d === null ? undefined : Math.round(stats.successRate7d * 100),
				meanAttempts: stats.meanAttempts === null ? undefined : stats.meanAttempts.toFixed(2),
				oldestOpen: stats.oldestOpenAgeSeconds === null ? undefined : formatDuration(stats.oldestOpenAgeSeconds),
				fees: formatAtomics(stats.feesAtomics),
				perDay: stats.perDay.map(day => ({
					...day,
					height: Math.round((day.total / busiest) * 100),
					anchoredHeight: day.total ? Math.round((day.anchored / day.total) * 100) : 0,
					failedHeight: day.total ? Math.round((day.failed / day.total) * 100) : 0,
					label: day.day.slice(5),
				})),
			},
			microblocks: result.items.map(describeForList),
			total: result.total,
			page: result.page,
			pageCount: result.pageCount,
			hasPrevious: result.page > 1,
			hasNext: result.page < result.pageCount,
			previousLink: link(result.page - 1),
			nextLink: link(result.page + 1),
			filters: Object.fromEntries(FILTER_NAMES.map(name => [name, isValidFilter(name, query[name]) ? query[name] : ''])),
			hasFilters: baseQuery !== '',
			statuses: Object.values(MicroblockStatus).map(value => ({ value, label: STATUS_LABELS[value], selected: query.status === value })),
			chains: Object.values(MicroblockChain).map(value => ({ value, label: CHAIN_LABELS[value], selected: query.chain === value })),
			wallets: wallets.map(wallet => ({ ...wallet, selected: query.walletId === wallet.id })),
			organizations: organizations.map(organization => ({ ...organization, selected: query.organizationId === organization.id })),
			applications: applications.map(application => ({ ...application, selected: query.applicationId === application.id })),
		};
	}

	@Get(':id')
	@Render('microblock-details')
	async details(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string): Promise<any> {
		const { microblock, attempts } = await this.queries.get(id);
		const siblings = await this.queries.siblings(microblock);
		return {
			...this.page(req),
			microblock: {
				...describeForList(microblock),
				previousHash: microblock.previousHash,
				feesLabel: microblock.feesAtomics == null ? undefined : formatAtomics(microblock.feesAtomics),
				gasPriceLabel: microblock.gasPriceAtomics == null ? undefined : formatAtomics(microblock.gasPriceAtomics),
				lastError: microblock.lastError,
				blockHeight: microblock.blockHeight,
				submittedAt: microblock.submittedAt,
				anchoredAt: microblock.anchoredAt,
				createdAt: microblock.createdAt,
				anchorRequestId: microblock.anchorRequestId,
				isFailed: microblock.status === MicroblockStatus.FAILED,
			},
			attempts: attempts.map(attempt => ({
				...attempt,
				durationLabel: attempt.finishedAt ? formatMilliseconds(new Date(attempt.finishedAt).getTime() - new Date(attempt.startedAt).getTime()) : undefined,
				running: !attempt.finishedAt,
				failed: attempt.outcome === 'failed',
			})),
			siblings: siblings.map(sibling => ({
				id: sibling.id,
				hash: sibling.hash,
				height: sibling.height,
				status: sibling.status,
				statusLabel: STATUS_LABELS[sibling.status],
				current: sibling.id === microblock.id,
			})),
		};
	}

	private page(req: Request) {
		return {
			currentSection: 'microblocks',
			user: (req as any).user,
			flash: req.query?.flash,
			flashType: req.query?.flashType,
		};
	}
}

function describeForList(microblock: MicroblockEntity) {
	return {
		id: microblock.id,
		hash: microblock.hash,
		vbId: microblock.vbId,
		height: microblock.height,
		status: microblock.status,
		statusLabel: STATUS_LABELS[microblock.status],
		chain: microblock.chain,
		chainLabel: CHAIN_LABELS[microblock.chain] ?? microblock.chain,
		origin: microblock.origin,
		originLabel: ORIGIN_LABELS[microblock.origin] ?? microblock.origin,
		attemptCount: microblock.attemptCount,
		gas: microblock.gas,
		size: microblock.size,
		wallet: microblock.wallet ? { id: microblock.wallet.id, name: microblock.wallet.name } : undefined,
		organization: microblock.organization ? { id: microblock.organization.id, name: microblock.organization.name } : undefined,
		application: microblock.application ? { id: microblock.application.id, name: microblock.application.name } : undefined,
		lastAttemptAt: microblock.lastAttemptAt,
		createdAt: microblock.createdAt,
	};
}

function isValidFilter(name: string, value: string | undefined): value is string {
	if (!value) return false;
	switch (name) {
		case 'status': return Object.values(MicroblockStatus).includes(value as MicroblockStatus);
		case 'chain': return Object.values(MicroblockChain).includes(value as MicroblockChain);
		case 'walletId':
		case 'organizationId':
		case 'applicationId': return UUID_PATTERN.test(value);
		case 'vbId': return VB_ID_PATTERN.test(value.trim());
		case 'hash': return value.trim().length > 0 && value.length <= 128;
		case 'from':
		case 'to': return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
		default: return false;
	}
}

function parseFilters(query: Record<string, string>): MicroblockFilters {
	const valid = (name: string) => (isValidFilter(name, query[name]) ? query[name] : undefined);
	const from = valid('from');
	const to = valid('to');
	return {
		status: valid('status') as MicroblockStatus | undefined,
		chain: valid('chain') as MicroblockChain | undefined,
		walletId: valid('walletId'),
		organizationId: valid('organizationId'),
		applicationId: valid('applicationId'),
		vbId: valid('vbId'),
		hash: valid('hash'),
		from: from ? new Date(`${from}T00:00:00.000Z`) : undefined,
		// the whole last day
		to: to ? new Date(`${to}T23:59:59.999Z`) : undefined,
	};
}

function formatAtomics(atomics: number): string {
	return CMTSToken.createAtomic(Math.round(atomics)).toString();
}

function formatDuration(seconds: number): string {
	if (seconds < 90) return `${seconds} s`;
	if (seconds < 90 * 60) return `${Math.round(seconds / 60)} min`;
	if (seconds < 48 * 3600) return `${Math.round(seconds / 3600)} h`;
	return `${Math.round(seconds / 86400)} days`;
}

function formatMilliseconds(milliseconds: number): string {
	return milliseconds < 1000 ? `${milliseconds} ms` : `${(milliseconds / 1000).toFixed(1)} s`;
}
