import { DynamicModule, Global, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AdminController } from './modules/admin/admin.controller';
import { AdminActionsController, AdminGatesController, AdminOrgsController, AdminSettingsController, AdminStaffController }
  from './modules/admin/admin.controllers';
import { ActionRegistry } from './modules/admin/actions/action-registry';
import { AdminActionsService } from './modules/admin/actions/admin-actions.service';
import { EligibilityService } from './modules/admin/actions/eligibility.service';
import { CoreActions } from './modules/admin/core-actions';
import { ApplicationsService } from './modules/aggregator-onboarding/applications.service';
import { CapabilityService } from './modules/aggregator-onboarding/capability.service';
import { OnboardingActions } from './modules/aggregator-onboarding/onboarding-actions';
import { AdminOnboardingController, ApplicationsController, FoundingCertificateJob }
  from './modules/aggregator-onboarding/onboarding.controllers';
import { AdminCollectionsController, CollectionExportsController, CollectionsController }
  from './modules/collections/collections.controller';
import { CollectionsService } from './modules/collections/collections.service';
import { FraudFlagsController, FraudFlagsService } from './modules/compliance/fraud-flags.service';
import { CollectionSettlementsController, DealSettlementsController, SettlementsController, SettlementsService }
  from './modules/settlements/settlements.service';
import { InventoryActions } from './modules/inventory/inventory-actions';
import { AdminInventoryController, LotsController, StorageController } from './modules/inventory/inventory.controller';
import { InventoryService } from './modules/inventory/inventory.service';
import { MarketplaceController, OffersController, OffersService } from './modules/marketplace/offers.service';
import { CommissionActions } from './modules/commission/commission-actions';
import { AdminCommissionController, CommissionController } from './modules/commission/commission.controller';
import { CommissionRulesService } from './modules/commission/commission-rules.service';
import { CommissionService } from './modules/commission/commission.service';
import { DealFulfilmentService } from './modules/dealpass/deal-fulfilment.service';
import { DealsController } from './modules/dealpass/deals.controller';
import { DealsService } from './modules/dealpass/deals.service';
import { DeterminationService } from './modules/dealpass/determination.service';
import { RelatedPartyService } from './modules/dealpass/related-party.service';
import { VersionHashService } from './modules/dealpass/version-hash.service';
import { AdminFilesController, FilesController } from './modules/files/files.controller';
import { OrgActions } from './modules/organizations/org-actions';
import { AdminVerificationController, OrgVerificationController } from './modules/organizations/verification.controller';
import { VerificationService } from './modules/organizations/verification.service';
import { FilesService } from './modules/files/files.service';
import { GatesService } from './modules/gates/gates.service';
import { AuthController } from './modules/identity/auth.controller';
import { AuthService } from './modules/identity/auth.service';
import { MeController } from './modules/identity/me.controller';
import { ReauthService } from './modules/identity/reauth.service';
import { MfaService } from './modules/identity/mfa.service';
import { OrgsController } from './modules/organizations/orgs.controller';
import { OrgsService } from './modules/organizations/orgs.service';
import { SettingsService } from './modules/settings/settings.service';
import { AuditService } from './platform/audit.service';
import { APP_CONFIG, AppConfig } from './platform/config';
import { CryptoService } from './platform/crypto.service';
import { GlobalExceptionFilter } from './platform/errors';
import { AuthGuard, IpRateLimitGuard, PolicyGuard } from './platform/guards';
import { IdempotencyInterceptor } from './platform/idempotency.interceptor';
import { JobsService } from './platform/jobs.service';
import { MailService } from './platform/mail.service';
import { HealthController } from './platform/health.controller';
import { SmsService } from './platform/sms.service';
import { CaptchaService } from './platform/captcha.service';
import { OtpService } from './modules/identity/otp.service';
import { AdminFinanceController, CommissionFinanceController } from './modules/commission/finance.controller';
import { FinanceService } from './modules/commission/finance.service';
import { FinanceActions } from './modules/commission/finance-actions';
import { ReconciliationService } from './modules/commission/reconciliation.service';
import { OverdueLadderService } from './modules/commission/overdue-ladder.service';
import { AcademyActions } from './modules/academy/academy-actions';
import { AcademyAdminService } from './modules/academy/academy-admin.service';
import { AcademyController, AdminAcademyController, PublicCertificatesController } from './modules/academy/academy.controller';
import { AcademyService } from './modules/academy/academy.service';
import { AcademyPaymentsController, AcademyWebhookController, AdminAcademyPaymentsController } from './modules/academy-payments/academy-payments.controller';
import { AcademyPaymentsService } from './modules/academy-payments/academy-payments.service';
import { SettlementImportService } from './modules/academy-payments/settlement-import.service';
import { AcademyGatewayProvider } from './modules/academy-payments/gateway';
import { IntegrityService } from './modules/reporting/integrity.service';
import { AdminAuditController, AdminReportsController } from './modules/reporting/reports.controller';
import { ReportsService } from './modules/reporting/reports.service';
import { DisputeActions } from './modules/disputes/dispute-actions';
import { AdminDisputesController, DisputesController } from './modules/disputes/disputes.controller';
import { DisputesService } from './modules/disputes/disputes.service';
import { PrismaService } from './platform/prisma.service';
import { RateLimitService } from './platform/rate-limit.service';
import { TokenService } from './platform/token.service';

@Global()
@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        AuthController, MeController, OrgsController, OrgVerificationController, FilesController, ApplicationsController,
        AdminController, AdminActionsController, AdminStaffController, AdminSettingsController, AdminOrgsController, AdminGatesController,
        AdminVerificationController, AdminFilesController, FraudFlagsController, AdminOnboardingController,
        CollectionsController, CollectionExportsController, AdminCollectionsController, CollectionSettlementsController, SettlementsController,
        StorageController, LotsController, AdminInventoryController, OffersController, MarketplaceController,
        DealsController, DealSettlementsController, CommissionController, AdminCommissionController, HealthController,
        AdminFinanceController, CommissionFinanceController, DisputesController, AdminDisputesController,
        AdminReportsController, AdminAuditController,
        AcademyController, PublicCertificatesController, AdminAcademyController, AcademyPaymentsController, AcademyWebhookController,
        AdminAcademyPaymentsController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        PrismaService,
        CryptoService,
        AuditService,
        MailService,
        SmsService,
        CaptchaService,
        OtpService,
        RateLimitService,
        TokenService,
        JobsService,
        AuthService,
        ReauthService,
        MfaService,
        OrgsService,
        FilesService,
        SettingsService,
        GatesService,
        ActionRegistry,
        EligibilityService,
        AdminActionsService,
        CoreActions,
        FraudFlagsService,
        VerificationService,
        OrgActions,
        CapabilityService,
        ApplicationsService,
        OnboardingActions,
        FoundingCertificateJob,
        CollectionsService,
        SettlementsService,
        InventoryService,
        InventoryActions,
        OffersService,
        CommissionRulesService,
        CommissionService,
        CommissionActions,
        FinanceService,
        FinanceActions,
        ReconciliationService,
        OverdueLadderService,
        DisputesService,
        DisputeActions,
        ReportsService,
        IntegrityService,
        AcademyGatewayProvider,
        AcademyService,
        AcademyAdminService,
        AcademyPaymentsService,
        SettlementImportService,
        AcademyActions,
        DeterminationService,
        VersionHashService,
        RelatedPartyService,
        DealsService,
        DealFulfilmentService,
        // Guard order matters: IP rate limit → authentication → org/staff policy (§5.1).
        { provide: APP_GUARD, useClass: IpRateLimitGuard },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: PolicyGuard },
        { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
        { provide: APP_FILTER, useClass: GlobalExceptionFilter },
      ],
      exports: [PrismaService, MailService],
    };
  }
}
