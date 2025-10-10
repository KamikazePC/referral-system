import {
  Injectable,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { User, CommissionLevel, Prisma } from '../../generated/prisma';
import { customAlphabet } from 'nanoid';
import { Decimal } from '@prisma/client/runtime/library';

@Injectable()
export class ReferralService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Generate a unique referral code
   */
  generateCode(): string {
    // Create short alphanumeric code: 8 chars, URL-safe
    const nanoid = customAlphabet('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', 8);
    return nanoid();
  }

  /**
   * Generate or get existing referral code for a user (idempotent)
   */
  async generateOrGetCode(
    userId: string,
  ): Promise<{ referralCode: string; url: string }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { referralCode: true },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Return existing code
    return {
      referralCode: user.referralCode,
      url: `https://app.example.com/register?ref=${user.referralCode}`,
    };
  }

  /**
   * Login user by email and return password
   */
  async login(email: string): Promise<User> {
    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user;
  }

  /**
   * Register a new user with optional referral code
   * Returns user with referrer info and password
   */
  async register(
    email: string,
    password: string,
    referralCode?: string,
  ): Promise<{ user: User; referrer: { id: string; email: string } | null }> {
    // Check if email already exists
    const existing = await this.prisma.user.findUnique({
      where: { email },
    });

    if (existing) {
      throw new ConflictException('Email already registered');
    }

    let referrerId: string | undefined;
    let referrer: { id: string; email: string } | null = null;

    // If referral code provided, validate and get referrer
    if (referralCode) {
      const referrerUser = await this.prisma.user.findUnique({
        where: { referralCode },
        select: { id: true, email: true },
      });

      if (!referrerUser) {
        throw new NotFoundException('Invalid referral code');
      }

      referrerId = referrerUser.id;
      referrer = referrerUser;

      // Check for circular reference (user trying to refer themselves)
      // This is prevented by the fact that email is unique and we already checked it doesn't exist

      // Check ancestry depth - get depth of referrer's chain
      // Allow registration even if depth >= 3, but commissions will only traverse up to 3 levels
      // This is handled in the fee-bundling service, so we just allow the registration
      await this.getAncestryDepth(referrerId);
    }

    // Generate unique referral code for new user
    let newReferralCode: string;
    let isUnique = false;

    while (!isUnique) {
      newReferralCode = this.generateCode();
      const existingCode = await this.prisma.user.findUnique({
        where: { referralCode: newReferralCode },
      });
      if (!existingCode) {
        isUnique = true;
      }
    }

    // Create user
    const user = await this.prisma.user.create({
      data: {
        email,
        password,
        referralCode: newReferralCode!,
        referrerId,
      },
    });

    return { user, referrer };
  }

  /**
   * Get ancestry depth for a user
   */
  private async getAncestryDepth(userId: string): Promise<number> {
    let depth = 0;
    let currentUserId: string | null = userId;

    // Max 10 to prevent infinite loops
    while (currentUserId && depth < 10) {
      const user: { referrerId: string | null } | null =
        await this.prisma.user.findUnique({
          where: { id: currentUserId },
          select: { referrerId: true },
        });

      if (!user?.referrerId) {
        break;
      }

      currentUserId = user.referrerId;
      depth++;
    }

    return depth;
  }

  /**
   * Get referral network for a user with breadth-first pagination using recursive CTE
   * @param userId - User ID
   * @param depth - How many levels deep (1-3)
   * @param cursor - Cursor for pagination (createdAt ISO string)
   * @param limit - Pagination limit
   */
  async getNetwork(
    userId: string,
    depth: number = 3,
    cursor?: string,
    limit: number = 50,
  ): Promise<{
    nodes: Array<{
      userId: string;
      level: number;
      email: string;
      joinedAt: Date;
    }>;
    page: { cursor: string | null; next: boolean };
  }> {
    // Validate depth
    if (depth < 1 || depth > 3) {
      depth = 3;
    }

    // Verify user exists
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Build recursive CTE query with cursor pagination
    const cursorFilter = cursor
      ? Prisma.sql`AND "createdAt" > ${cursor}::timestamp`
      : Prisma.empty;

    const result = await this.prisma.$queryRaw<
      Array<{ id: string; email: string; createdAt: Date; level: number }>
    >`
      WITH RECURSIVE tree AS (
        SELECT id, email, "createdAt", 1 as level
        FROM "User"
        WHERE "referrerId" = ${userId}
        
        UNION ALL
        
        SELECT u.id, u.email, u."createdAt", t.level + 1
        FROM "User" u
        JOIN tree t ON u."referrerId" = t.id
        WHERE t.level < ${depth}
      )
      SELECT * FROM tree
      WHERE 1=1 ${cursorFilter}
      ORDER BY level, "createdAt"
      LIMIT ${limit + 1}
    `;

    // Check if there are more results
    const hasNext = result.length > limit;
    const nodes = hasNext ? result.slice(0, limit) : result;

    // Get next cursor
    const nextCursor =
      hasNext && nodes.length > 0
        ? nodes[nodes.length - 1].createdAt.toISOString()
        : null;

    return {
      nodes: nodes.map((node) => ({
        userId: node.id,
        level: node.level,
        email: node.email,
        joinedAt: node.createdAt,
      })),
      page: {
        cursor: nextCursor,
        next: hasNext,
      },
    };
  }

  /**
   * Get earnings summary and breakdown for a user
   */
  async getEarnings(
    userId: string,
    filters: {
      from?: string;
      to?: string;
      level?: CommissionLevel;
    },
  ): Promise<{
    summary: { claimable: string; claimed: string };
    byLevel: Array<{ level: string; count: number; amount: string }>;
    byReferee: Array<{
      userId: string;
      email: string;
      level: string;
      amount: string;
      lastTradeAt: string | null;
    }>;
  }> {
    // Verify user exists
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { claimableUSDC: true, claimedUSDC: true },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Summary from user table
    const summary = {
      claimable: user.claimableUSDC.toString(),
      claimed: user.claimedUSDC.toString(),
    };

    // Build date filters
    const dateFilters: { gte?: Date; lte?: Date } = {};
    if (filters.from) {
      dateFilters.gte = new Date(filters.from);
    }
    if (filters.to) {
      dateFilters.lte = new Date(filters.to);
    }

    // Build level filter
    const levelFilter = filters.level ? { level: filters.level } : {};

    // Get commissions grouped by level
    // Note: We need to filter by Trade.occurredAt, not CommissionLedger.createdAt
    // So we use raw SQL to join through FeeBundle to Trade
    const commissionsByLevel = await this.prisma.commissionLedger.groupBy({
      by: ['level'],
      where: {
        beneficiaryId: userId,
        ...levelFilter,
        ...(Object.keys(dateFilters).length > 0
          ? {
              feeBundle: {
                trade: {
                  occurredAt: dateFilters,
                },
              },
            }
          : {}),
      },
      _count: true,
      _sum: {
        amount: true,
      },
    });

    // Get cashback as a separate "level"
    const cashbackTotal = await this.prisma.cashbackLedger.aggregate({
      where: {
        userId,
        ...(Object.keys(dateFilters).length > 0
          ? {
              feeBundle: {
                trade: {
                  occurredAt: dateFilters,
                },
              },
            }
          : {}),
      },
      _count: true,
      _sum: {
        amount: true,
      },
    });

    // Build byLevel array
    const byLevel: Array<{ level: string; count: number; amount: string }> = [];

    // Add cashback if no level filter
    if (!filters.level && cashbackTotal._count > 0) {
      byLevel.push({
        level: 'CASHBACK',
        count: cashbackTotal._count,
        amount: (cashbackTotal._sum.amount || new Decimal(0)).toString(),
      });
    }

    // Add commission levels
    for (const comm of commissionsByLevel) {
      byLevel.push({
        level: comm.level,
        count: comm._count,
        amount: (comm._sum.amount || new Decimal(0)).toString(),
      });
    }

    // Get earnings by referee (sourceUserId)
    const byRefereeRaw = await this.prisma.$queryRaw<
      Array<{
        sourceUserId: string;
        email: string;
        level: string;
        totalAmount: string;
        lastTradeAt: Date | null;
      }>
    >`
      SELECT 
        c."sourceUserId",
        u.email,
        c.level,
        SUM(c.amount)::text as "totalAmount",
        MAX(t."occurredAt") as "lastTradeAt"
      FROM "CommissionLedger" c
      JOIN "User" u ON u.id = c."sourceUserId"
      JOIN "FeeBundle" fb ON fb.id = c."bundleId"
      JOIN "Trade" t ON t.id = fb."tradeId"
      WHERE c."beneficiaryId" = ${userId}
        ${filters.from ? Prisma.sql`AND t."occurredAt" >= ${new Date(filters.from)}::timestamp` : Prisma.empty}
        ${filters.to ? Prisma.sql`AND t."occurredAt" <= ${new Date(filters.to)}::timestamp` : Prisma.empty}
        ${filters.level ? Prisma.sql`AND c.level = ${filters.level}::"CommissionLevel"` : Prisma.empty}
      GROUP BY c."sourceUserId", u.email, c.level
      ORDER BY "totalAmount" DESC
    `;

    const byReferee = byRefereeRaw.map((row) => ({
      userId: row.sourceUserId,
      email: row.email,
      level: row.level,
      amount: row.totalAmount,
      lastTradeAt: row.lastTradeAt ? row.lastTradeAt.toISOString() : null,
    }));

    return {
      summary,
      byLevel,
      byReferee,
    };
  }
}
