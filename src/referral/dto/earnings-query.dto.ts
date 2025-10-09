import { IsDateString, IsEnum, IsOptional } from 'class-validator';
import { CommissionLevel } from '../../../generated/prisma';

export class EarningsQueryDto {
  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsEnum(CommissionLevel)
  level?: CommissionLevel;
}
