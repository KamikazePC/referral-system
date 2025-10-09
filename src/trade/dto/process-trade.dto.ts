import { Network, Token } from '../../../generated/prisma';

export class ProcessTradeDto {
  userId: string;
  network: Network;
  token: Token;
  volume: string; // Decimal as string
  feePaid: string; // Decimal as string
  occurredAt: Date;
  externalId?: string;
}
