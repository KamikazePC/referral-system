import {
  Controller,
  Post,
  Body,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { TradeService } from '../trade/trade.service';
import { WebhookSignatureGuard } from './webhook-signature.guard';
import {
  TradeWebhookDto,
  TradeWebhookResponseDto,
} from './dto/trade-webhook.dto';
import { ProcessTradeDto } from '../trade/dto/process-trade.dto';

@Controller('api/webhook')
export class WebhookController {
  constructor(private readonly tradeService: TradeService) {}

  @Post('trade')
  @UseGuards(WebhookSignatureGuard)
  @Throttle({ default: { limit: 30, ttl: 1000 } }) // 30 req/sec
  @HttpCode(HttpStatus.OK)
  async processTrade(
    @Body() dto: TradeWebhookDto,
  ): Promise<TradeWebhookResponseDto> {
    // Map webhook DTO to ProcessTradeDto
    const processDto: ProcessTradeDto = {
      userId: dto.userId,
      network: dto.network,
      token: dto.token,
      volume: dto.volume,
      feePaid: dto.feePaid,
      occurredAt: new Date(dto.occurredAt),
      externalId: dto.tradeId,
    };

    const trade =
      await this.tradeService.processTradeWithIdempotency(processDto);

    const tradeWithBundle = trade as typeof trade & {
      feeBundle?: { id: string };
    };

    return {
      processed: true,
      bundleId: tradeWithBundle.feeBundle?.id || '',
    };
  }
}
