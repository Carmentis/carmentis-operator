import type { MigrationInterface, QueryRunner, TableColumnOptions } from 'typeorm';
import { Table, TableIndex } from 'typeorm';

const uuid = (name: string, options: Partial<TableColumnOptions> = {}): TableColumnOptions =>
	({ name, type: 'varchar', length: '36', ...options });
const createdAt: TableColumnOptions = { name: 'createdAt', type: 'timestamp', default: 'CURRENT_TIMESTAMP' };
const updatedAt: TableColumnOptions = { name: 'updatedAt', type: 'timestamp', default: 'CURRENT_TIMESTAMP' };

/**
 * Carmentis Desk interactions: the clients (relying parties) and their interactions
 * (authentication, JSON signature…), and the storage of the OpenID Connect provider.
 *
 * Not destructive: only new tables.
 *
 * As for the other migrations, the project still runs with `synchronize: true`, so this is
 * the reviewable artifact for environments that disable it. Column types stay portable
 * across postgres/mysql/sqlite.
 */
export class DeskInteractions1790100000000 implements MigrationInterface {
	name = 'DeskInteractions1790100000000';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.createTable(new Table({
			name: 'desk_client',
			columns: [
				uuid('id', { isPrimary: true }),
				{ name: 'slug', type: 'varchar', isUnique: true },
				{ name: 'name', type: 'varchar' },
				{ name: 'displayName', type: 'varchar' },
				{ name: 'enabled', type: 'boolean', default: true },
				{ name: 'allowedInteractionTypes', type: 'text' },
				{ name: 'allowedRedirectUris', type: 'text' },
				{ name: 'interactionTtlSeconds', type: 'int', default: 300 },
				{ name: 'oidcEnabled', type: 'boolean', default: false },
				{ name: 'oidcClientSecret', type: 'text', isNullable: true },
				{ name: 'oidcRedirectUris', type: 'text', isNullable: true },
				{ name: 'oidcSubjectType', type: 'varchar', default: "'pairwise'" },
				createdAt,
				updatedAt,
			],
		}), true);

		await queryRunner.createTable(new Table({
			name: 'desk_interaction',
			columns: [
				uuid('id', { isPrimary: true }),
				uuid('clientId'),
				{ name: 'type', type: 'varchar' },
				{ name: 'request', type: 'text' },
				{ name: 'challenge', type: 'varchar', isUnique: true },
				{ name: 'externalReference', type: 'varchar', isNullable: true },
				{ name: 'redirectUri', type: 'text', isNullable: true },
				{ name: 'responseCode', type: 'varchar', isNullable: true },
				{ name: 'status', type: 'varchar', default: "'awaiting'" },
				{ name: 'rejectionReason', type: 'varchar', isNullable: true },
				{ name: 'rejectionDetails', type: 'text', isNullable: true },
				{ name: 'expiresAt', type: 'timestamp' },
				{ name: 'openedAt', type: 'timestamp', isNullable: true },
				{ name: 'answeredAt', type: 'timestamp', isNullable: true },
				{ name: 'subject', type: 'text', isNullable: true },
				{ name: 'result', type: 'text', isNullable: true },
				createdAt,
				updatedAt,
			],
			foreignKeys: [
				{ columnNames: ['clientId'], referencedTableName: 'desk_client', referencedColumnNames: ['id'], onDelete: 'CASCADE' },
			],
			indices: [new TableIndex({ columnNames: ['clientId', 'externalReference'] })],
		}), true);

		await queryRunner.createTable(new Table({
			name: 'oidc_payload',
			columns: [
				{ name: 'key', type: 'varchar', length: '64', isPrimary: true },
				{ name: 'model', type: 'varchar' },
				{ name: 'payload', type: 'text' },
				{ name: 'grantId', type: 'varchar', isNullable: true },
				{ name: 'uid', type: 'varchar', isNullable: true },
				{ name: 'userCode', type: 'varchar', isNullable: true },
				{ name: 'expiresAt', type: 'timestamp', isNullable: true },
				{ name: 'consumedAt', type: 'timestamp', isNullable: true },
			],
			indices: [
				new TableIndex({ columnNames: ['model', 'grantId'] }),
				new TableIndex({ columnNames: ['model', 'uid'] }),
			],
		}), true);

		await queryRunner.createTable(new Table({
			name: 'oidc_secret',
			columns: [
				{ name: 'name', type: 'varchar', isPrimary: true },
				{ name: 'value', type: 'text' },
				createdAt,
			],
		}), true);

		await queryRunner.createTable(new Table({
			name: 'oidc_account',
			columns: [
				{ name: 'id', type: 'varchar', length: '64', isPrimary: true },
				{ name: 'publicKey', type: 'text' },
				{ name: 'lastAuthenticatedAt', type: 'timestamp' },
				createdAt,
				updatedAt,
			],
		}), true);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.dropTable('oidc_account', true);
		await queryRunner.dropTable('oidc_secret', true);
		await queryRunner.dropTable('oidc_payload', true);
		await queryRunner.dropTable('desk_interaction', true);
		await queryRunner.dropTable('desk_client', true);
	}
}
