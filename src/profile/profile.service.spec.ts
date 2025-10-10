import { Test, TestingModule } from '@nestjs/testing';
import { ProfileService } from './profile.service';
import { PrismaService } from '../prisma/prisma.service';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { User, CommissionRuleType } from '../../generated/prisma';
import { Decimal } from '@prisma/client/runtime/library';

describe('ProfileService', () => {
  let service: ProfileService;
  let prismaService: PrismaService;

  const createMockUser = (
    id: string,
    ruleType: CommissionRuleType = CommissionRuleType.DEFAULT,
    feesWaived: boolean = false,
    customL1Bps?: number | null,
    customL2Bps?: number | null,
    customL3Bps?: number | null,
  ): User => ({
    id,
    email: `${id}@test.com`,
    password: `key_${id}`,
    referralCode: `REF${id}`,
    referrerId: null,
    feeTierBps: 100,
    ruleType,
    customL1Bps: customL1Bps ?? null,
    customL2Bps: customL2Bps ?? null,
    customL3Bps: customL3Bps ?? null,
    feesWaived,
    claimableUSDC: new Decimal(0),
    claimedUSDC: new Decimal(0),
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProfileService,
        {
          provide: PrismaService,
          useValue: {
            user: {
              findUnique: jest.fn(),
              update: jest.fn(),
            },
          },
        },
      ],
    }).compile();

    service = module.get<ProfileService>(ProfileService);
    prismaService = module.get<PrismaService>(PrismaService);
  });

  describe('validateCustomBps', () => {
    it('should accept total commission BPS ≤ 3500 (35%)', () => {
      expect(() => service.validateCustomBps(3000, 300, 200)).not.toThrow();
      expect(() => service.validateCustomBps(3500, 0, 0)).not.toThrow();
      expect(() => service.validateCustomBps(2000, 1000, 500)).not.toThrow();
    });

    it('should reject total commission BPS > 3500 (35%)', () => {
      expect(() => service.validateCustomBps(3000, 300, 201)).toThrow(
        BadRequestException,
      );
      expect(() => service.validateCustomBps(4000, 0, 0)).toThrow(
        BadRequestException,
      );
      expect(() => service.validateCustomBps(2000, 2000, 0)).toThrow(
        BadRequestException,
      );
    });

    it('should handle null values as 0', () => {
      expect(() => service.validateCustomBps(3000, null, null)).not.toThrow();
      expect(() => service.validateCustomBps(null, 300, 200)).not.toThrow();
      expect(() => service.validateCustomBps(null, null, null)).not.toThrow();
    });

    it('should provide detailed error message on validation failure', () => {
      try {
        service.validateCustomBps(3000, 400, 200);
        fail('Should have thrown BadRequestException');
      } catch (error) {
        expect(error).toBeInstanceOf(BadRequestException);
        const err = error as BadRequestException;
        expect(err.message).toContain('3600');
        expect(err.message).toContain('3500');
        expect(err.message).toContain('L1=3000');
        expect(err.message).toContain('L2=400');
        expect(err.message).toContain('L3=200');
      }
    });
  });

  describe('resolveRule', () => {
    it('should return DEFAULT rule (30/3/2%)', () => {
      const user = createMockUser('user1', CommissionRuleType.DEFAULT);
      const rule = service.resolveRule(user);

      expect(rule.l1Bps).toBe(3000);
      expect(rule.l2Bps).toBe(300);
      expect(rule.l3Bps).toBe(200);
    });

    it('should return KOL_DIRECT50 rule (50/0/0%)', () => {
      const user = createMockUser('user1', CommissionRuleType.KOL_DIRECT50);
      const rule = service.resolveRule(user);

      expect(rule.l1Bps).toBe(5000);
      expect(rule.l2Bps).toBe(0);
      expect(rule.l3Bps).toBe(0);
    });

    it('should return KOL_DIRECT50 rule with custom L1 override', () => {
      const user = createMockUser(
        'user1',
        CommissionRuleType.KOL_DIRECT50,
        false,
        4500,
      );
      const rule = service.resolveRule(user);

      expect(rule.l1Bps).toBe(4500);
      expect(rule.l2Bps).toBe(0);
      expect(rule.l3Bps).toBe(0);
    });

    it('should return KOL_CUSTOM rule with custom values', () => {
      const user = createMockUser(
        'user1',
        CommissionRuleType.KOL_CUSTOM,
        false,
        2500,
        500,
        300,
      );
      const rule = service.resolveRule(user);

      expect(rule.l1Bps).toBe(2500);
      expect(rule.l2Bps).toBe(500);
      expect(rule.l3Bps).toBe(300);
    });

    it('should return KOL_CUSTOM rule with defaults for unset custom values', () => {
      const user = createMockUser('user1', CommissionRuleType.KOL_CUSTOM);
      const rule = service.resolveRule(user);

      expect(rule.l1Bps).toBe(3000);
      expect(rule.l2Bps).toBe(300);
      expect(rule.l3Bps).toBe(200);
    });

    it('should return WAIVED rule (0/0/0%)', () => {
      const user = createMockUser('user1', CommissionRuleType.WAIVED);
      const rule = service.resolveRule(user);

      expect(rule.l1Bps).toBe(0);
      expect(rule.l2Bps).toBe(0);
      expect(rule.l3Bps).toBe(0);
    });

    it('should return 0s when feesWaived is true regardless of rule type', () => {
      const user = createMockUser('user1', CommissionRuleType.DEFAULT, true);
      const rule = service.resolveRule(user);

      expect(rule.l1Bps).toBe(0);
      expect(rule.l2Bps).toBe(0);
      expect(rule.l3Bps).toBe(0);
    });
  });

  describe('updateUserProfile', () => {
    it('should update user profile successfully', async () => {
      const existingUser = createMockUser('user1');
      const updatedUser = { ...existingUser, feeTierBps: 50 };

      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(
        existingUser,
      );
      (prismaService.user.update as jest.Mock).mockResolvedValue(updatedUser);

      const result = await service.updateUserProfile('user1', {
        feeTierBps: 50,
      });

      expect(result.feeTierBps).toBe(50);
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(prismaService.user.update).toHaveBeenCalledWith({
        where: { id: 'user1' },
        data: { feeTierBps: 50 },
      });
    });

    it('should throw NotFoundException if user does not exist', async () => {
      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(
        service.updateUserProfile('nonexistent', { feeTierBps: 50 }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should validate custom BPS values on update', async () => {
      const existingUser = createMockUser('user1');

      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(
        existingUser,
      );

      await expect(
        service.updateUserProfile('user1', {
          customL1Bps: 3000,
          customL2Bps: 400,
          customL3Bps: 200, // Total = 3600 > 3500
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should merge custom BPS with existing values during validation', async () => {
      const existingUser = createMockUser(
        'user1',
        CommissionRuleType.KOL_CUSTOM,
        false,
        3000,
        300,
        200,
      );

      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(
        existingUser,
      );

      // Updating only L2 to exceed max when combined with existing L1 and L3
      await expect(
        service.updateUserProfile('user1', {
          customL2Bps: 500, // Total would be 3000 + 500 + 200 = 3700 > 3500
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should allow valid custom BPS updates', async () => {
      const existingUser = createMockUser('user1');
      const updatedUser = {
        ...existingUser,
        customL1Bps: 2500,
        customL2Bps: 500,
        customL3Bps: 300,
      };

      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(
        existingUser,
      );
      (prismaService.user.update as jest.Mock).mockResolvedValue(updatedUser);

      const result = await service.updateUserProfile('user1', {
        customL1Bps: 2500,
        customL2Bps: 500,
        customL3Bps: 300, // Total = 3300 ≤ 3500
      });

      expect(result.customL1Bps).toBe(2500);
      expect(result.customL2Bps).toBe(500);
      expect(result.customL3Bps).toBe(300);
    });
  });

  describe('getFeeTier', () => {
    it('should return user fee tier', async () => {
      (prismaService.user.findUnique as jest.Mock).mockResolvedValue({
        feeTierBps: 100,
      });

      const result = await service.getFeeTier('user1');

      expect(result).toBe(100);
    });

    it('should throw NotFoundException if user does not exist', async () => {
      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(service.getFeeTier('nonexistent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('Cashback rate', () => {
    it('should always be 10% (not configurable)', () => {
      // Cashback is hardcoded in FeeBundlingService as 10%
      // This test documents that it's not configurable via ProfileService
      const user = createMockUser('user1');
      const rule = service.resolveRule(user);

      // ProfileService doesn't control cashback rate
      // It's always (feePaid * 1000) / 10000 in FeeBundlingService
      expect(rule).not.toHaveProperty('cashbackBps');
    });
  });
});
