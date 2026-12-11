import { NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { AnchorRequestEntity } from '../entities/AnchorRequestEntity';
import { ApplicationEntity } from '../entities/ApplicationEntity';
import { ApiKeyEntity } from '../entities/ApiKeyEntity';
import { OrganizationEntity } from '../entities/OrganizationEntity';
import { PrivateKeyEntity } from '../entities/PrivateKeyEntity';
import { WalletEntity } from '../entities/WalletEntity';
import { EncryptionServiceProxy } from '../shared/transformers/EncryptionServiceProxy';
import { AnchorRequestStatus } from '../utils/AnchorRequestStatus';
import { ApplicationLedgerService } from './ApplicationLedgerService';

EncryptionServiceProxy.setInstance({
	encrypt: (value: string) => `enc:${value}`,
	decrypt: (value: string) => value.replace(/^enc:/, ''),
} as any);

describe('ApplicationLedgerService', () => {
	let dataSource: DataSource;
	let service: ApplicationLedgerService;
	let application: ApplicationEntity;

	async function addRequest(virtualBlockchainId: string | null, createdAt: string) {
		const repository = dataSource.getRepository(AnchorRequestEntity);
		return repository.save(
			repository.create({
				application,
				status: AnchorRequestStatus.ANCHORED,
				virtualBlockchainId: virtualBlockchainId ?? undefined,
				createdAt: new Date(createdAt),
				receivedAnchorRequest: {} as any,
			}),
		);
	}

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			synchronize: true,
			entities: [WalletEntity, PrivateKeyEntity, OrganizationEntity, ApplicationEntity, ApiKeyEntity, AnchorRequestEntity],
		});
		await dataSource.initialize();
		const privateKey = await dataSource.getRepository(PrivateKeyEntity).save({
			privateKey: { keyType: 'SEED', schemeId: 0, seed: 'seed-value' } as any,
		});
		const wallet = await dataSource.getRepository(WalletEntity).save(
			dataSource.getRepository(WalletEntity).create({
				name: 'wallet',
				actorPassphrase: 'passphrase',
				privateKey,
				rpcEndpoint: 'https://rpc.example',
				indexerEndpoint: 'https://indexer.example',
			}),
		);
		const organization = await dataSource
			.getRepository(OrganizationEntity)
			.save({ name: 'org', city: 'Paris', countryCode: 'FR', website: 'https://org.example', wallet });
		application = await dataSource
			.getRepository(ApplicationEntity)
			.save({ vbId: 'aa', name: 'app', wallet, organization });
		service = new ApplicationLedgerService(dataSource.getRepository(AnchorRequestEntity));
	});

	afterEach(async () => {
		await dataSource.destroy();
	});

	it('groups anchor requests by ledger, most recently active first, ignoring requests without ledger', async () => {
		await addRequest('AA', '2026-01-01T00:00:00Z');
		await addRequest('AA', '2026-01-03T00:00:00Z');
		await addRequest('BB', '2026-01-02T00:00:00Z');
		await addRequest(null, '2026-01-04T00:00:00Z');

		const result = await service.list(1, 10);

		expect(result.total).toBe(2);
		expect(result.ledgers.map(l => [l.virtualBlockchainId, l.anchorRequestCount])).toEqual([
			['AA', 2],
			['BB', 1],
		]);
		expect(result.ledgers[0].application?.name).toBe('app');
	});

	it('paginates and clamps the requested page', async () => {
		for (const id of ['A1', 'A2', 'A3']) await addRequest(id, `2026-01-0${id[1]}T00:00:00Z`);

		const second = await service.list(2, 2);
		expect(second.pageCount).toBe(2);
		expect(second.ledgers.map(l => l.virtualBlockchainId)).toEqual(['A1']);
		expect((await service.list(99, 2)).page).toBe(2);
	});

	it('describes a ledger with its anchor requests and status counts', async () => {
		await addRequest('AA', '2026-01-01T00:00:00Z');
		const detail = await service.get('AA');
		expect(detail.anchorRequests).toHaveLength(1);
		expect(detail.statusCounts).toEqual([{ status: AnchorRequestStatus.ANCHORED, count: 1 }]);
		expect(detail.application.organization.name).toBe('org');
		await expect(service.get('ZZ')).rejects.toThrow(NotFoundException);
	});

	it('deletes the anchor requests of a ledger and only those', async () => {
		await addRequest('AA', '2026-01-01T00:00:00Z');
		await addRequest('AA', '2026-01-02T00:00:00Z');
		await addRequest('BB', '2026-01-03T00:00:00Z');

		expect(await service.delete('AA')).toBe(2);
		expect((await service.list(1, 10)).total).toBe(1);
		await expect(service.delete('AA')).rejects.toThrow(NotFoundException);
	});
});
