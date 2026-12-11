import { Logger, MiddlewareConsumer, Module, NestModule, OnApplicationBootstrap } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OperatorApiModule } from './OperatorApiModule';
import { OperatorConfigModule } from './config/OperatorConfigModule';
import DataSourceOptions from './database/DataSourceOptions';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { CryptoSignatureController } from './controllers/crypto/CryptoSignatureController';
import { WalletCryptoController } from './controllers/wallet/WalletCryptoController';
import { JwtModule } from '@nestjs/jwt';
import { EnvService } from './services/EnvService';
import { OperatorConfigService } from './config/services/operator-config.service';
import { AnchorRequestEntity } from './entities/AnchorRequestEntity';
import { UserEntity } from './entities/UserEntity';
import { DeskAuthChallengeEntity } from './entities/DeskAuthChallengeEntity';
import { InvitationEntity } from './entities/InvitationEntity';
import { ApiKeyEntity } from './entities/ApiKeyEntity';
import { WalletEntity } from './entities/WalletEntity';
import { ApplicationEntity } from './entities/ApplicationEntity';
import { OrganizationEntity } from './entities/OrganizationEntity';
import { SettingEntity } from './entities/SettingEntity';
import { ApplicationLedgerService } from './services/ApplicationLedgerService';
import { OperatorAdminUiApplicationLedgerController } from './controllers/operator-admin-ui/OperatorAdminUiApplicationLedgerController';
import { SettingsService } from './services/SettingsService';
import { OperatorAdminUiSettingsController } from './controllers/operator-admin-ui/OperatorAdminUiSettingsController';
import { CryptoService } from './services/CryptoService';
import { WalletAnchoringRequestService } from './services/wallet-anchoring-request.service';
import { EncryptionService } from './services/EncryptionService';
import { ApiKeyService } from './services/ApiKeyService';
import { UserService } from './services/UserService';
import { ApplicationService } from './services/ApplicationService';
import { WalletService } from './services/WalletService';
import { OrganizationService } from './services/OrganizationService';
import { CatalogService } from './services/CatalogService';
import { OnChainPublicationService } from './services/OnChainPublicationService';
import { IndexerService } from './indexer/IndexerService';
import { WalletBalanceService } from './services/WalletBalanceService';
import ChainService from './services/ChainService';
import { AnchorRequestService } from './services/AnchorRequestService';
import { DeskAuthChallengeService } from './services/DeskAuthChallengeService';
import { AnchorRequestStatusCronService } from './services/AnchorRequestStatusCronService';
import { CarmentisDeskAuthService } from './services/CarmentisDeskAuthService';
import { InvitationService } from './services/InvitationService';
import { RegistrationService } from './services/RegistrationService';
import { ProofService } from './services/ProofService';
import { APP_GUARD, HttpAdapterHost } from '@nestjs/core';
import { EncryptionServiceProxy } from './shared/transformers/EncryptionServiceProxy';
import { CorsMiddleware } from './middlewares/CorsMiddleware';
import { CryptoController } from './controllers/crypto/CryptoController';
import { VerifiableCredentialController } from './controllers/VerifiableCredentialController';
import { WalletApplicationLedgerController } from './controllers/wallet/WalletApplicationLedgerController';
import { HealthController } from './controllers/HealthController';
import { ProtocolWiapV1Controller } from './controllers/ProtocolWiapV1Controller';
import { AnchorRequestController } from './controllers/AnchorRequestController';
import { ChainController } from './controllers/ChainController';
import { PdfController } from './controllers/pdf/PdfController';
import { AuthGuard } from './guards/AuthGuard';
import { SameOriginGuard } from './guards/SameOriginGuard';
import { PrivateKeyService } from './services/PrivateKeyService';
import { KmsService } from './services/KmsService';
import { JsonSignatureService } from './services/JsonSignatureService';
import { PrivateKeyEntity } from './entities/PrivateKeyEntity';
import { WalletByIdPipe } from './pipes/WalletByIdPipe';
import { ExtractPrivateSignatureKeyFromWallet } from './pipes/ExtractPrivateSignatureKeyFromWallet';
import { ExtractPublicSignatureKeyFromWallet } from './pipes/ExtractPublicSignatureKeyFromWallet';
import { AuthTokenService } from './services/AuthTokenService';
import { OperatorAdminUiAuthController } from './controllers/operator-admin-ui/OperatorAdminUiAuthController';
import { OperatorAdminUiSetupController } from './controllers/operator-admin-ui/OperatorAdminUiSetupController';
import { OperatorAdminUiInvitationController } from './controllers/operator-admin-ui/OperatorAdminUiInvitationController';
import { OperatorAdminUiAccountController } from './controllers/operator-admin-ui/OperatorAdminUiAccountController';
import { OperatorAdminUiDashboardController } from './controllers/operator-admin-ui/OperatorAdminUiDashboardController';
import { OperatorAdminUiWalletController } from './controllers/operator-admin-ui/OperatorAdminUiWalletController';
import { OperatorAdminUiApplicationController } from './controllers/operator-admin-ui/OperatorAdminUiApplicationController';
import { OperatorAdminUiOrganizationController } from './controllers/operator-admin-ui/OperatorAdminUiOrganizationController';
import { OperatorAdminUiUserController } from './controllers/operator-admin-ui/OperatorAdminUiUserController';
import { OperatorAdminUiApiKeyController } from './controllers/operator-admin-ui/OperatorAdminUiApiKeyController';
import { HomeController } from './controllers/HomeController';
import { WalletResolverController } from './controllers/wallet/WalletResolverController';
import { ResolverHandler } from './utils/resolver/ResolverHandler';
import { ResolutionProofToPdf } from './utils/pdf/ResolutionProofToPdf';
import { WalletController } from './controllers/wallet/WalletController';
import { WalletApplicationController } from './controllers/wallet/WalletApplicationController';
import { WalletOrganizationController } from './controllers/wallet/WalletOrganizationController';

@Module({
	imports: [
		OperatorConfigModule,
		JwtModule.registerAsync({
			imports: [OperatorConfigModule],
			inject: [EnvService, OperatorConfigService],
			useFactory: async (envService: EnvService, config: OperatorConfigService) => ({
				secret: await envService.getOrCreateJwtSecret(),
				signOptions: { expiresIn: config.getJwtTokenValidity() },
			}),
		}),
		TypeOrmModule.forFeature([
			AnchorRequestEntity,
			UserEntity,
			DeskAuthChallengeEntity,
			InvitationEntity,
			ApiKeyEntity,
			WalletEntity,
			PrivateKeyEntity,
			ApplicationEntity,
			OrganizationEntity,
			SettingEntity,
		]),
		ScheduleModule.forRoot(),
		ThrottlerModule.forRoot({
			throttlers: [
				{
					ttl: 60000,
					limit: 1000,
				},
			],
		}),
		TypeOrmModule.forRoot(DataSourceOptions),
	],
	providers: [
		// services
		CryptoService,
		EnvService,
		WalletAnchoringRequestService,
		EncryptionService,
		ApiKeyService,
		UserService,
		SettingsService,
		ApplicationLedgerService,
		ApplicationService,
		OrganizationService,
		CatalogService,
		OnChainPublicationService,
		IndexerService,
		WalletBalanceService,
		WalletService,
		PrivateKeyService,
		KmsService,
		JsonSignatureService,
		ChainService,
		AnchorRequestService,
		DeskAuthChallengeService,
		AnchorRequestStatusCronService,
		CarmentisDeskAuthService,
		InvitationService,
		RegistrationService,
		AuthTokenService,
		ProofService,
		ResolverHandler,
		ResolutionProofToPdf,

		// pipes
		WalletByIdPipe,
		ExtractPrivateSignatureKeyFromWallet,
		ExtractPublicSignatureKeyFromWallet,

		// guards & interceptors
		{
			provide: APP_GUARD,
			useClass: SameOriginGuard,
		},
		{
			provide: APP_GUARD,
			useClass: AuthGuard,
		},
	],
	controllers: [
		HomeController,
		// admin UI controllers
		OperatorAdminUiAuthController,
		OperatorAdminUiSetupController,
		OperatorAdminUiInvitationController,
		OperatorAdminUiAccountController,
		OperatorAdminUiSettingsController,
		OperatorAdminUiWalletController,
		OperatorAdminUiOrganizationController,
		OperatorAdminUiApplicationController,
		OperatorAdminUiApplicationLedgerController,
		OperatorAdminUiUserController,
		OperatorAdminUiApiKeyController,
		OperatorAdminUiDashboardController,

		// additional controllers
		ChainController,
		ProtocolWiapV1Controller,
		AnchorRequestController,
		HealthController,
		WalletApplicationLedgerController,
		VerifiableCredentialController,
		CryptoController,
		CryptoSignatureController,
		WalletCryptoController,
		WalletResolverController,
		WalletOrganizationController,
		WalletApplicationController,
		WalletController,
		PdfController,
	]
})
export class AppModule implements NestModule, OnApplicationBootstrap {
	private logger = new Logger();

	constructor(
		private readonly encryptionService: EncryptionService,
		private readonly config: OperatorConfigService,
		private readonly httpAdapterHost: HttpAdapterHost,
	) {}

	onApplicationBootstrap() {
		const httpServer = this.httpAdapterHost.httpAdapter.getHttpServer();

		const infoMessage = () => {
			// display the parameters
			const {relayUrl} = this.config.getDeskAuthConfig();
			const {origin, methods} = this.config.getCorsConfig();
			const {checkCronExpression, submittedTimeoutSeconds} = this.config.getAnchoringConfig();
			const servers = this.config.getKmsServers();
			this.logger.log(`Relay URL: ${relayUrl}`)
			this.logger.log(`CORS config: ${origin}, ${methods}`)
			this.logger.log(`Anchoring check every: ${checkCronExpression}, submitted timeout: ${submittedTimeoutSeconds}`)
			this.logger.log(`KMS servers: ${servers.map(s => s.url).join(", ")}`)


			const address = httpServer.address();
			const sep = "-".repeat(64);
			this.logger.log([
				"Operator is running, displaying welcome message",
				sep,
				"The Operator server is running, you can now configure it at:",
				`http://localhost:${address.port}`,
				sep
			].join("\n"));
		}

		if (httpServer.listening) {
			infoMessage();
		} else {
			httpServer.once('listening', () => infoMessage());
		}
    }

	onModuleInit() {
		EncryptionServiceProxy.setInstance(this.encryptionService);
	}

	configure(consumer: MiddlewareConsumer) {
		consumer
			.apply(CorsMiddleware)
			.forRoutes('*');

	}
}
