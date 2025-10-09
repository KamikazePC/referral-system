import { Module } from '@nestjs/common';
import { TradeService } from './trade.service';
import { FeeBundlingModule } from '../fee-bundling/fee-bundling.module';

@Module({
  imports: [FeeBundlingModule],
  providers: [TradeService],
  exports: [TradeService],
})
export class TradeModule {}

