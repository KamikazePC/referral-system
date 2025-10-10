import { Module } from '@nestjs/common';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { ReferralModule } from './referral/referral.module';
import { ProfileModule } from './profile/profile.module';
import { TradeModule } from './trade/trade.module';
import { FeeBundlingModule } from './fee-bundling/fee-bundling.module';
import { ClaimsModule } from './claims/claims.module';
import { WebhookModule } from './webhook/webhook.module';
import { PerformanceModule } from './performance/performance.module';

@Module({
  imports: [
    // Rate limiting: 60 req/min per user globally
    ThrottlerModule.forRoot([
      {
        ttl: 60000, // 60 seconds
        limit: 60, // 60 requests
      },
    ]),
    PrismaModule,
    AuthModule,
    ReferralModule,
    ProfileModule,
    TradeModule,
    FeeBundlingModule,
    ClaimsModule,
    WebhookModule,
    PerformanceModule, // Performance monitoring (disabled in production)
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
