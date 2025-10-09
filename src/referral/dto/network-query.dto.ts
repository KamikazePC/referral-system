import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class NetworkQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3)
  depth?: number = 3;

  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 50;
}

export class NetworkNodeDto {
  userId: string;
  level: number;
  email: string;
  joinedAt: Date;
}

export class NetworkResponseDto {
  nodes: NetworkNodeDto[];
  page: {
    cursor: string | null;
    next: boolean;
  };
}
