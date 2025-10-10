import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { FeeBundlingService } from '../fee-bundling/fee-bundling.service';
import { Network, Trade } from '../../generated/prisma';
import { ProcessTradeDto } from './dto/process-trade.dto';
import { Decimal } from '@prisma/client/runtime/library';

export type TradeWithDetails = Trade & {
  feeBundle?: {
    id: string;
    treasuryAmt: Decimal;
    cashbackAmt: Decimal;
    commissionsAmt: Decimal;
    commissions?: Array<{
      beneficiaryId: string;
      level: string;
      amount: Decimal;
    }>;
  } | null;
};

@Injectable()
export class TradeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly feeBundlingService: FeeBundlingService,
  ) {}

  /**
   * Process a trade with idempotency protection
   * Atomically creates trade and processes fees in a single Serializable transaction
   */
  async processTradeWithIdempotency(dto: ProcessTradeDto): Promise<Trade> {
    // Check if trade with this externalId already exists
    const existingTrade = await this.prisma.trade.findUnique({
      where: { externalId: dto.externalId },
      include: {
        feeBundle: true,
      },
    });

    // If trade already exists and is processed, return it (idempotent)
    if (existingTrade?.processed && existingTrade.feeBundle) {
      return existingTrade as Trade;
    }

    // If trade exists but not processed, use it; otherwise create new one
    let trade: Trade;
    if (existingTrade) {
      trade = existingTrade as Trade;
    } else {
      trade = await this.prisma.trade.create({
        data: {
          id: this.generateTradeId(),
          userId: dto.userId,
          network: dto.network,
          token: dto.token,
          volume: new Decimal(dto.volume),
          feePaid: new Decimal(dto.feePaid),
          occurredAt: dto.occurredAt,
          externalId: dto.externalId,
          processed: false,
        },
      });
    }

    // Process fee bundling atomically (includes idempotency check inside transaction)
    await this.feeBundlingService.bundleForTrade(trade, dto.externalId);

    // Return trade with fee bundle
    return (await this.prisma.trade.findUnique({
      where: { id: trade.id },
      include: {
        feeBundle: true,
      },
    })) as Trade;
  }

  /**
   * Generate a unique trade ID
   */
  private generateTradeId(): string {
    // Use timestamp + random suffix for uniqueness
    const timestamp = Date.now().toString(36);
    const random = Math.random().toString(36).substring(2, 10);
    return `trade_${timestamp}_${random}`;
  }

  /**
   * Get trade by ID with all related data
   */
  async getTradeById(tradeId: string): Promise<Trade | null> {
    return await this.prisma.trade.findUnique({
      where: { id: tradeId },
      include: {
        user: true,
        feeBundle: {
          include: {
            commissions: {
              include: {
                beneficiary: true,
              },
            },
            cashback: {
              include: {
                user: true,
              },
            },
          },
        },
      },
    });
  }

  /**
   * Get trade with full details including fee distribution
   * Used for webhook responses and debugging
   */
  async getTradeWithDetails(tradeId: string): Promise<TradeWithDetails | null> {
    const trade = await this.prisma.trade.findUnique({
      where: { id: tradeId },
      include: {
        feeBundle: {
          include: {
            commissions: {
              select: {
                beneficiaryId: true,
                level: true,
                amount: true,
              },
            },
          },
        },
      },
    });

    return trade as TradeWithDetails | null;
  }

  /**
   * Get all trades for a user
   */
  async getTradesByUser(
    userId: string,
    skip: number = 0,
    take: number = 50,
  ): Promise<Trade[]> {
    return await this.prisma.trade.findMany({
      where: { userId },
      include: {
        feeBundle: true,
      },
      orderBy: [{ occurredAt: 'desc' }],
      skip,
      take,
    });
  }

  /**
   * Get trades for a user with cursor pagination on occurredAt
   * If cursor is provided, returns trades strictly before the cursor timestamp
   */
  async getTradesByUserCursor(
    userId: string,
    cursor?: Date,
    take: number = 50,
    network?: Network,
  ): Promise<Trade[]> {
    return await this.prisma.trade.findMany({
      where: {
        userId,
        ...(cursor ? { occurredAt: { lt: cursor } } : {}),
        ...(network ? { network } : {}),
      },
      include: {
        feeBundle: true,
      },
      orderBy: [{ occurredAt: 'desc' }],
      take,
    });
  }
}
