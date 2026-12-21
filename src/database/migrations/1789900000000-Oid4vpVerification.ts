import type { MigrationInterface, QueryRunner, TableColumnOptions } from 'typeorm';
import { Table, TableIndex } from 'typeorm';

const uuid = (name: string, options: Partial<TableColumnOptions> = {}): TableColumnOptions =>
	({ name, type: 'varchar', length: '36', ...options });
const createdAt: TableColumnOptions = { name: 'createdAt', type: 'timestamp', default: 'CURRENT_TIMESTAMP' };
const updatedAt: TableColumnOptions = { name: 'updatedAt', type: 'timestamp', default: 'CURRENT_TIMESTAMP' };
const cascadeToProfile = { columnNames: ['profileId'], referencedTableName: 'oid4vp_profile', referencedColumnNames: ['id'], onDelete: 'CASCADE' };

/**
 * OpenID4VP credential verification: verifier profiles, their presentation templates, their
 * trusted issuers and certification authorities, and the presentations.
 *
 * Not destructive: only new tables.
 *
 * As for the other migrations, the project still runs with `synchronize: true`, so this is
 * the reviewable artifact for environments that disable it. Column types stay portable
 * across postgres/mysql/sqlite.
 */
export class Oid4vpVerification1789900000000 implements MigrationInterface {
	name = 'Oid4vpVerification1789900000000';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.createTable(new Table({
			name: 'oid4vp_profile',
			columns: [
				uuid('id', { isPrimary: true }),
				{ name: 'slug', type: 'varchar', isUnique: true },
				{ name: 'name', type: 'varchar' },
				{ name: 'enabled', type: 'boolean', default: true },
				uuid('privateKeyId'),
				uuid('certificateId'),
				{ name: 'display', type: 'text' },
				{ name: 'requestScheme', type: 'varchar', default: "'openid4vp'" },
				{ name: 'requestTtlSeconds', type: 'int', default: 300 },
				{ name: 'trustAnyIssuer', type: 'boolean', default: false },
				{ name: 'trustedLocalIssuerIds', type: 'text' },
				{ name: 'rejectSuspended', type: 'boolean', default: true },
				{ name: 'rejectUnavailableStatus', type: 'boolean', default: true },
				{ name: 'allowedRedirectUris', type: 'text' },
				createdAt,
				updatedAt,
			],
			foreignKeys: [
				{ columnNames: ['privateKeyId'], referencedTableName: 'private_key', referencedColumnNames: ['id'], onDelete: 'RESTRICT' },
				{ columnNames: ['certificateId'], referencedTableName: 'certificate', referencedColumnNames: ['id'], onDelete: 'RESTRICT' },
			],
		}), true);

		await queryRunner.createTable(new Table({
			name: 'oid4vp_template',
			columns: [
				uuid('id', { isPrimary: true }),
				uuid('profileId'),
				{ name: 'templateId', type: 'varchar' },
				{ name: 'name', type: 'varchar' },
				{ name: 'description', type: 'text', isNullable: true },
				{ name: 'dcqlQuery', type: 'text' },
				{ name: 'enabled', type: 'boolean', default: true },
				createdAt,
				updatedAt,
			],
			foreignKeys: [cascadeToProfile],
			indices: [new TableIndex({ columnNames: ['profileId', 'templateId'], isUnique: true })],
		}), true);

		await queryRunner.createTable(new Table({
			name: 'oid4vp_trusted_issuer',
			columns: [
				uuid('id', { isPrimary: true }),
				uuid('profileId'),
				{ name: 'issuer', type: 'varchar' },
				{ name: 'label', type: 'varchar', isNullable: true },
				{ name: 'pinnedJwk', type: 'text', isNullable: true },
				{ name: 'pinnedCertificatePem', type: 'text', isNullable: true },
				createdAt,
			],
			foreignKeys: [cascadeToProfile],
		}), true);

		await queryRunner.createTable(new Table({
			name: 'oid4vp_trusted_ca',
			columns: [
				uuid('id', { isPrimary: true }),
				uuid('profileId'),
				{ name: 'label', type: 'varchar', isNullable: true },
				{ name: 'pem', type: 'text' },
				{ name: 'subject', type: 'varchar' },
				{ name: 'notAfter', type: 'timestamp' },
				{ name: 'sha256Fingerprint', type: 'varchar' },
				createdAt,
			],
			foreignKeys: [cascadeToProfile],
		}), true);

		await queryRunner.createTable(new Table({
			name: 'oid4vp_presentation',
			columns: [
				uuid('id', { isPrimary: true }),
				uuid('profileId'),
				uuid('templateId', { isNullable: true }),
				{ name: 'dcqlQuery', type: 'text' },
				{ name: 'externalReference', type: 'varchar', isNullable: true },
				{ name: 'nonce', type: 'varchar' },
				{ name: 'state', type: 'varchar' },
				{ name: 'expectedHolderJwk', type: 'text', isNullable: true },
				{ name: 'redirectUri', type: 'text', isNullable: true },
				{ name: 'responseCode', type: 'varchar', isNullable: true },
				// encrypted with the database key
				{ name: 'encryptionPrivateJwk', type: 'text', isNullable: true },
				{ name: 'status', type: 'varchar', default: "'awaiting'" },
				{ name: 'rejectionReason', type: 'varchar', isNullable: true },
				{ name: 'errors', type: 'text', isNullable: true },
				{ name: 'expiresAt', type: 'timestamp' },
				{ name: 'requestFetchedAt', type: 'timestamp', isNullable: true },
				{ name: 'submittedAt', type: 'timestamp', isNullable: true },
				{ name: 'validatedAt', type: 'timestamp', isNullable: true },
				{ name: 'holderThumbprint', type: 'varchar', isNullable: true },
				// encrypted with the database key
				{ name: 'credentials', type: 'text', isNullable: true },
				createdAt,
				updatedAt,
			],
			foreignKeys: [
				cascadeToProfile,
				{ columnNames: ['templateId'], referencedTableName: 'oid4vp_template', referencedColumnNames: ['id'], onDelete: 'SET NULL' },
			],
			indices: [new TableIndex({ columnNames: ['profileId', 'externalReference'] })],
		}), true);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		for (const table of [
			'oid4vp_presentation',
			'oid4vp_trusted_ca',
			'oid4vp_trusted_issuer',
			'oid4vp_template',
			'oid4vp_profile',
		]) {
			await queryRunner.dropTable(table, true);
		}
	}
}
