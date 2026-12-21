import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import hbs from 'hbs';
import { ConflictException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { registerAdminUiHelpers } from '../utils/AdminUiHelpers';
import { EncryptionServiceProxy } from '../shared/transformers/EncryptionServiceProxy';
import { PrivateKeyEntity } from '../entities/PrivateKeyEntity';
import { WalletEntity } from '../entities/WalletEntity';
import { ApplicationEntity } from '../entities/ApplicationEntity';
import { OrganizationEntity } from '../entities/OrganizationEntity';
import { ApiKeyEntity } from '../entities/ApiKeyEntity';
import { AnchorRequestEntity } from '../entities/AnchorRequestEntity';
import { CertificateEntity } from '../entities/CertificateEntity';
import { MicroblockEntity } from '../entities/MicroblockEntity';
import { MicroblockAttemptEntity } from '../entities/MicroblockAttemptEntity';
import { PrivateKeyObjectType } from '../types/types';
import { AnchorRequestStatus } from '../utils/AnchorRequestStatus';
import {
	AttemptErrorKind,
	AttemptOutcome,
	AttemptTrigger,
	MicroblockChain,
	MicroblockOrigin,
	MicroblockStatus,
} from '../types/microblock';
import { classifyPublicationError, MicroblockJournalService, PublicationContext } from './MicroblockJournalService';
import { MicroblockConfirmationCronService } from './MicroblockConfirmationCronService';
import { MicroblockJournalBackfillService } from './MicroblockJournalBackfillService';
import { MicroblockQueryService } from './MicroblockQueryService';
import { OperatorAdminUiMicroblockController } from '../controllers/operator-admin-ui/OperatorAdminUiMicroblockController';

EncryptionServiceProxy.setInstance({
	encrypt: (value: string) => `enc:${value}`,
	decrypt: (value: string) => value.replace(/^enc:/, ''),
} as any);

const ENTITIES = [
	PrivateKeyEntity, WalletEntity, ApplicationEntity, OrganizationEntity, ApiKeyEntity, AnchorRequestEntity, CertificateEntity,
	MicroblockEntity, MicroblockAttemptEntity,
];

const VB_ID = 'AB12CD34';

/** Just what the journal reads of a sealed microblock. */
function fakeMicroblock(hash: string, height: number, previous = 'PREVIOUS') {
	return {
		getHash: () => ({ encode: () => hash }),
		getHeight: () => height,
		isGenesisMicroblock: () => height === 1,
		getPreviousHash: () => ({ encode: () => previous }),
		getGas: () => 100,
		getGasPrice: () => ({ getAmountAsAtomic: () => 5 }),
		getFees: () => ({ getAmountAsAtomic: () => 500 }),
		serialize: () => ({ microblockData: new Uint8Array([1, 2, 3, 4]) }),
	} as any;
}

describe('Microblock journal', () => {
	let dataSource: DataSource;
	let wallet: WalletEntity;
	let organization: OrganizationEntity;
	let application: ApplicationEntity;
	let journal: MicroblockJournalService;
	let sequence = 0;

	const context = (overrides: Partial<PublicationContext> = {}): PublicationContext => ({
		wallet,
		vbId: { encode: () => VB_ID.toLowerCase() } as any,
		chain: MicroblockChain.APPLICATION_LEDGER,
		origin: MicroblockOrigin.ANCHOR_REQUEST,
		trigger: AttemptTrigger.API,
		organizationId: organization.id,
		applicationId: application.id,
		...overrides,
	});
	const provider = (outcome: () => unknown) => ({ publishMicroblock: async () => outcome() }) as any;
	const nextHash = () => `HASH${++sequence}`;

	beforeAll(async () => {
		dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', synchronize: true, entities: ENTITIES });
		await dataSource.initialize();
		for (const entity of ENTITIES) entity.useDataSource(dataSource);
		const privateKey = await PrivateKeyEntity.create({
			privateKey: { keyType: PrivateKeyObjectType.SEED, schemeId: 0, seed: 'seed-value' } as any,
		}).save();
		wallet = await Object.assign(new WalletEntity(), {
			name: 'wallet-1', actorPassphrase: 'secret', privateKey, rpcEndpoint: 'https://rpc.example', indexerEndpoint: 'https://indexer.example',
		}).save();
		organization = await Object.assign(new OrganizationEntity(), {
			vbId: 'ORG1', name: 'Acme', city: 'Paris', countryCode: 'FR', website: 'https://acme.example', wallet,
		}).save();
		application = await Object.assign(new ApplicationEntity(), {
			vbId: 'APP1', name: 'Shop', organization, wallet,
		}).save();
	});

	afterAll(async () => {
		await dataSource?.destroy();
	});

	beforeEach(async () => {
		await MicroblockAttemptEntity.clear();
		await MicroblockEntity.createQueryBuilder().delete().execute();
		journal = new MicroblockJournalService();
	});

	describe('publication', () => {
		it('records a published microblock and its attempt, and returns what the provider returns', async () => {
			const answer = { encode: () => 'ANSWER' };
			const hash = nextHash();
			const result = await journal.publish(provider(() => answer), fakeMicroblock(hash, 1), context({ trigger: AttemptTrigger.ADMIN }));
			expect(result).toBe(answer);

			const microblock = await MicroblockEntity.findOneByOrFail({ hash });
			expect(microblock).toMatchObject({
				vbId: VB_ID, chain: MicroblockChain.APPLICATION_LEDGER, height: 1, previousHash: null, status: MicroblockStatus.SUBMITTED,
				walletId: wallet.id, organizationId: organization.id, applicationId: application.id, attemptCount: 1,
				size: 4, gas: 100, gasPriceAtomics: 5, feesAtomics: 500, lastError: null,
			});
			expect(microblock.submittedAt).toBeInstanceOf(Date);
			const [attempt] = await MicroblockAttemptEntity.find({ where: { microblockId: microblock.id } });
			expect(attempt).toMatchObject({
				number: 1, trigger: AttemptTrigger.ADMIN, outcome: AttemptOutcome.SUBMITTED, endpoint: 'https://rpc.example', errorKind: null,
			});
			expect(attempt.finishedAt).toBeInstanceOf(Date);
		});

		it('stores the sealed microblock encrypted', async () => {
			const hash = nextHash();
			await journal.publish(provider(() => undefined), fakeMicroblock(hash, 2), context());
			const [raw] = await dataSource.query('SELECT content, previousHash FROM microblock WHERE hash = ?', [hash]);
			expect(raw.content).toBe('enc:01020304');
			expect(raw.previousHash).toBe('PREVIOUS');
		});

		it('records a failure and throws the very error of the provider', async () => {
			const error = new Error('invalid height');
			const hash = nextHash();
			await expect(journal.publish(provider(() => { throw error; }), fakeMicroblock(hash, 3), context())).rejects.toBe(error);
			const microblock = await MicroblockEntity.findOneByOrFail({ hash });
			expect(microblock).toMatchObject({ status: MicroblockStatus.FAILED, lastError: 'invalid height', attemptCount: 1 });
			const [attempt] = await MicroblockAttemptEntity.find({ where: { microblockId: microblock.id } });
			expect(attempt).toMatchObject({ outcome: AttemptOutcome.FAILED, errorKind: AttemptErrorKind.PERMANENT, errorMessage: 'invalid height' });
		});

		it('keeps one row per microblock and one attempt per sending', async () => {
			const hash = nextHash();
			const mb = fakeMicroblock(hash, 1);
			await expect(journal.publish(provider(() => { throw new Error('connect ECONNREFUSED 10.0.0.1:26657'); }), mb, context())).rejects.toThrow();
			await journal.publish(provider(() => undefined), mb, context({ trigger: AttemptTrigger.ADMIN }));
			const microblocks = await MicroblockEntity.findBy({ hash });
			expect(microblocks).toHaveLength(1);
			expect(microblocks[0]).toMatchObject({ status: MicroblockStatus.SUBMITTED, attemptCount: 2, lastError: null });
			const attempts = await MicroblockAttemptEntity.find({ where: { microblockId: microblocks[0].id }, order: { number: 'ASC' } });
			expect(attempts.map(attempt => [attempt.number, attempt.outcome, attempt.errorKind])).toEqual([
				[1, AttemptOutcome.FAILED, AttemptErrorKind.TRANSIENT],
				[2, AttemptOutcome.SUBMITTED, null],
			]);
		});

		it('never gets in the way of a publication when the journal cannot be written', async () => {
			const answer = { encode: () => 'ANSWER' };
			// not a microblock: the journal cannot describe it
			expect(await journal.publish(provider(() => answer), {} as any, context())).toBe(answer);
			const error = new Error('refused');
			await expect(journal.publish(provider(() => { throw error; }), {} as any, context())).rejects.toBe(error);
			expect(await MicroblockEntity.count()).toBe(0);
		});

		it('links a microblock to its anchor request afterwards, and keeps the microblock when the request is deleted', async () => {
			const hash = nextHash();
			const mb = fakeMicroblock(hash, 1);
			await journal.publish(provider(() => undefined), mb, context());
			const request = await Object.assign(new AnchorRequestEntity(), {
				status: AnchorRequestStatus.SUBMITTED, receivedAnchorRequest: {}, application, submittedMicroblockHash: hash,
			}).save();
			await journal.linkAnchorRequest(wallet, mb, request.anchorRequestId);
			expect((await MicroblockEntity.findOneByOrFail({ hash })).anchorRequestId).toBe(request.anchorRequestId);
			await AnchorRequestEntity.delete({ anchorRequestId: request.anchorRequestId });
			expect((await MicroblockEntity.findOneByOrFail({ hash })).anchorRequestId).toBeNull();
		});

		it('tells transient failures from refusals', () => {
			expect(classifyPublicationError(new Error('fetch failed'))).toBe(AttemptErrorKind.TRANSIENT);
			expect(classifyPublicationError(Object.assign(new Error('x'), { code: 'ETIMEDOUT' }))).toBe(AttemptErrorKind.TRANSIENT);
			expect(classifyPublicationError(new Error('Request failed with status 503'))).toBe(AttemptErrorKind.TRANSIENT);
			expect(classifyPublicationError(new Error('invalid signature'))).toBe(AttemptErrorKind.PERMANENT);
			expect(classifyPublicationError('boom')).toBe(AttemptErrorKind.PERMANENT);
		});
	});

	describe('placement on a virtual blockchain', () => {
		const record = (height: number, status: MicroblockStatus, vbId = VB_ID) =>
			Object.assign(new MicroblockEntity(), {
				hash: nextHash(), vbId, chain: MicroblockChain.APPLICATION_LEDGER, height, origin: MicroblockOrigin.ANCHOR_REQUEST,
				status, walletId: wallet.id, attemptCount: 1,
			}).save();

		it('refuses a second microblock of the same height, as long as the first one holds its place', async () => {
			for (const status of [MicroblockStatus.PENDING, MicroblockStatus.SUBMITTING, MicroblockStatus.SUBMITTED, MicroblockStatus.ANCHORED]) {
				await MicroblockEntity.createQueryBuilder().delete().execute();
				await record(2, status);
				await expect(journal.assertCanBeQueued({ vbId: VB_ID.toLowerCase(), height: 2 })).rejects.toBeInstanceOf(ConflictException);
			}
			for (const status of [MicroblockStatus.FAILED, MicroblockStatus.ABANDONED]) {
				await MicroblockEntity.createQueryBuilder().delete().execute();
				await record(2, status);
				await expect(journal.assertCanBeQueued({ vbId: VB_ID, height: 2 })).resolves.toBeUndefined();
			}
		});

		it('refuses a microblock that depends on one that is not published', async () => {
			for (const status of [MicroblockStatus.PENDING, MicroblockStatus.SUBMITTING, MicroblockStatus.FAILED]) {
				await MicroblockEntity.createQueryBuilder().delete().execute();
				await record(2, status);
				await expect(journal.assertCanBeQueued({ vbId: VB_ID, height: 3 })).rejects.toThrow(/of height 2/);
			}
		});

		it('accepts a microblock whose previous ones are published, abandoned or unknown', async () => {
			await record(1, MicroblockStatus.ANCHORED);
			await record(2, MicroblockStatus.SUBMITTED);
			await record(3, MicroblockStatus.ABANDONED);
			await expect(journal.assertCanBeQueued({ vbId: VB_ID, height: 4 })).resolves.toBeUndefined();
			await expect(journal.assertCanBeQueued({ vbId: 'OTHER', height: 7 })).resolves.toBeUndefined();
		});

		it('does not take the microblock being retried for its own predecessor', async () => {
			const retried = await record(2, MicroblockStatus.FAILED);
			await expect(journal.assertCanBeQueued({ vbId: VB_ID, height: 2 }, retried.hash)).resolves.toBeUndefined();
		});
	});

	describe('confirmation', () => {
		const settings = { checkCronExpression: '0 0 1 1 *', submittedTimeoutSeconds: 60 };
		const cron = (onChain: Record<string, any>) => new MicroblockConfirmationCronService(
			{ for: () => ({ findMicroblockByHash: async (hash: string) => onChain[hash] ?? null }) } as any,
			{ getAnchoringConfig: () => settings } as any,
			{} as any,
		);
		const open = (hash: string, status: MicroblockStatus, since: Date) =>
			Object.assign(new MicroblockEntity(), {
				hash, vbId: VB_ID, chain: MicroblockChain.APPLICATION, height: 1, origin: MicroblockOrigin.APPLICATION_PUBLICATION,
				status, walletId: wallet.id, attemptCount: 1, submittedAt: since, lastAttemptAt: since,
			}).save();

		it('marks the microblocks the indexer knows as anchored', async () => {
			const hash = nextHash();
			await open(hash, MicroblockStatus.SUBMITTED, new Date());
			await cron({ [hash]: { blockHeight: 42 } }).confirm();
			expect(await MicroblockEntity.findOneByOrFail({ hash })).toMatchObject({ status: MicroblockStatus.ANCHORED, blockHeight: 42 });
		});

		it('waits, then fails the microblocks the indexer does not know', async () => {
			const recent = nextHash();
			const late = nextHash();
			await open(recent, MicroblockStatus.SUBMITTED, new Date());
			await open(late, MicroblockStatus.SUBMITTED, new Date(Date.now() - 120_000));
			await cron({}).confirm();
			expect((await MicroblockEntity.findOneByOrFail({ hash: recent })).status).toBe(MicroblockStatus.SUBMITTED);
			expect(await MicroblockEntity.findOneByOrFail({ hash: late })).toMatchObject({
				status: MicroblockStatus.FAILED, lastError: expect.stringContaining('Not found in the indexer'),
			});
		});

		it('settles a publication that was interrupted, closing its attempt', async () => {
			const hash = nextHash();
			const stuck = await open(hash, MicroblockStatus.SUBMITTING, new Date(Date.now() - 120_000));
			await Object.assign(new MicroblockAttemptEntity(), {
				microblockId: stuck.id, number: 1, trigger: AttemptTrigger.API, startedAt: stuck.lastAttemptAt,
			}).save();
			await cron({}).confirm();
			expect(await MicroblockEntity.findOneByOrFail({ hash })).toMatchObject({ status: MicroblockStatus.FAILED });
			expect(await MicroblockAttemptEntity.findOneByOrFail({ microblockId: stuck.id })).toMatchObject({
				outcome: AttemptOutcome.FAILED, errorKind: AttemptErrorKind.TRANSIENT,
			});

			// or recognizes it when the node did receive it
			const received = nextHash();
			await open(received, MicroblockStatus.SUBMITTING, new Date(Date.now() - 120_000));
			await cron({ [received]: { blockHeight: 7 } }).confirm();
			expect((await MicroblockEntity.findOneByOrFail({ hash: received })).status).toBe(MicroblockStatus.ANCHORED);
		});

		it('leaves a microblock alone when the indexer cannot be reached', async () => {
			const hash = nextHash();
			await open(hash, MicroblockStatus.SUBMITTED, new Date(Date.now() - 120_000));
			const unreachable = new MicroblockConfirmationCronService(
				{ for: () => ({ findMicroblockByHash: async () => { throw new Error('connect ECONNREFUSED'); } }) } as any,
				{ getAnchoringConfig: () => settings } as any,
				{} as any,
			);
			await unreachable.confirm();
			expect((await MicroblockEntity.findOneByOrFail({ hash })).status).toBe(MicroblockStatus.SUBMITTED);
		});
	});

	describe('backfill', () => {
		it('adds the microblocks of the anchor requests once, with their status', async () => {
			const request = (status: AnchorRequestStatus, hash: string, height: number) => Object.assign(new AnchorRequestEntity(), {
				status, receivedAnchorRequest: {}, application, submittedMicroblockHash: hash, submittedMicroblockHeight: height,
				virtualBlockchainId: VB_ID.toLowerCase(), submittedAt: Date.now() - 1000, submittedMicroblock: 'not a microblock',
			}).save();
			await AnchorRequestEntity.createQueryBuilder().delete().execute();
			const [anchored, failed] = [await request(AnchorRequestStatus.ANCHORED, 'OLD1', 1), await request(AnchorRequestStatus.FAILED, 'OLD2', 2)];
			await Object.assign(new AnchorRequestEntity(), { status: AnchorRequestStatus.CREATED, receivedAnchorRequest: {}, application }).save();

			const backfill = new MicroblockJournalBackfillService();
			expect(await backfill.backfill()).toBe(2);
			expect(await backfill.backfill()).toBe(0);
			expect(await MicroblockEntity.findOneByOrFail({ hash: 'OLD1' })).toMatchObject({
				status: MicroblockStatus.ANCHORED, anchorRequestId: anchored.anchorRequestId, vbId: VB_ID, height: 1,
				chain: MicroblockChain.APPLICATION_LEDGER, origin: MicroblockOrigin.ANCHOR_REQUEST, applicationId: application.id,
				organizationId: organization.id, walletId: wallet.id, attemptCount: 0,
			});
			expect(await MicroblockEntity.findOneByOrFail({ hash: 'OLD2' })).toMatchObject({
				status: MicroblockStatus.FAILED, anchorRequestId: failed.anchorRequestId,
			});
		});

		it('does not duplicate a microblock the journal already knows, and links it', async () => {
			await AnchorRequestEntity.createQueryBuilder().delete().execute();
			const hash = nextHash();
			await journal.publish(provider(() => undefined), fakeMicroblock(hash, 5), context());
			const request = await Object.assign(new AnchorRequestEntity(), {
				status: AnchorRequestStatus.SUBMITTED, receivedAnchorRequest: {}, application, submittedMicroblockHash: hash,
				submittedMicroblockHeight: 5, virtualBlockchainId: VB_ID, submittedAt: Date.now(),
			}).save();
			expect(await new MicroblockJournalBackfillService().backfill()).toBe(0);
			expect(await MicroblockEntity.countBy({ hash })).toBe(1);
			expect((await MicroblockEntity.findOneByOrFail({ hash })).anchorRequestId).toBe(request.anchorRequestId);
		});
	});

	describe('queries and administration pages', () => {
		let app: NestExpressApplication;
		let baseUrl: string;
		let queries: MicroblockQueryService;

		const seed = async () => {
			await MicroblockAttemptEntity.clear();
			await MicroblockEntity.createQueryBuilder().delete().execute();
			const anchored = nextHash();
			const failed = nextHash();
			await journal.publish(provider(() => undefined), fakeMicroblock(anchored, 1), context({ trigger: AttemptTrigger.ADMIN }));
			await MicroblockEntity.update({ hash: anchored }, { status: MicroblockStatus.ANCHORED, anchoredAt: new Date(), blockHeight: 9 });
			await expect(journal.publish(provider(() => { throw new Error('gas too low'); }), fakeMicroblock(failed, 2), context())).rejects.toThrow();
			await journal.publish(
				provider(() => undefined),
				fakeMicroblock(nextHash(), 1),
				context({ chain: MicroblockChain.ORGANIZATION, origin: MicroblockOrigin.ORGANIZATION_PUBLICATION, applicationId: null, vbId: { encode: () => 'ORGVB' } as any }),
			);
			return { anchored, failed };
		};

		beforeAll(async () => {
			const moduleRef = await Test.createTestingModule({
				controllers: [OperatorAdminUiMicroblockController],
				providers: [MicroblockQueryService],
			}).compile();
			app = moduleRef.createNestApplication<NestExpressApplication>();
			const viewsDir = join(__dirname, '../views');
			app.setBaseViewsDir(viewsDir);
			app.setViewEngine('hbs');
			hbs.registerPartials(join(viewsDir, 'partials'));
			hbs.registerHelper('eq', (a: unknown, b: unknown) => a === b);
			hbs.registerHelper('gt', (a: number, b: number) => a > b);
			registerAdminUiHelpers(hbs);
			await app.listen(0, '127.0.0.1');
			baseUrl = (await app.getUrl()).replace('[::1]', '127.0.0.1');
			queries = moduleRef.get(MicroblockQueryService);
		});

		afterAll(async () => {
			await app?.close();
		});

		it('filters and paginates the microblocks', async () => {
			const { anchored, failed } = await seed();
			expect((await queries.list({})).total).toBe(3);
			expect((await queries.list({ status: MicroblockStatus.FAILED })).items.map(item => item.hash)).toEqual([failed]);
			expect((await queries.list({ chain: MicroblockChain.ORGANIZATION })).total).toBe(1);
			expect((await queries.list({ applicationId: application.id })).total).toBe(2);
			expect((await queries.list({ vbId: VB_ID.toLowerCase() })).total).toBe(2);
			expect((await queries.list({ hash: anchored.slice(2).toLowerCase() })).items.map(item => item.hash)).toEqual([anchored]);
			expect((await queries.list({ hash: '%' })).total).toBe(0);
			expect((await queries.list({ from: new Date(Date.now() + 3600_000) })).total).toBe(0);
			const page = await queries.list({}, 2, 2);
			expect(page).toMatchObject({ page: 2, pageCount: 2, total: 3 });
			expect(page.items).toHaveLength(1);
			// the content (encrypted, heavy) is not loaded for the lists
			expect(page.items[0].content).toBeUndefined();
		});

		it('computes the statistics', async () => {
			await seed();
			const stats = await queries.stats();
			expect(stats.total).toBe(3);
			expect(stats.byStatus).toMatchObject({ anchored: 1, failed: 1, submitted: 1 });
			expect(stats.byChain.find(entry => entry.chain === MicroblockChain.APPLICATION_LEDGER)).toEqual({ chain: MicroblockChain.APPLICATION_LEDGER, total: 2, failed: 1 });
			expect(stats.last24h).toEqual({ published: 2, failed: 1 });
			expect(stats.successRate7d).toBeCloseTo(2 / 3);
			expect(stats.meanAttempts).toBe(1);
			expect(stats.gas).toBe(300);
			expect(stats.feesAtomics).toBe(1500);
			expect(stats.oldestOpenAgeSeconds).toBeGreaterThanOrEqual(0);
			expect(stats.perDay).toHaveLength(14);
			expect(stats.perDay.at(-1)).toMatchObject({ total: 3, anchored: 1, failed: 1, submitted: 1 });
			expect(stats.topErrors).toEqual([{ message: 'gas too low', count: 1 }]);
		});

		it('renders the pages', async () => {
			const { anchored, failed } = await seed();
			const failedRow = await MicroblockEntity.findOneByOrFail({ hash: failed });
			const anchoredRow = await MicroblockEntity.findOneByOrFail({ hash: anchored });
			const pages = [
				'/admin/microblocks',
				'/admin/microblocks?status=failed',
				`/admin/microblocks?applicationId=${application.id}&hash=${anchored}&from=2020-01-01&to=2099-01-01&page=3`,
				'/admin/microblocks?status=unknown&walletId=not-a-uuid&vbId=zz',
				`/admin/microblocks/${failedRow.id}`,
				`/admin/microblocks/${anchoredRow.id}`,
			];
			for (const path of pages) {
				const response = await fetch(`${baseUrl}${path}`);
				const html = await response.text();
				expect(response.status, `${path}: ${html.slice(0, 300)}`).toBe(200);
				expect(html).toContain('</html>');
			}
			const list = await (await fetch(`${baseUrl}/admin/microblocks`)).text();
			expect(list).toContain('Application ledger');
			expect(list).toContain('Shop');
			expect(list).toContain('histogram');
			const details = await (await fetch(`${baseUrl}/admin/microblocks/${failedRow.id}`)).text();
			expect(details).toContain('The publication failed');
			expect(details).toContain('gas too low');
			expect(details).toContain('Attempts');
			expect((await fetch(`${baseUrl}/admin/microblocks/00000000-0000-4000-8000-000000000000`)).status).toBe(404);
			expect((await fetch(`${baseUrl}/admin/microblocks/not-a-uuid`)).status).toBe(400);
		});

		it('renders an empty journal', async () => {
			await MicroblockEntity.createQueryBuilder().delete().execute();
			const html = await (await fetch(`${baseUrl}/admin/microblocks`)).text();
			expect(html).toContain('Nothing published yet');
		});
	});
});
