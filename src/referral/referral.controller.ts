import {
  Controller,
  Post,
  Get,
  Body,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ReferralService } from './referral.service';
import { ClaimsService } from '../claims/claims.service';
import { AuthGuard } from '../auth/auth.guard';
import { OptionalAuthGuard } from '../auth/optional-auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { RegisterUserDto } from './dto/register-user.dto';
import { RegisterResponseDto } from './dto/register-response.dto';
import { GenerateReferralResponseDto } from './dto/generate-referral.dto';
import { NetworkQueryDto, NetworkResponseDto } from './dto/network-query.dto';
import { EarningsQueryDto } from './dto/earnings-query.dto';
import { EarningsResponseDto } from './dto/earnings-response.dto';
import { ClaimDto, ClaimResponseDto } from './dto/claim.dto';

@Controller('api/referral')
export class ReferralController {
  constructor(
    private readonly referralService: ReferralService,
    private readonly claimsService: ClaimsService,
  ) {}

  @Post('generate')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  async generateReferralCode(
    @CurrentUser() userId: string,
  ): Promise<GenerateReferralResponseDto> {
    return await this.referralService.generateOrGetCode(userId);
  }

  @Post('register')
  @UseGuards(OptionalAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  async register(@Body() dto: RegisterUserDto): Promise<RegisterResponseDto> {
    const { user, referrer } = await this.referralService.register(
      dto.email,
      dto.referralCode,
    );

    return {
      userId: user.id,
      apiKey: user.apiKey,
      referrer,
    };
  }

  @Get('network')
  @UseGuards(AuthGuard)
  async getNetwork(
    @CurrentUser() userId: string,
    @Query() query: NetworkQueryDto,
  ): Promise<NetworkResponseDto> {
    return await this.referralService.getNetwork(
      userId,
      query.depth,
      query.cursor,
      query.limit,
    );
  }

  @Get('earnings')
  @UseGuards(AuthGuard)
  async getEarnings(
    @CurrentUser() userId: string,
    @Query() query: EarningsQueryDto,
  ): Promise<EarningsResponseDto> {
    return await this.referralService.getEarnings(userId, {
      from: query.from,
      to: query.to,
      level: query.level,
    });
  }

  @Post('claim')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  async claim(
    @CurrentUser() userId: string,
    @Body() dto: ClaimDto,
  ): Promise<ClaimResponseDto> {
    return await this.claimsService.createClaim(userId, dto.amount);
  }
}

