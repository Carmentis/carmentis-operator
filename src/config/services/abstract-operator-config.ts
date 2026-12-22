import { join } from 'path';
import { OperatorConfig } from '../types/OperatorConfig';

export abstract class AbstractOperatorConfig {
	constructor(
		private readonly config: OperatorConfig
	) {}

	getPort(): number {
		return this.config.operator.port
	}

	/**
	 * Returns the public base URL of the operator (without trailing slash), as reached by wallets,
	 * or `undefined` when none is configured.
	 */
	getPublicUrl(): string | undefined {
		return this.config.operator.public_url;
	}

	/**
	 * Returns the OpenID4VCI issuance settings.
	 */
	getOid4vciConfig(): { statusListTtlSeconds: number, statusListValiditySeconds: number, cleanupCronExpression: string } {
		const { statusListTtlSeconds, statusListValiditySeconds, cleanupCronExpression } = this.config.operator.oid4vci;
		return { statusListTtlSeconds, statusListValiditySeconds, cleanupCronExpression };
	}

	getCorsConfig() {
		return this.config.operator.cors;
	}


	getDatabaseConfig() {
		const postgresConfig = this.config.operator.database.postgresql;
		const mysqlConfig = this.config.operator.database.mysql;
		const sqliteConfig = this.config.operator.database.sqlite;
		return {
			postgres: postgresConfig,
			mysql: mysqlConfig,
			sqlite: sqliteConfig,
		}
	}

	getKmsServers(): { name: string; url: string }[] {
		return this.config.operator.kms.servers.map(({ name, url }) => ({ name, url: url as string }));
	}

	isRunningInDevMode(): boolean {
		return this.config.operator.dev;
	}


	getAdminTokenPath(): string {
		const home = this.config.operator.paths.home;
		return join(
			home,
			this.config.operator.paths.init_token
		)
	}

	getDbEncryptionKeyPath(): string {
		const home = this.config.operator.paths.home;
		return join(
			home,
			this.config.operator.paths.db_encryption_key
		);
	}

	/**
	 * Returns the Wallet Approval Protocol (WAP) configuration.
	 *
	 * This protocol is used to let the wallet approve a transaction.
	 */
	getWapConfig() {
		const wapConfig = this.config.operator.protocols.wap;
		return {
			version: wapConfig.version
		}
	}

	/**
	 * Returns the maximum size of a JSON request body, in the format accepted by body-parser (e.g. '20mb').
	 */
	getJsonBodyLimit(): string {
		return this.config.operator.http.json_body_limit;
	}

	getSwaggerPath(): string {
		return this.config.operator.swagger.path;
	}


	/**
	 * Returns the JWT secret to use from config (if provided).
	 */
	getJwtSecret(): string | undefined {
		return this.config.operator.admin.jwt.secret;
	}

	/**
	 * Returns the JWT token validity duration.
	 */
	getJwtTokenValidity(): number {
		return this.config.operator.admin.jwt.tokenValidity;
	}

	/**
	 * Returns the JWT storage location.
	 */
	getJwtStoragePath(): string {
		const home = this.config.operator.paths.home;
		return join(
			home,
			this.config.operator.paths.jwt_secret
		);
	}

	/**
	 * Returns the configuration of the encryption layer used to encrypt sensitive information on the storage.
	 */
	getDatabaseEncryptionConfig() {
		const encryptionConfig = this.config.operator.database.encryption;
		return {
			algorithm: encryptionConfig.algorithm,
			ivLength: encryptionConfig.iv_length,
			encryptionKey: encryptionConfig.encryption_key,
		}
	}

	getHomePath() {
		return this.config.operator.paths.home;
	}

	allowDbKeyGeneration() {
		return this.config.operator.database.encryption.allow_encryption_key_generation;
	}

	/**
	 * Returns the Carmentis Desk wallet authentication configuration.
	 */
	getDeskAuthConfig(): { relayUrl: string } {
		return {
			relayUrl: this.config.operator.admin.desk.relayUrl,
		}
	}

	/**
	 * Returns the validity duration (in seconds) of admin invitation links.
	 */
	getInvitationExpirySeconds(): number {
		return this.config.operator.admin.invitation.expirySeconds;
	}

	/**
	 * Returns the anchor request settings: how often submitted anchor requests are checked against the indexer,
	 * and the delay (in seconds) after which a submitted request not found in the indexer is considered failed.
	 */
	getAnchoringConfig(): { checkCronExpression: string, submittedTimeoutSeconds: number } {
		const { checkCronExpression, submittedTimeoutSeconds } = this.config.operator.anchoring;
		return { checkCronExpression, submittedTimeoutSeconds };
	}

}
