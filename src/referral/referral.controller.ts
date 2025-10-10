import {
  Controller,
  Post,
  Get,
  Body,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  Param,
  HttpException,
} from '@nestjs/common';
import { ReferralService } from './referral.service';
import { ClaimsService } from '../claims/claims.service';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { RegisterUserDto } from './dto/register-user.dto';
import { RegisterResponseDto } from './dto/register-response.dto';
import { LoginDto, LoginResponseDto } from './dto/login.dto';
import { GenerateReferralResponseDto } from './dto/generate-referral.dto';
import { NetworkQueryDto, NetworkResponseDto } from './dto/network-query.dto';
import { EarningsQueryDto } from './dto/earnings-query.dto';
import { EarningsResponseDto } from './dto/earnings-response.dto';
import { ClaimDto, ClaimResponseDto } from './dto/claim.dto';
import { TradesQueryDto } from './dto/trades-query.dto';
import { TradesResponseDto, TradeItemDto } from './dto/trades-response.dto';
import { TradeService } from '../trade/trade.service';
import { Decimal } from '@prisma/client/runtime/library';

@Controller('api/referral')
export class ReferralController {
  constructor(
    private readonly referralService: ReferralService,
    private readonly claimsService: ClaimsService,
    private readonly tradeService: TradeService,
  ) {}

  @Post('generate')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  async generateReferralCode(
    @CurrentUser() userId: string,
  ): Promise<GenerateReferralResponseDto> {
    return await this.referralService.generateOrGetCode(userId);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() dto: LoginDto): Promise<LoginResponseDto> {
    const user = await this.referralService.login(dto.email);

    return {
      userId: user.id,
      password: user.password,
      email: user.email,
    };
  }

  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  async register(@Body() dto: RegisterUserDto): Promise<RegisterResponseDto> {
    const { user, referrer } = await this.referralService.register(
      dto.email,
      dto.password,
      dto.referralCode,
    );

    return {
      userId: user.id,
      password: user.password,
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

  @Get('trades')
  @UseGuards(AuthGuard)
  async listTrades(
    @CurrentUser() userId: string,
    @Query() query: TradesQueryDto,
  ): Promise<TradesResponseDto> {
    const take = query.limit ?? 50;
    const cursorDate = query.cursor ? new Date(query.cursor) : undefined;

    const trades = await this.tradeService.getTradesByUserCursor(
      userId,
      cursorDate,
      take,
      query.network, // Add this parameter
    );

    // Handle case where trades might be undefined
    if (!trades) {
      return {
        items: [],
        page: {
          cursor: null,
          next: false,
        },
      };
    }

    const items: TradeItemDto[] = trades.map((t) => ({
      id: t.id,
      occurredAt: t.occurredAt.toISOString(),
      network: String(t.network),
      token: String(t.token),
      volume: (t.volume as unknown as Decimal).toString(),
      feePaid: (t.feePaid as unknown as Decimal).toString(),
      externalId: t.externalId,
      processed: t.processed,
    }));

    const nextCursor =
      trades.length > 0
        ? trades[trades.length - 1].occurredAt.toISOString()
        : null;
    const next = trades.length === take;

    return {
      items,
      page: {
        cursor: nextCursor,
        next,
      },
    };
  }

  @Get('trades/:id')
  @UseGuards(AuthGuard)
  async getTradeById(
    @CurrentUser() userId: string,
    @Param('id') tradeId: string,
  ): Promise<TradeItemDto> {
    const trade = await this.tradeService.getTradeWithDetails(tradeId);

    if (!trade) {
      throw new HttpException(
        { message: 'Trade not found', statusCode: 404 },
        HttpStatus.NOT_FOUND,
      );
    }

    // Verify the trade belongs to the authenticated user
    if (trade.userId !== userId) {
      throw new HttpException(
        { message: 'Forbidden', statusCode: 403 },
        HttpStatus.FORBIDDEN,
      );
    }

    return {
      id: trade.id,
      occurredAt: trade.occurredAt.toISOString(),
      network: String(trade.network),
      token: String(trade.token),
      volume: (trade.volume as unknown as Decimal).toString(),
      feePaid: (trade.feePaid as unknown as Decimal).toString(),
      externalId: trade.externalId,
      processed: trade.processed,
    };
  }
}
