import {
  Controller,
  Post,
  Body,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { TradeService, TradeWithDetails } from '../trade/trade.service';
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
    // Debug logging
    console.log('=== WEBHOOK RECEIVED ===');
    console.log('DTO:', JSON.stringify(dto, null, 2));
    console.log('DTO type:', typeof dto);
    console.log('DTO keys:', dto ? Object.keys(dto) : 'dto is undefined');
    console.log('feePaid:', dto?.feePaid);
    console.log('=====================');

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

    // Fetch detailed trade information
    const detailedTrade: TradeWithDetails | null =
      await this.tradeService.getTradeWithDetails(trade.id);

    console.log('=== TRADE PROCESSED ===');
    console.log('Trade ID:', trade.id);
    console.log('Bundle ID:', tradeWithBundle.feeBundle?.id);
    console.log('========================');

    return {
      processed: true,
      bundleId: tradeWithBundle.feeBundle?.id || '',
      trade: detailedTrade
        ? {
            id: detailedTrade.id,
            userId: detailedTrade.userId,
            network: detailedTrade.network,
            token: detailedTrade.token,
            volume: detailedTrade.volume.toString(),
            feePaid: detailedTrade.feePaid.toString(),
            occurredAt: detailedTrade.occurredAt.toISOString(),
            externalId: detailedTrade.externalId || '',
          }
        : undefined,
      feeDistribution: detailedTrade?.feeBundle
        ? {
            treasury: detailedTrade.feeBundle.treasuryAmt.toString(),
            cashback: detailedTrade.feeBundle.cashbackAmt.toString(),
            commissions: detailedTrade.feeBundle.commissionsAmt.toString(),
            beneficiaries: detailedTrade.feeBundle.commissions?.map(
              (c: {
                beneficiaryId: string;
                level: string;
                amount: { toString: () => string };
              }) => ({
                userId: c.beneficiaryId,
                level: c.level,
                amount: c.amount.toString(),
              }),
            ),
          }
        : undefined,
    };
  }
}
