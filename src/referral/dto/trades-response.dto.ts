export class TradeItemDto {
  id: string;
  occurredAt: string; // ISO date string
  network: string;
  token: string;
  volume: string; // decimal as string
  feePaid: string; // decimal as string
  externalId: string | null;
  processed: boolean;
}

export class TradesResponseDto {
  items: TradeItemDto[];
  page: {
    cursor: string | null;
    next: boolean;
  };
}
