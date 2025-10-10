import { IsString, IsEnum, IsDateString, Matches } from 'class-validator';
import { Network, Token } from '../../../generated/prisma';

export class TradeWebhookDto {
  @IsString()
  tradeId: string;

  @IsString()
  userId: string;

  @IsString()
  @Matches(/^\d+$/, { message: 'volume must be a positive integer string' })
  volume: string;

  @IsString()
  @Matches(/^\d+$/, { message: 'feePaid must be a positive integer string' })
  feePaid: string;

  @IsEnum(Token)
  token: Token;

  @IsEnum(Network)
  network: Network;

  @IsDateString()
  occurredAt: string;
}

export class TradeWebhookResponseDto {
  processed: boolean;
  bundleId: string;
  trade?: {
    id: string;
    userId: string;
    network: string;
    token: string;
    volume: string;
    feePaid: string;
    occurredAt: string;
    externalId: string;
  };
  feeDistribution?: {
    treasury: string;
    cashback: string;
    commissions: string;
    beneficiaries?: Array<{
      userId: string;
      level: string;
      amount: string;
    }>;
  };
}
