import { Module } from '@nestjs/common';
import { TradeModule } from '../trade/trade.module';
import { WebhookController } from './webhook.controller';
import { WebhookSignatureGuard } from './webhook-signature.guard';

@Module({
  imports: [TradeModule],
  controllers: [WebhookController],
  providers: [WebhookSignatureGuard],
})
export class WebhookModule {}

