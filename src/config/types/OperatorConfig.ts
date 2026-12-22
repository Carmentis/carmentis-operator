import * as z from "zod";
import { join } from 'path';
import { CronTime } from 'cron';

const DEFAULT_JWT_TOKEN_VALIDITY = 28800; // 8h

export const ConfigSchema = z.object({
	operator: z.object({

		// This dev flag is used mainly for the database migrations but can be used for other things
		dev: z.boolean().default(false).describe("Allow the operator to run in developer mode."),
		port: z.number().default(3000)
			.describe("Port where the operator listens for incoming requests."),
		public_url: z.string().optional()
			.refine((value) => {
				if (value === undefined) return true;
				try {
					return ['http:', 'https:'].includes(new URL(value.trim()).protocol);
				} catch {
					return false;
				}
			}, "The public URL must be a valid http(s) URL.")
			.transform((value) => value === undefined ? undefined : new URL(value.trim()).toString().replace(/\/+$/, ''))
			.describe("Public base URL under which wallets reach the operator (e.g. https://operator.example.com). Required by the OpenID4VCI credential issuance: without it the feature is disabled. Must be https, except in dev mode."),

		admin: z.object({
			jwt: z.object({
				secret: z.string().optional()
					.describe("Secret key used for signing JWT tokens to authenticate users on the Workspace API."),
				tokenValidity: z.number().default(28800)
					.describe("Validity duration in seconds of the generated JWT tokens (e.g., 3600 for a day)."),
			}).prefault({})
				.describe("JWT authentication configuration."),

			desk: z.object({
				relayUrl: z.string().default('https://relay.testnet.carmentis.io')
					.describe("URL of the Carmentis relay the admin UI's browser widget uses to reach the user's Carmentis Desk wallet during authentication."),
			}).prefault({})
				.describe("Carmentis Desk wallet authentication configuration."),

			invitation: z.object({
				expirySeconds: z.number().default(86400)
					.describe("Validity duration in seconds of invitation links used to register new admin users (default: 1 day)."),
			}).prefault({})
				.describe("Admin invitation link configuration."),
		}).prefault({})
			.describe("Workspace configuration, including authentication and GraphQL settings."),

		anchoring: z.object({
			checkCronExpression: z.string().default('* * * * *')
				.refine((expression) => {
					try {
						new CronTime(expression);
						return true;
					} catch {
						return false;
					}
				}, "Invalid cron expression.")
				.describe("Cron expression defining how often submitted anchor requests are checked against the indexer (default: every minute)."),
			submittedTimeoutSeconds: z.number().positive().default(600)
				.describe("Delay in seconds after which a submitted anchor request not found in the indexer is considered failed."),
		}).prefault({}).describe("Anchor request settings."),

		http: z.object({
			json_body_limit: z.string().default('20mb')
				.describe("Maximum size of a JSON request body (e.g. '20mb', '500kb'). Requests over this size are rejected with 413. Large enough for PDFs sent as base64 data URLs."),
		}).prefault({}).describe("HTTP server configuration."),

		swagger: z.object({
			path: z.string().default('swagger')
				.describe("Path under which Swagger UI and API docs are served."),
		}).prefault({}).describe("Swagger documentation configuration."),

		cors: z.object({
			origin: z.string().default('*')
				.describe("Allowed origins for CORS requests (e.g., '*')."),
			methods: z.string().default('GET,POST,PUT,DELETE,OPTIONS,PATCH')
				.describe("Allowed HTTP methods for CORS requests."),
		}).prefault({}).describe("CORS configuration."),

		database: z.object({
			encryption: z.object({
				algorithm: z.string().default('chacha20-poly1305')
					.describe("Encryption algorithm used to protect sensitive data."),
				iv_length: z.number().default(12)
					.describe("Length of the initialization vector (IV) for encryption."),
				encryption_key: z.string().optional()
					.describe("Custom encryption key. If omitted and generation is allowed, a key will be generated."),
				allow_encryption_key_generation: z.boolean().default(true)
					.describe("Whether the system is allowed to generate an encryption key if none is provided."),
			}).prefault({}).describe("Workspace-controlled database encryption configuration."),

			postgresql: z.object({
				user: z.string().describe("PostgreSQL user."),
				password: z.string().describe("PostgreSQL password."),
				database: z.string().describe("Name of the PostgreSQL database."),
				url: z.string().describe("PostgreSQL connection URL."),
				port: z.number().positive("PostgreSQL port must be positive.")
					.describe("Port number of the PostgreSQL server."),
			}).optional().describe("PostgreSQL database configuration."),

			mysql: z.object({
				user: z.string().describe("MySQL user."),
				password: z.string().describe("MySQL password."),
				database: z.string().describe("Name of the MySQL database."),
				url: z.string().describe("MySQL connection URL."),
				port: z.number().positive("MySQL port must be positive.")
					.describe("Port number of the MySQL server."),
			}).optional().describe("MySQL database configuration."),

			sqlite: z.object({
				database: z.string()
					.describe("Path to the SQLite database file (relative to paths.home)."),
			}).optional().describe("SQLite database configuration."),
		}).describe("Database configuration.").prefault({
			sqlite: {
				database: "operator.db"
			}
		}),

		protocols: z.object({
			wap: z.object({
				version: z.string().default("v0")
					.describe("Version of the Wallet Authentication Protocol (WAP) used to obtain wallet information and signatures."),
			}).prefault({}),
		}).prefault({}).describe("Protocols configuration."),

		oid4vci: z.object({
			statusListTtlSeconds: z.number().int().positive().default(300)
				.describe("How long, in seconds, wallets and verifiers may cache a status list token (ttl claim)."),
			statusListValiditySeconds: z.number().int().positive().default(86400)
				.describe("Validity, in seconds, of a status list token (exp claim). Tokens are re-signed before they expire."),
			cleanupCronExpression: z.string().default('*/5 * * * *')
				.refine((expression) => {
					try {
						new CronTime(expression);
						return true;
					} catch {
						return false;
					}
				}, "Invalid cron expression.")
				.describe("Cron expression defining how often expired credential offers and nonces are purged."),
		}).prefault({}).describe("OpenID4VCI credential issuance settings."),

		kms: z.object({
			servers: z.array(z.object({
				name: z.string().min(1).describe("Name shown in the wallet creation form."),
				url: z.string().refine((value) => {
					try {
						return ['http:', 'https:'].includes(new URL(value.trim()).protocol);
					} catch {
						return false;
					}
				}, "The KMS URL must be a valid http(s) URL.")
					.transform((value) => new URL(value.trim()).toString().replace(/\/+$/, ''))
					.describe("Base URL of the Carmentis KMS."),
			})).default([]).describe("Carmentis KMS servers that can hold the key of a wallet."),
		}).prefault({}).describe("Carmentis KMS configuration."),

		paths: z.object({
			home: z.string().default(join(process.cwd(), 'operator'))
				.describe("Base directory for all relative paths."),
			init_token: z.string().default("admin-token.txt")
				.describe("Path to the initialization token file used for first-time setup."),
			db_encryption_key: z.string().default("db-encryption-key.txt")
				.describe("Path where the database encryption key is stored."),
			jwt_secret: z.string().default('jwt-secret.txt')
				.describe("Path to the JWT secret file."),
		}).prefault({}).describe("Filesystem paths configuration."),
	}).describe("Operator configuration, encapsulating server, database, protocols, and paths settings."),
});

export type OperatorConfig = z.infer<typeof ConfigSchema>;
