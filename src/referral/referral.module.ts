import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { ClaimsModule } from '../claims/claims.module';
import { ReferralService } from './referral.service';
import { ReferralController } from './referral.controller';
import { TradeModule } from '../trade/trade.module';

@Module({
  imports: [PrismaModule, AuthModule, ClaimsModule, TradeModule],
  controllers: [ReferralController],
  providers: [ReferralService],
  exports: [ReferralService],
})
export class ReferralModule {}
