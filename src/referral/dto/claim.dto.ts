import { IsString, Matches } from 'class-validator';

export class ClaimDto {
  @IsString()
  @Matches(/^\d+$/, { message: 'amount must be a positive integer string' })
  amount: string;
}

export class ClaimResponseDto {
  ok: boolean;
  newClaimable: string;
  claimId: string;
}

