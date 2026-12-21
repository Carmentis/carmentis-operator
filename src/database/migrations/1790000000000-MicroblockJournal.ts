import type { MigrationInterface, QueryRunner, TableColumnOptions } from 'typeorm';
import { Table, TableIndex } from 'typeorm';

const uuid = (name: string, options: Partial<TableColumnOptions> = {}): TableColumnOptions =>
	({ name, type: 'varchar', length: '36', ...options });
const createdAt: TableColumnOptions = { name: 'createdAt', type: 'timestamp', default: 'CURRENT_TIMESTAMP' };
const updatedAt: TableColumnOptions = { name: 'updatedAt', type: 'timestamp', default: 'CURRENT_TIMESTAMP' };

/**
 * Journal of the microblocks published from the operator and of every attempt to publish them.
 *
 * Not destructive: only new tables. The existing anchor requests are not touched; the journal
 * is filled with them when the operator starts (see `MicroblockJournalBackfillService`).
 *
 * As for the other migrations, the project still runs with `synchronize: true`, so this is
 * the reviewable artifact for environments that disable it. Column types stay portable
 * across postgres/mysql/sqlite.
 */
export class MicroblockJournal1790000000000 implements MigrationInterface {
	name = 'MicroblockJournal1790000000000';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.createTable(new Table({
			name: 'microblock',
			columns: [
				uuid('id', { isPrimary: true }),
				{ name: 'hash', type: 'varchar' },
				{ name: 'vbId', type: 'varchar' },
				{ name: 'chain', type: 'varchar' },
				{ name: 'height', type: 'int' },
				{ name: 'previousHash', type: 'varchar', isNullable: true },
				{ name: 'origin', type: 'varchar' },
				{ name: 'status', type: 'varchar', default: "'submitting'" },
				uuid('walletId', { isNullable: true }),
				uuid('organizationId', { isNullable: true }),
				uuid('applicationId', { isNullable: true }),
				uuid('anchorRequestId', { isNullable: true }),
				// encrypted with the database key
				{ name: 'content', type: 'text', isNullable: true },
				{ name: 'size', type: 'int', isNullable: true },
				{ name: 'gas', type: 'int', isNullable: true },
				{ name: 'gasPriceAtomics', type: 'float', isNullable: true },
				{ name: 'feesAtomics', type: 'float', isNullable: true },
				{ name: 'attemptCount', type: 'int', default: 0 },
				{ name: 'lastAttemptAt', type: 'timestamp', isNullable: true },
				{ name: 'lastError', type: 'text', isNullable: true },
				{ name: 'blockHeight', type: 'int', isNullable: true },
				{ name: 'submittedAt', type: 'timestamp', isNullable: true },
				{ name: 'anchoredAt', type: 'timestamp', isNullable: true },
				createdAt,
				updatedAt,
			],
			foreignKeys: [
				{ columnNames: ['walletId'], referencedTableName: 'wallet', referencedColumnNames: ['id'], onDelete: 'SET NULL' },
				{ columnNames: ['organizationId'], referencedTableName: 'organization', referencedColumnNames: ['id'], onDelete: 'SET NULL' },
				{ columnNames: ['applicationId'], referencedTableName: 'application', referencedColumnNames: ['id'], onDelete: 'SET NULL' },
				{ columnNames: ['anchorRequestId'], referencedTableName: 'anchor_request_entity', referencedColumnNames: ['anchorRequestId'], onDelete: 'SET NULL' },
			],
			indices: [
				new TableIndex({ columnNames: ['walletId', 'hash'], isUnique: true }),
				new TableIndex({ columnNames: ['vbId', 'height'] }),
				new TableIndex({ columnNames: ['status'] }),
				new TableIndex({ columnNames: ['createdAt'] }),
			],
		}), true);

		await queryRunner.createTable(new Table({
			name: 'microblock_attempt',
			columns: [
				uuid('id', { isPrimary: true }),
				uuid('microblockId'),
				{ name: 'number', type: 'int' },
				{ name: 'trigger', type: 'varchar' },
				{ name: 'startedAt', type: 'timestamp' },
				{ name: 'finishedAt', type: 'timestamp', isNullable: true },
				{ name: 'outcome', type: 'varchar', isNullable: true },
				{ name: 'errorKind', type: 'varchar', isNullable: true },
				{ name: 'errorMessage', type: 'text', isNullable: true },
				{ name: 'endpoint', type: 'varchar', isNullable: true },
			],
			foreignKeys: [
				{ columnNames: ['microblockId'], referencedTableName: 'microblock', referencedColumnNames: ['id'], onDelete: 'CASCADE' },
			],
			indices: [new TableIndex({ columnNames: ['microblockId', 'number'], isUnique: true })],
		}), true);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.dropTable('microblock_attempt', true);
		await queryRunner.dropTable('microblock', true);
	}
}
