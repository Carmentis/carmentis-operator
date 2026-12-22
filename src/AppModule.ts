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
import { MicroblockJournalService } from './services/MicroblockJournalService';
import { MicroblockJournalBackfillService } from './services/MicroblockJournalBackfillService';
import { MicroblockQueryService } from './services/MicroblockQueryService';
import { OperatorAdminUiMicroblockController } from './controllers/operator-admin-ui/OperatorAdminUiMicroblockController';
import { MicroblockConfirmationCronService } from './services/MicroblockConfirmationCronService';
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
import { KeyManagementService } from './services/KeyManagementService';
import { CertificateService } from './services/CertificateService';
import { Oid4vciAvailabilityService } from './services/oid4vci/Oid4vciAvailabilityService';
import { Oid4vciCredentialSchemaService } from './services/oid4vci/Oid4vciCredentialSchemaService';
import { Oid4vciProfileService } from './services/oid4vci/Oid4vciProfileService';
import { Oid4vciMetadataService } from './services/oid4vci/Oid4vciMetadataService';
import { Oid4vciStatusListService } from './services/oid4vci/Oid4vciStatusListService';
import { Oid4vciOfferService } from './services/oid4vci/Oid4vciOfferService';
import { Oid4vciIssuanceService } from './services/oid4vci/Oid4vciIssuanceService';
import { Oid4vciIssuedCredentialService } from './services/oid4vci/Oid4vciIssuedCredentialService';
import { Oid4vciCleanupService } from './services/oid4vci/Oid4vciCleanupService';
import { Oid4vciWellKnownController } from './controllers/oid4vci/Oid4vciWellKnownController';
import { Oid4vciProtocolController } from './controllers/oid4vci/Oid4vciProtocolController';
import { Oid4vciApiController } from './controllers/Oid4vciApiController';
import { Oid4vpApiController } from './controllers/Oid4vpApiController';
import { Oid4vpProtocolController } from './controllers/oid4vp/Oid4vpProtocolController';
import { Oid4vpProfileService } from './services/oid4vp/Oid4vpProfileService';
import { Oid4vpTrustService } from './services/oid4vp/Oid4vpTrustService';
import { Oid4vpPresentationService } from './services/oid4vp/Oid4vpPresentationService';
import { OperatorAdminUiOid4vpController } from './controllers/operator-admin-ui/OperatorAdminUiOid4vpController';
import { OperatorAdminUiKeyController } from './controllers/operator-admin-ui/OperatorAdminUiKeyController';
import { OperatorAdminUiOid4vciController } from './controllers/operator-admin-ui/OperatorAdminUiOid4vciController';
import { DESK_INTERACTION_HANDLERS } from './services/desk/DeskInteractionHandler';
import { DeskAuthenticationHandler } from './services/desk/handlers/DeskAuthenticationHandler';
import { DeskJsonSignatureHandler } from './services/desk/handlers/DeskJsonSignatureHandler';
import { DeskClientService } from './services/desk/DeskClientService';
import { DeskInteractionService } from './services/desk/DeskInteractionService';
import { DeskApiController } from './controllers/DeskApiController';
import { DeskInteractionPageController } from './controllers/desk/DeskInteractionPageController';
import { OperatorAdminUiDeskController } from './controllers/operator-admin-ui/OperatorAdminUiDeskController';
import { OidcProviderService } from './services/oidc/OidcProviderService';
import { OidcInteractionService } from './services/oidc/OidcInteractionService';
import { OidcInteractionController } from './controllers/oidc/OidcInteractionController';

/**
 * Functions of Carmentis Desk offered through the operator. To offer a new one, implement a
 * `DeskInteractionHandler` and add it here.
 */
const DESK_HANDLERS = [DeskAuthenticationHandler, DeskJsonSignatureHandler];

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
		MicroblockJournalService,
		MicroblockJournalBackfillService,
		MicroblockQueryService,
		MicroblockConfirmationCronService,
		CarmentisDeskAuthService,
		InvitationService,
		RegistrationService,
		AuthTokenService,
		ProofService,
		ResolverHandler,
		ResolutionProofToPdf,
		KeyManagementService,
		CertificateService,
		Oid4vciAvailabilityService,
		Oid4vciCredentialSchemaService,
		Oid4vciProfileService,
		Oid4vciMetadataService,
		Oid4vciStatusListService,
		Oid4vciOfferService,
		Oid4vciIssuanceService,
		Oid4vciIssuedCredentialService,
		Oid4vciCleanupService,
		Oid4vpProfileService,
		Oid4vpTrustService,
		Oid4vpPresentationService,
		...DESK_HANDLERS,
		{
			provide: DESK_INTERACTION_HANDLERS,
			useFactory: (...handlers: unknown[]) => handlers,
			inject: DESK_HANDLERS,
		},
		DeskClientService,
		DeskInteractionService,
		OidcProviderService,
		OidcInteractionService,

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
		OperatorAdminUiKeyController,
		OperatorAdminUiOid4vciController,
		OperatorAdminUiOid4vpController,
		OperatorAdminUiDeskController,
		OperatorAdminUiMicroblockController,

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
		Oid4vciApiController,
		Oid4vciWellKnownController,
		Oid4vciProtocolController,
		Oid4vpApiController,
		Oid4vpProtocolController,
		DeskApiController,
		DeskInteractionPageController,
		OidcInteractionController,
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
