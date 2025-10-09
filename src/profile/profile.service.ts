import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { User, CommissionRuleType } from '../../generated/prisma';
import { RuleConfig } from '../common/types/rule-config.type';

@Injectable()
export class ProfileService {
  // Default commission rates in basis points (of feePaid)
  private readonly DEFAULT_L1_BPS = 3000; // 30%
  private readonly DEFAULT_L2_BPS = 300; // 3%
  private readonly DEFAULT_L3_BPS = 200; // 2%
  private readonly MAX_TOTAL_COMMISSION_BPS = 3500; // 35% maximum

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Get user's fee tier in basis points
   */
  async getFeeTier(userId: string): Promise<number> {
    const user = (await this.prisma.user.findUnique({
      where: { id: userId },
      select: { feeTierBps: true },
    })) as { feeTierBps: number } | null;

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user.feeTierBps;
  }

  /**
   * Resolve commission rule for a user
   * Returns the effective bps for each commission level (L1, L2, L3)
   */
  resolveRule(user: User): RuleConfig {
    // If fees are waived, no commissions
    if (user.feesWaived) {
      return {
        l1Bps: 0,
        l2Bps: 0,
        l3Bps: 0,
      };
    }

    switch (user.ruleType) {
      case CommissionRuleType.WAIVED:
        return {
          l1Bps: 0,
          l2Bps: 0,
          l3Bps: 0,
        };

      case CommissionRuleType.KOL_DIRECT50:
        // L1 gets 50% (5000 bps) or custom, others use custom or 0
        return {
          l1Bps: user.customL1Bps ?? 5000,
          l2Bps: user.customL2Bps ?? 0,
          l3Bps: user.customL3Bps ?? 0,
        };

      case CommissionRuleType.KOL_CUSTOM:
        // Use custom values, fall back to defaults if not set
        return {
          l1Bps: user.customL1Bps ?? this.DEFAULT_L1_BPS,
          l2Bps: user.customL2Bps ?? this.DEFAULT_L2_BPS,
          l3Bps: user.customL3Bps ?? this.DEFAULT_L3_BPS,
        };

      case CommissionRuleType.DEFAULT:
      default:
        // Standard 30/3/2%
        return {
          l1Bps: this.DEFAULT_L1_BPS,
          l2Bps: this.DEFAULT_L2_BPS,
          l3Bps: this.DEFAULT_L3_BPS,
        };
    }
  }

  /**
   * Validate that custom BPS values don't exceed 35% total commission
   * Throws BadRequestException if validation fails
   */
  validateCustomBps(
    l1Bps?: number | null,
    l2Bps?: number | null,
    l3Bps?: number | null,
  ): void {
    const l1 = l1Bps ?? 0;
    const l2 = l2Bps ?? 0;
    const l3 = l3Bps ?? 0;

    const total = l1 + l2 + l3;

    if (total > this.MAX_TOTAL_COMMISSION_BPS) {
      throw new BadRequestException(
        `Total commission BPS (${total}) exceeds maximum allowed (${this.MAX_TOTAL_COMMISSION_BPS}). L1=${l1}, L2=${l2}, L3=${l3}`,
      );
    }
  }

  /**
   * Update user profile with validation
   */
  async updateUserProfile(
    userId: string,
    updates: {
      feeTierBps?: number;
      ruleType?: CommissionRuleType;
      customL1Bps?: number | null;
      customL2Bps?: number | null;
      customL3Bps?: number | null;
      feesWaived?: boolean;
    },
  ): Promise<User> {
    // Validate user exists
    const existingUser = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!existingUser) {
      throw new NotFoundException('User not found');
    }

    // If custom BPS are being set, validate they don't exceed 35%
    if (
      updates.customL1Bps !== undefined ||
      updates.customL2Bps !== undefined ||
      updates.customL3Bps !== undefined
    ) {
      // Merge with existing values for validation
      const l1 = updates.customL1Bps ?? existingUser.customL1Bps ?? 0;
      const l2 = updates.customL2Bps ?? existingUser.customL2Bps ?? 0;
      const l3 = updates.customL3Bps ?? existingUser.customL3Bps ?? 0;

      this.validateCustomBps(l1, l2, l3);
    }

    // Update user
    return await this.prisma.user.update({
      where: { id: userId },
      data: updates,
    });
  }
}
