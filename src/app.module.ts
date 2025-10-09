import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaModule } from './prisma/prisma.module';
import { ReferralModule } from './referral/referral.module';
import { ProfileModule } from './profile/profile.module';
import { TradeModule } from './trade/trade.module';
import { FeeBundlingModule } from './fee-bundling/fee-bundling.module';

@Module({
  imports: [
    PrismaModule,
    ReferralModule,
    ProfileModule,
    TradeModule,
    FeeBundlingModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
