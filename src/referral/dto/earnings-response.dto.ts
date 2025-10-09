export class EarningsSummaryDto {
  claimable: string;
  claimed: string;
}

export class EarningsByLevelDto {
  level: string;
  count: number;
  amount: string;
}

export class EarningsByRefereeDto {
  userId: string;
  email: string;
  level: string;
  amount: string;
  lastTradeAt: string | null;
}

export class EarningsResponseDto {
  summary: EarningsSummaryDto;
  byLevel: EarningsByLevelDto[];
  byReferee: EarningsByRefereeDto[];
}

