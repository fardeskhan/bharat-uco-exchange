import { DynamicModule, Global, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AdminController } from './modules/admin/admin.controller';
import { AuthController } from './modules/identity/auth.controller';
import { AuthService } from './modules/identity/auth.service';
import { MeController } from './modules/identity/me.controller';
import { OrgsController } from './modules/organizations/orgs.controller';
import { OrgsService } from './modules/organizations/orgs.service';
import { AuditService } from './platform/audit.service';
import { APP_CONFIG, AppConfig } from './platform/config';
import { CryptoService } from './platform/crypto.service';
import { GlobalExceptionFilter } from './platform/errors';
import { AuthGuard, IpRateLimitGuard, PolicyGuard } from './platform/guards';
import { IdempotencyInterceptor } from './platform/idempotency.interceptor';
import { MailService } from './platform/mail.service';
import { PrismaService } from './platform/prisma.service';
import { RateLimitService } from './platform/rate-limit.service';
import { TokenService } from './platform/token.service';

@Global()
@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      controllers: [AuthController, MeController, OrgsController, AdminController],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        PrismaService,
        CryptoService,
        AuditService,
        MailService,
        RateLimitService,
        TokenService,
        AuthService,
        OrgsService,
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
