import type { MigrationInterface, QueryRunner, TableColumnOptions } from 'typeorm';
import { Table, TableColumn, TableIndex } from 'typeorm';

const uuid = (name: string, options: Partial<TableColumnOptions> = {}): TableColumnOptions =>
	({ name, type: 'varchar', length: '36', ...options });
const createdAt: TableColumnOptions = { name: 'createdAt', type: 'timestamp', default: 'CURRENT_TIMESTAMP' };
const updatedAt: TableColumnOptions = { name: 'updatedAt', type: 'timestamp', default: 'CURRENT_TIMESTAMP' };

/**
 * OpenID4VCI credential issuance: X.509 certificates of the keys, issuer profiles and their
 * credential configurations, key history of the issuers, credential offers, nonces, status
 * lists and the register of the issued credentials. Also adds a label to the private keys.
 *
 * Not destructive: only new tables and a nullable column.
 *
 * As for the other migrations, the project still runs with `synchronize: true`, so this is
 * the reviewable artifact for environments that disable it. Column types stay portable
 * across postgres/mysql/sqlite.
 */
export class Oid4vciIssuance1789800000000 implements MigrationInterface {
	name = 'Oid4vciIssuance1789800000000';

	public async up(queryRunner: QueryRunner): Promise<void> {
		const privateKeyTable = await queryRunner.getTable('private_key');
		if (!privateKeyTable?.findColumnByName('label')) {
			await queryRunner.addColumn('private_key', new TableColumn({ name: 'label', type: 'varchar', isNullable: true }));
		}

		await queryRunner.createTable(new Table({
			name: 'certificate',
			columns: [
				uuid('id', { isPrimary: true }),
				uuid('privateKeyId'),
				{ name: 'pemChain', type: 'text' },
				{ name: 'subject', type: 'varchar' },
				{ name: 'subjectAltNames', type: 'text' },
				{ name: 'notBefore', type: 'timestamp' },
				{ name: 'notAfter', type: 'timestamp' },
				{ name: 'sha256Fingerprint', type: 'varchar' },
				{ name: 'source', type: 'varchar', default: "'imported'" },
				createdAt,
			],
			foreignKeys: [
				{ columnNames: ['privateKeyId'], referencedTableName: 'private_key', referencedColumnNames: ['id'], onDelete: 'CASCADE' },
			],
		}), true);

		await queryRunner.createTable(new Table({
			name: 'oid4vci_profile',
			columns: [
				uuid('id', { isPrimary: true }),
				{ name: 'slug', type: 'varchar', isUnique: true },
				{ name: 'name', type: 'varchar' },
				{ name: 'enabled', type: 'boolean', default: true },
				uuid('privateKeyId'),
				uuid('certificateId', { isNullable: true }),
				{ name: 'display', type: 'text' },
				{ name: 'offerScheme', type: 'varchar', default: "'openid-credential-offer'" },
				{ name: 'dpopRequired', type: 'boolean', default: true },
				{ name: 'walletAttestationRequired', type: 'boolean', default: false },
				{ name: 'preAuthorizedCodeTtlSeconds', type: 'int', default: 600 },
				createdAt,
				updatedAt,
			],
			foreignKeys: [
				{ columnNames: ['privateKeyId'], referencedTableName: 'private_key', referencedColumnNames: ['id'], onDelete: 'RESTRICT' },
				{ columnNames: ['certificateId'], referencedTableName: 'certificate', referencedColumnNames: ['id'], onDelete: 'SET NULL' },
			],
		}), true);

		await queryRunner.createTable(new Table({
			name: 'oid4vci_profile_key',
			columns: [
				uuid('id', { isPrimary: true }),
				uuid('profileId'),
				{ name: 'kid', type: 'varchar' },
				{ name: 'publicJwk', type: 'text' },
				{ name: 'alg', type: 'varchar' },
				createdAt,
			],
			foreignKeys: [
				{ columnNames: ['profileId'], referencedTableName: 'oid4vci_profile', referencedColumnNames: ['id'], onDelete: 'CASCADE' },
			],
			indices: [new TableIndex({ columnNames: ['profileId', 'kid'], isUnique: true })],
		}), true);

		await queryRunner.createTable(new Table({
			name: 'oid4vci_credential_configuration',
			columns: [
				uuid('id', { isPrimary: true }),
				uuid('profileId'),
				{ name: 'configurationId', type: 'varchar' },
				{ name: 'vct', type: 'varchar' },
				{ name: 'claims', type: 'text' },
				{ name: 'objectDisclosures', type: 'text' },
				{ name: 'display', type: 'text' },
				{ name: 'defaultValiditySeconds', type: 'int' },
				{ name: 'maxValiditySeconds', type: 'int' },
				{ name: 'txCodeRequired', type: 'boolean', default: false },
				{ name: 'allowedProofAlgs', type: 'text', isNullable: true },
				{ name: 'enabled', type: 'boolean', default: true },
				createdAt,
				updatedAt,
			],
			foreignKeys: [
				{ columnNames: ['profileId'], referencedTableName: 'oid4vci_profile', referencedColumnNames: ['id'], onDelete: 'CASCADE' },
			],
			indices: [new TableIndex({ columnNames: ['profileId', 'configurationId'], isUnique: true })],
		}), true);

		await queryRunner.createTable(new Table({
			name: 'oid4vci_offer',
			columns: [
				uuid('id', { isPrimary: true }),
				uuid('profileId'),
				uuid('configurationId'),
				{ name: 'claims', type: 'text', isNullable: true },
				{ name: 'externalReference', type: 'varchar', isNullable: true },
				{ name: 'preAuthorizedCodeHash', type: 'varchar', isUnique: true },
				{ name: 'txCodeHash', type: 'varchar', isNullable: true },
				{ name: 'txCodeLength', type: 'int', isNullable: true },
				{ name: 'failedTxCodeAttempts', type: 'int', default: 0 },
				{ name: 'expiresAt', type: 'timestamp' },
				{ name: 'validUntil', type: 'timestamp', isNullable: true },
				{ name: 'state', type: 'varchar', default: "'created'" },
				{ name: 'accessTokenId', type: 'varchar', isNullable: true },
				{ name: 'issuedCredentialId', type: 'varchar', isNullable: true },
				createdAt,
				updatedAt,
			],
			foreignKeys: [
				{ columnNames: ['profileId'], referencedTableName: 'oid4vci_profile', referencedColumnNames: ['id'], onDelete: 'CASCADE' },
				{ columnNames: ['configurationId'], referencedTableName: 'oid4vci_credential_configuration', referencedColumnNames: ['id'], onDelete: 'CASCADE' },
			],
		}), true);

		await queryRunner.createTable(new Table({
			name: 'oid4vci_nonce',
			columns: [
				{ name: 'value', type: 'varchar', isPrimary: true },
				{ name: 'profileId', type: 'varchar' },
				{ name: 'expiresAt', type: 'timestamp' },
				createdAt,
			],
		}), true);

		await queryRunner.createTable(new Table({
			name: 'oid4vci_status_list',
			columns: [
				uuid('id', { isPrimary: true }),
				uuid('profileId'),
				{ name: 'bits', type: 'int' },
				{ name: 'size', type: 'int' },
				{ name: 'statuses', type: 'text' },
				{ name: 'allocatedCount', type: 'int', default: 0 },
				{ name: 'cachedToken', type: 'text', isNullable: true },
				{ name: 'cachedTokenExpiresAt', type: 'timestamp', isNullable: true },
				createdAt,
			],
			foreignKeys: [
				{ columnNames: ['profileId'], referencedTableName: 'oid4vci_profile', referencedColumnNames: ['id'], onDelete: 'CASCADE' },
			],
		}), true);

		await queryRunner.createTable(new Table({
			name: 'oid4vci_issued_credential',
			columns: [
				uuid('id', { isPrimary: true }),
				uuid('profileId'),
				uuid('configurationId'),
				{ name: 'vct', type: 'varchar' },
				uuid('statusListId'),
				{ name: 'statusIndex', type: 'int' },
				{ name: 'holderJwkThumbprint', type: 'varchar' },
				{ name: 'status', type: 'varchar', default: "'valid'" },
				{ name: 'externalReference', type: 'varchar', isNullable: true },
				{ name: 'offerId', type: 'varchar', isNullable: true },
				{ name: 'issuedAt', type: 'timestamp' },
				{ name: 'expiresAt', type: 'timestamp', isNullable: true },
				{ name: 'statusChangedAt', type: 'timestamp', isNullable: true },
			],
			foreignKeys: [
				{ columnNames: ['profileId'], referencedTableName: 'oid4vci_profile', referencedColumnNames: ['id'], onDelete: 'CASCADE' },
				{ columnNames: ['configurationId'], referencedTableName: 'oid4vci_credential_configuration', referencedColumnNames: ['id'], onDelete: 'CASCADE' },
				{ columnNames: ['statusListId'], referencedTableName: 'oid4vci_status_list', referencedColumnNames: ['id'], onDelete: 'CASCADE' },
			],
			indices: [
				new TableIndex({ columnNames: ['statusListId', 'statusIndex'], isUnique: true }),
				new TableIndex({ columnNames: ['profileId', 'externalReference'] }),
			],
		}), true);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		for (const table of [
			'oid4vci_issued_credential',
			'oid4vci_status_list',
			'oid4vci_nonce',
			'oid4vci_offer',
			'oid4vci_credential_configuration',
			'oid4vci_profile_key',
			'oid4vci_profile',
			'certificate',
		]) {
			await queryRunner.dropTable(table, true);
		}
		await queryRunner.dropColumn('private_key', 'label');
	}
}
