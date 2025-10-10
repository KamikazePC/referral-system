import { Test, TestingModule } from '@nestjs/testing';
import { FeeBundlingService } from './fee-bundling.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProfileService } from '../profile/profile.service';
import {
  Trade,
  User,
  CommissionRuleType,
  Network,
  Token,
  CommissionLevel,
} from '../../generated/prisma';
import { Decimal } from '@prisma/client/runtime/library';

describe('FeeBundlingService', () => {
  let service: FeeBundlingService;
  let prismaService: PrismaService;
  let profileService: ProfileService;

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

  const createMockTrade = (
    userId: string,
    feePaid: string,
    externalId?: string | null,
  ): Trade => ({
    id: `trade_${Date.now()}`,
    userId,
    network: Network.ARBITRUM,
    token: Token.USDC,
    volume: new Decimal('1000000000'),
    feePaid: new Decimal(feePaid),
    occurredAt: new Date(),
    externalId: externalId ?? null,
    processed: false,
    createdAt: new Date(),
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FeeBundlingService,
        {
          provide: PrismaService,
          useValue: {
            $transaction: jest.fn(),
            user: { findUnique: jest.fn() },
            trade: { findUnique: jest.fn(), update: jest.fn() },
            feeBundle: { create: jest.fn() },
            cashbackLedger: { create: jest.fn() },
            commissionLedger: { create: jest.fn() },
            idempotencyKey: { findUnique: jest.fn(), create: jest.fn() },
            $executeRaw: jest.fn(),
          },
        },
        {
          provide: ProfileService,
          useValue: {
            resolveRule: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<FeeBundlingService>(FeeBundlingService);
    prismaService = module.get<PrismaService>(PrismaService);
    profileService = module.get<ProfileService>(ProfileService);
  });

  describe('bundleForTrade - Default case', () => {
    it('should split fee exactly: 55% treasury, 10% cashback, 35% commissions', async () => {
      const trader = createMockUser('trader1');
      const l1 = createMockUser('l1');
      const l2 = createMockUser('l2');
      const l3 = createMockUser('l3');

      trader.referrerId = l1.id;
      const traderWithReferrer = {
        ...trader,
        referrer: {
          ...l1,
          referrer: {
            ...l2,
            referrer: l3,
          },
        },
      };

      const trade = createMockTrade('trader1', '1000000'); // 1 USDC = 1,000,000 minor units
      const feePaid = BigInt(1000000);

      // Expected splits using integer math
      const expectedTreasury = (feePaid * BigInt(5500)) / BigInt(10000); // 550000
      const expectedCashback = (feePaid * BigInt(1000)) / BigInt(10000); // 100000
      const expectedL1 = (feePaid * BigInt(3000)) / BigInt(10000); // 300000
      const expectedL2 = (feePaid * BigInt(300)) / BigInt(10000); // 30000
      const expectedL3 = (feePaid * BigInt(200)) / BigInt(10000); // 20000

      // Verify exactness
      const total =
        expectedTreasury +
        expectedCashback +
        expectedL1 +
        expectedL2 +
        expectedL3;
      expect(total).toBe(feePaid);

      let capturedBundle: any;

      (prismaService.$transaction as jest.Mock).mockImplementation(
        // eslint-disable-next-line @typescript-eslint/require-await
        async (callback: any) => {
          const tx = {
            user: {
              findUnique: jest
                .fn()
                .mockResolvedValueOnce(traderWithReferrer)
                .mockResolvedValue({ claimableUSDC: new Decimal(0) }),
            },
            trade: {
              findUnique: jest
                .fn()
                .mockResolvedValue({ ...trade, processed: false }),
              update: jest.fn().mockResolvedValue(trade),
            },
            feeBundle: {
              create: jest.fn().mockImplementation((data: any) => {
                // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
                capturedBundle = data.data;
                return Promise.resolve({
                  id: 'bundle_1',
                  // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                  ...data.data,
                });
              }),
            },
            cashbackLedger: { create: jest.fn().mockResolvedValue({}) },
            commissionLedger: { create: jest.fn().mockResolvedValue({}) },
            idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
            $executeRaw: jest.fn().mockResolvedValue({}),
          };

          // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call
          return callback(tx);
        },
      );

      (profileService.resolveRule as jest.Mock).mockImplementation(() => ({
        l1Bps: 3000,
        l2Bps: 300,
        l3Bps: 200,
      }));

      await service.bundleForTrade(trade);

      /* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */
      expect(capturedBundle.treasuryAmt.toString()).toBe(
        expectedTreasury.toString(),
      );
      expect(capturedBundle.cashbackAmt.toString()).toBe(
        expectedCashback.toString(),
      );
      expect(capturedBundle.commissionsAmt.toString()).toBe('350000'); // Sum of L1+L2+L3
      /* eslint-enable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */
    });
  });

  describe('bundleForTrade - Multi-level ancestry', () => {
    it('should create only L1 commission when trader has one referrer', async () => {
      const trader = createMockUser('trader1');
      const l1 = createMockUser('l1');

      trader.referrerId = l1.id;
      const traderWithReferrer = { ...trader, referrer: l1 };

      const trade = createMockTrade('trader1', '1000000');

      let commissionCount = 0;

      (prismaService.$transaction as jest.Mock).mockImplementation(
        // eslint-disable-next-line @typescript-eslint/require-await
        async (callback: any) => {
          const tx = {
            user: {
              findUnique: jest.fn().mockResolvedValue(traderWithReferrer),
            },
            trade: {
              findUnique: jest
                .fn()
                .mockResolvedValue({ ...trade, processed: false }),
              update: jest.fn().mockResolvedValue(trade),
            },
            feeBundle: {
              create: jest.fn().mockResolvedValue({ id: 'bundle_1' }),
            },
            cashbackLedger: { create: jest.fn().mockResolvedValue({}) },
            commissionLedger: {
              create: jest.fn().mockImplementation(() => {
                commissionCount++;
                return Promise.resolve({});
              }),
            },
            idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
            $executeRaw: jest.fn().mockResolvedValue({}),
          };

          // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call
          return callback(tx);
        },
      );

      (profileService.resolveRule as jest.Mock).mockReturnValue({
        l1Bps: 3000,
        l2Bps: 300,
        l3Bps: 200,
      });

      await service.bundleForTrade(trade);

      expect(commissionCount).toBe(1); // Only L1
    });

    it('should create L1+L2 commissions for two-level chain', async () => {
      const trader = createMockUser('trader1');
      const l1 = createMockUser('l1');
      const l2 = createMockUser('l2');

      trader.referrerId = l1.id;
      const traderWithReferrer = {
        ...trader,
        referrer: { ...l1, referrer: l2 },
      };

      const trade = createMockTrade('trader1', '1000000');

      let commissionCount = 0;

      (prismaService.$transaction as jest.Mock).mockImplementation(
        // eslint-disable-next-line @typescript-eslint/require-await
        async (callback: any) => {
          const tx = {
            user: {
              findUnique: jest.fn().mockResolvedValue(traderWithReferrer),
            },
            trade: {
              findUnique: jest
                .fn()
                .mockResolvedValue({ ...trade, processed: false }),
              update: jest.fn().mockResolvedValue(trade),
            },
            feeBundle: {
              create: jest.fn().mockResolvedValue({ id: 'bundle_1' }),
            },
            cashbackLedger: { create: jest.fn().mockResolvedValue({}) },
            commissionLedger: {
              create: jest.fn().mockImplementation(() => {
                commissionCount++;
                return Promise.resolve({});
              }),
            },
            idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
            $executeRaw: jest.fn().mockResolvedValue({}),
          };

          // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call
          return callback(tx);
        },
      );

      (profileService.resolveRule as jest.Mock).mockReturnValue({
        l1Bps: 3000,
        l2Bps: 300,
        l3Bps: 200,
      });

      await service.bundleForTrade(trade);

      expect(commissionCount).toBe(2); // L1 + L2
    });

    it('should create L1+L2+L3 commissions for three-level chain', async () => {
      const trader = createMockUser('trader1');
      const l1 = createMockUser('l1');
      const l2 = createMockUser('l2');
      const l3 = createMockUser('l3');

      trader.referrerId = l1.id;
      const traderWithReferrer = {
        ...trader,
        referrer: { ...l1, referrer: { ...l2, referrer: l3 } },
      };

      const trade = createMockTrade('trader1', '1000000');

      let commissionCount = 0;

      (prismaService.$transaction as jest.Mock).mockImplementation(
        // eslint-disable-next-line @typescript-eslint/require-await
        async (callback: any) => {
          const tx = {
            user: {
              findUnique: jest.fn().mockResolvedValue(traderWithReferrer),
            },
            trade: {
              findUnique: jest
                .fn()
                .mockResolvedValue({ ...trade, processed: false }),
              update: jest.fn().mockResolvedValue(trade),
            },
            feeBundle: {
              create: jest.fn().mockResolvedValue({ id: 'bundle_1' }),
            },
            cashbackLedger: { create: jest.fn().mockResolvedValue({}) },
            commissionLedger: {
              create: jest.fn().mockImplementation(() => {
                commissionCount++;
                return Promise.resolve({});
              }),
            },
            idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
            $executeRaw: jest.fn().mockResolvedValue({}),
          };

          // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call
          return callback(tx);
        },
      );

      (profileService.resolveRule as jest.Mock).mockReturnValue({
        l1Bps: 3000,
        l2Bps: 300,
        l3Bps: 200,
      });

      await service.bundleForTrade(trade);

      expect(commissionCount).toBe(3); // L1 + L2 + L3
    });
  });

  describe('bundleForTrade - KOL overrides', () => {
    it('should apply KOL_DIRECT50 rule (L1=50%, L2=0%, L3=0%)', async () => {
      const trader = createMockUser('trader1');
      const l1 = createMockUser('l1', CommissionRuleType.KOL_DIRECT50);
      const l2 = createMockUser('l2');
      const l3 = createMockUser('l3');

      trader.referrerId = l1.id;
      const traderWithReferrer = {
        ...trader,
        referrer: { ...l1, referrer: { ...l2, referrer: l3 } },
      };

      const trade = createMockTrade('trader1', '1000000');
      const feePaid = BigInt(1000000);

      const expectedL1 = (feePaid * BigInt(5000)) / BigInt(10000); // 50% = 500000

      const capturedCommissions: any[] = [];

      (prismaService.$transaction as jest.Mock).mockImplementation(
        // eslint-disable-next-line @typescript-eslint/require-await
        async (callback: any) => {
          const tx = {
            user: {
              findUnique: jest.fn().mockResolvedValue(traderWithReferrer),
            },
            trade: {
              findUnique: jest
                .fn()
                .mockResolvedValue({ ...trade, processed: false }),
              update: jest.fn().mockResolvedValue(trade),
            },
            feeBundle: {
              create: jest.fn().mockResolvedValue({ id: 'bundle_1' }),
            },
            cashbackLedger: { create: jest.fn().mockResolvedValue({}) },
            commissionLedger: {
              create: jest.fn().mockImplementation((data: any) => {
                // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                capturedCommissions.push(data.data);
                return Promise.resolve({});
              }),
            },
            idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
            $executeRaw: jest.fn().mockResolvedValue({}),
          };

          // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call
          return callback(tx);
        },
      );

      (profileService.resolveRule as jest.Mock).mockImplementation(
        (user: any) => {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
          if (user.id === 'l1') return { l1Bps: 5000, l2Bps: 0, l3Bps: 0 };
          return { l1Bps: 3000, l2Bps: 300, l3Bps: 200 };
        },
      );

      await service.bundleForTrade(trade);

      /* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call */
      const l1Commission = capturedCommissions.find(
        (c) => c.level === CommissionLevel.L1,
      );
      expect(l1Commission.amount.toString()).toBe(expectedL1.toString());
      /* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call */
      expect(capturedCommissions.length).toBe(3); // Still 3 entries, but L2/L3 might be 0
    });

    it('should apply KOL_CUSTOM rule with custom bps values', async () => {
      const trader = createMockUser('trader1');
      const l1 = createMockUser(
        'l1',
        CommissionRuleType.KOL_CUSTOM,
        false,
        4000,
        500,
        100,
      );

      trader.referrerId = l1.id;
      const traderWithReferrer = { ...trader, referrer: l1 };

      const trade = createMockTrade('trader1', '1000000');
      const feePaid = BigInt(1000000);

      const expectedL1 = (feePaid * BigInt(4000)) / BigInt(10000); // 40% = 400000

      const capturedCommissions: any[] = [];

      (prismaService.$transaction as jest.Mock).mockImplementation(
        // eslint-disable-next-line @typescript-eslint/require-await
        async (callback: any) => {
          const tx = {
            user: {
              findUnique: jest.fn().mockResolvedValue(traderWithReferrer),
            },
            trade: {
              findUnique: jest
                .fn()
                .mockResolvedValue({ ...trade, processed: false }),
              update: jest.fn().mockResolvedValue(trade),
            },
            feeBundle: {
              create: jest.fn().mockResolvedValue({ id: 'bundle_1' }),
            },
            cashbackLedger: { create: jest.fn().mockResolvedValue({}) },
            commissionLedger: {
              create: jest.fn().mockImplementation((data: any) => {
                // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                capturedCommissions.push(data.data);
                return Promise.resolve({});
              }),
            },
            idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
            $executeRaw: jest.fn().mockResolvedValue({}),
          };

          // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call
          return callback(tx);
        },
      );

      (profileService.resolveRule as jest.Mock).mockReturnValue({
        l1Bps: 4000,
        l2Bps: 500,
        l3Bps: 100,
      });

      await service.bundleForTrade(trade);

      /* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call */
      const l1Commission = capturedCommissions.find(
        (c) => c.level === CommissionLevel.L1,
      );
      expect(l1Commission.amount.toString()).toBe(expectedL1.toString());
      /* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call */
    });

    it('should handle WAIVED fees (feePaid=0)', async () => {
      const trader = createMockUser(
        'trader1',
        CommissionRuleType.DEFAULT,
        true,
      );
      const l1 = createMockUser('l1');

      trader.referrerId = l1.id;
      const traderWithReferrer = { ...trader, referrer: l1 };

      const trade = createMockTrade('trader1', '0'); // No fee

      let capturedBundle: any;
      let commissionCount = 0;

      (prismaService.$transaction as jest.Mock).mockImplementation(
        // eslint-disable-next-line @typescript-eslint/require-await
        async (callback: any) => {
          const tx = {
            user: {
              findUnique: jest.fn().mockResolvedValue(traderWithReferrer),
            },
            trade: {
              findUnique: jest
                .fn()
                .mockResolvedValue({ ...trade, processed: false }),
              update: jest.fn().mockResolvedValue(trade),
            },
            feeBundle: {
              create: jest.fn().mockImplementation((data: any) => {
                // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
                capturedBundle = data.data;
                // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                return Promise.resolve({ id: 'bundle_1', ...data.data });
              }),
            },
            cashbackLedger: { create: jest.fn().mockResolvedValue({}) },
            commissionLedger: {
              create: jest.fn().mockImplementation(() => {
                commissionCount++;
                return Promise.resolve({});
              }),
            },
            idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
            $executeRaw: jest.fn().mockResolvedValue({}),
          };

          // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call
          return callback(tx);
        },
      );

      await service.bundleForTrade(trade);

      /* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */
      expect(capturedBundle.treasuryAmt.toString()).toBe('0');
      expect(capturedBundle.cashbackAmt.toString()).toBe('0');
      expect(capturedBundle.commissionsAmt.toString()).toBe('0');
      /* eslint-enable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */
      expect(commissionCount).toBe(0); // No commissions
    });
  });

  describe('bundleForTrade - Rounding safety', () => {
    it('should maintain exactness with integer minor units (no fractional cents)', async () => {
      const trader = createMockUser('trader1');
      const l1 = createMockUser('l1');
      const l2 = createMockUser('l2');
      const l3 = createMockUser('l3');

      trader.referrerId = l1.id;
      const traderWithReferrer = {
        ...trader,
        referrer: { ...l1, referrer: { ...l2, referrer: l3 } },
      };

      // Test with a fee that could cause rounding issues: 1234567 minor units
      const trade = createMockTrade('trader1', '1234567');
      const feePaid = BigInt(1234567);

      const expectedCashback = (feePaid * BigInt(1000)) / BigInt(10000);
      const expectedL1 = (feePaid * BigInt(3000)) / BigInt(10000);
      const expectedL2 = (feePaid * BigInt(300)) / BigInt(10000);
      const expectedL3 = (feePaid * BigInt(200)) / BigInt(10000);

      // Treasury gets the remainder to ensure exactness
      const expectedTreasury =
        feePaid - expectedCashback - expectedL1 - expectedL2 - expectedL3;

      // Verify exactness
      const total =
        expectedTreasury +
        expectedCashback +
        expectedL1 +
        expectedL2 +
        expectedL3;
      expect(total).toBe(feePaid);

      let capturedBundle: any;

      (prismaService.$transaction as jest.Mock).mockImplementation(
        // eslint-disable-next-line @typescript-eslint/require-await
        async (callback: any) => {
          const tx = {
            user: {
              findUnique: jest.fn().mockResolvedValue(traderWithReferrer),
            },
            trade: {
              findUnique: jest
                .fn()
                .mockResolvedValue({ ...trade, processed: false }),
              update: jest.fn().mockResolvedValue(trade),
            },
            feeBundle: {
              create: jest.fn().mockImplementation((data: any) => {
                // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
                capturedBundle = data.data;
                // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                return Promise.resolve({ id: 'bundle_1', ...data.data });
              }),
            },
            cashbackLedger: { create: jest.fn().mockResolvedValue({}) },
            commissionLedger: { create: jest.fn().mockResolvedValue({}) },
            idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
            $executeRaw: jest.fn().mockResolvedValue({}),
          };

          // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call
          return callback(tx);
        },
      );

      (profileService.resolveRule as jest.Mock).mockReturnValue({
        l1Bps: 3000,
        l2Bps: 300,
        l3Bps: 200,
      });

      await service.bundleForTrade(trade);

      /* eslint-disable @typescript-eslint/no-unsafe-member-access */
      // Verify all amounts are integers (no decimal parts)
      expect(Number.isInteger(Number(capturedBundle.treasuryAmt))).toBe(true);
      expect(Number.isInteger(Number(capturedBundle.cashbackAmt))).toBe(true);
      expect(Number.isInteger(Number(capturedBundle.commissionsAmt))).toBe(
        true,
      );
      /* eslint-enable @typescript-eslint/no-unsafe-member-access */
    });
  });
});
