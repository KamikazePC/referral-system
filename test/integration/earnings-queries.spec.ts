import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ReferralModule } from '../../src/referral/referral.module';
import { TradeModule } from '../../src/trade/trade.module';
import { FeeBundlingModule } from '../../src/fee-bundling/fee-bundling.module';
import { ProfileModule } from '../../src/profile/profile.module';
import { ClaimsModule } from '../../src/claims/claims.module';
import { PrismaModule } from '../../src/prisma/prisma.module';
import { Network, Token, CommissionLevel, User } from '../../generated/prisma';
import { TradeService } from '../../src/trade/trade.service';
import { ReferralService } from '../../src/referral/referral.service';
import { ClaimsService } from '../../src/claims/claims.service';

describe('Earnings Queries Integration Tests', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        PrismaModule,
        ReferralModule,
        TradeModule,
        FeeBundlingModule,
        ProfileModule,
        ClaimsModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    prisma = app.get<PrismaService>(PrismaService);
  }, 30000);

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    // Clean up database in correct order to respect foreign key constraints
    await prisma.$transaction([
      prisma.claim.deleteMany(),
      prisma.commissionLedger.deleteMany(),
      prisma.cashbackLedger.deleteMany(),
      prisma.feeBundle.deleteMany(),
      prisma.trade.deleteMany(),
      prisma.idempotencyKey.deleteMany(),
    ]);

    // Clear self-referencing FK before deleting users
    await prisma.user.updateMany({
      data: { referrerId: null },
    });

    // Then delete users
    await prisma.user.deleteMany();
  }, 30000);

  async function createUserChain() {
    const userA = await prisma.user.create({
      data: { email: 'a@test.com', referralCode: 'USERA' },
    });

    const userB = await prisma.user.create({
      data: {
        email: 'b@test.com',
        referralCode: 'USERB',
        referrerId: userA.id,
      },
    });

    const userC = await prisma.user.create({
      data: {
        email: 'c@test.com',
        referralCode: 'USERC',
        referrerId: userB.id,
      },
    });

    const userD = await prisma.user.create({
      data: {
        email: 'd@test.com',
        referralCode: 'USERD',
        referrerId: userC.id,
      },
    });

    return { userA, userB, userC, userD };
  }

  async function createTrade(
    userId: string,
    feePaid: string,
    occurredAt: Date,
  ) {
    const tradeService = app.get(TradeService);

    return await tradeService.processTradeWithIdempotency({
      userId,
      network: Network.ARBITRUM,
      token: Token.USDC,
      volume: '1000000000',
      feePaid,
      occurredAt,
      externalId: `trade_${userId}_${occurredAt.getTime()}`,
    });
  }

  describe('Date range filters', () => {
    it('should filter earnings by from date', async () => {
      const referralService = app.get(ReferralService);
      const { userB, userC } = await createUserChain();

      // Create trades on different dates
      await createTrade(userC.id, '1000000', new Date('2024-01-01'));
      await createTrade(userC.id, '1000000', new Date('2024-02-01'));
      await createTrade(userC.id, '1000000', new Date('2024-03-01'));

      // Query from Feb onwards
      const earnings = await referralService.getEarnings(userB.id, {
        from: '2024-02-01T00:00:00Z',
      });

      // Should only include Feb and Mar trades
      // Each trade gives B 300000 (30% of 1000000)
      // So from Feb onwards = 2 trades = 600000
      const l1Earnings = earnings.byLevel.find((e) => e.level === 'L1');
      expect(l1Earnings?.amount).toBe('600000');
    }, 30000);

    it('should filter earnings by to date', async () => {
      const referralService = app.get(ReferralService);
      const { userB, userC } = await createUserChain();

      await createTrade(userC.id, '1000000', new Date('2024-01-01'));
      await createTrade(userC.id, '1000000', new Date('2024-02-01'));
      await createTrade(userC.id, '1000000', new Date('2024-03-01'));

      // Query up to Feb
      const earnings = await referralService.getEarnings(userB.id, {
        to: '2024-02-01T23:59:59Z',
      });

      // Should only include Jan and Feb trades = 600000
      const l1Earnings = earnings.byLevel.find((e) => e.level === 'L1');
      expect(l1Earnings?.amount).toBe('600000');
    }, 30000);

    it('should filter earnings by from and to dates', async () => {
      const referralService = app.get(ReferralService);
      const { userB, userC } = await createUserChain();

      await createTrade(userC.id, '1000000', new Date('2024-01-01'));
      await createTrade(userC.id, '1000000', new Date('2024-02-01'));
      await createTrade(userC.id, '1000000', new Date('2024-03-01'));
      await createTrade(userC.id, '1000000', new Date('2024-04-01'));

      // Query only Feb and Mar
      const earnings = await referralService.getEarnings(userB.id, {
        from: '2024-02-01T00:00:00Z',
        to: '2024-03-31T23:59:59Z',
      });

      // Should only include Feb and Mar = 600000
      const l1Earnings = earnings.byLevel.find((e) => e.level === 'L1');
      expect(l1Earnings?.amount).toBe('600000');
    }, 30000);
  });

  describe('Level filters', () => {
    it('should filter by L1 commissions only', async () => {
      const referralService = app.get(ReferralService);
      const { userB, userC } = await createUserChain();

      // C trades, B gets L1, A gets L2
      await createTrade(userC.id, '1000000', new Date());

      const earnings = await referralService.getEarnings(userB.id, {
        level: CommissionLevel.L1,
      });

      // Should have L1 only (no cashback)
      expect(earnings.byLevel).toHaveLength(1);
      expect(earnings.byLevel[0].level).toBe('L1');
      expect(earnings.byLevel[0].amount).toBe('300000');
    }, 30000);

    it('should filter by L2 commissions only', async () => {
      const referralService = app.get(ReferralService);
      const { userA, userC } = await createUserChain();

      // C trades, B gets L1, A gets L2
      await createTrade(userC.id, '1000000', new Date());

      const earnings = await referralService.getEarnings(userA.id, {
        level: CommissionLevel.L2,
      });

      // A should have L2 only
      expect(earnings.byLevel).toHaveLength(1);
      expect(earnings.byLevel[0].level).toBe('L2');
      expect(earnings.byLevel[0].amount).toBe('30000');
    }, 30000);

    it('should filter by L3 commissions only', async () => {
      const referralService = app.get(ReferralService);
      const { userA, userD } = await createUserChain();

      // D trades, C gets L1, B gets L2, A gets L3
      await createTrade(userD.id, '1000000', new Date());

      const earnings = await referralService.getEarnings(userA.id, {
        level: CommissionLevel.L3,
      });

      // A should have L3 only
      expect(earnings.byLevel).toHaveLength(1);
      expect(earnings.byLevel[0].level).toBe('L3');
      expect(earnings.byLevel[0].amount).toBe('20000');
    }, 30000);

    it('should not include cashback when filtering by commission level', async () => {
      const referralService = app.get(ReferralService);
      const { userC } = await createUserChain();

      // C trades and gets cashback
      await createTrade(userC.id, '1000000', new Date());

      const earnings = await referralService.getEarnings(userC.id, {
        level: CommissionLevel.L1,
      });

      // Should not include cashback
      expect(earnings.byLevel.every((e) => e.level !== 'CASHBACK')).toBe(true);
    }, 30000);
  });

  describe('Earnings by level aggregation', () => {
    it('should aggregate earnings by level including cashback', async () => {
      const referralService = app.get(ReferralService);
      const { userA, userD } = await createUserChain();

      // D trades: C gets L1, B gets L2, A gets L3, D gets cashback
      await createTrade(userD.id, '1000000', new Date());
      await createTrade(userD.id, '2000000', new Date());

      const earnings = await referralService.getEarnings(userA.id, {});

      // A should have only L3 commissions (no cashback)
      const l3 = earnings.byLevel.find((e) => e.level === 'L3');
      expect(l3).toBeDefined();
      expect(l3?.count).toBe(2);
      // 2% of 1000000 + 2% of 2000000 = 20000 + 40000 = 60000
      expect(l3?.amount).toBe('60000');
    }, 30000);

    it('should include cashback in byLevel for traders', async () => {
      const referralService = app.get(ReferralService);
      const { userC } = await createUserChain();

      // C trades 3 times
      await createTrade(userC.id, '1000000', new Date());
      await createTrade(userC.id, '1000000', new Date());
      await createTrade(userC.id, '1000000', new Date());

      const earnings = await referralService.getEarnings(userC.id, {});

      // C should have cashback only (not L1 since C isn't anyone's referrer who traded)
      const cashback = earnings.byLevel.find((e) => e.level === 'CASHBACK');
      expect(cashback).toBeDefined();
      expect(cashback?.count).toBe(3);
      // 10% of 1000000 * 3 = 300000
      expect(cashback?.amount).toBe('300000');
    }, 30000);

    it('should combine L1 and cashback for users who trade and have referees', async () => {
      const referralService = app.get(ReferralService);
      const { userB, userC } = await createUserChain();

      // B trades (gets cashback)
      await createTrade(userB.id, '1000000', new Date());

      // C trades (B gets L1 commission)
      await createTrade(userC.id, '2000000', new Date());

      const earnings = await referralService.getEarnings(userB.id, {});

      // B should have both cashback and L1
      expect(earnings.byLevel.length).toBeGreaterThanOrEqual(2);

      const cashback = earnings.byLevel.find((e) => e.level === 'CASHBACK');
      expect(cashback?.amount).toBe('100000'); // 10% of 1000000

      const l1 = earnings.byLevel.find((e) => e.level === 'L1');
      expect(l1?.amount).toBe('600000'); // 30% of 2000000
    }, 30000);
  });

  describe('Earnings by referee', () => {
    it('should aggregate earnings by referee (source user)', async () => {
      const referralService = app.get(ReferralService);
      const { userB, userC, userD } = await createUserChain();

      // C trades
      await createTrade(userC.id, '1000000', new Date('2024-01-15'));

      // D trades
      await createTrade(userD.id, '2000000', new Date('2024-01-20'));

      const earnings = await referralService.getEarnings(userB.id, {});

      // B should have earnings from C (L1) and D (L2)
      expect(earnings.byReferee.length).toBeGreaterThanOrEqual(2);

      const fromC = earnings.byReferee.find((r) => r.userId === userC.id);
      expect(fromC).toBeDefined();
      expect(fromC?.level).toBe('L1');
      expect(fromC?.amount).toBe('300000'); // 30% of 1000000
      expect(fromC?.lastTradeAt).toBe('2024-01-15T00:00:00.000Z');

      const fromD = earnings.byReferee.find((r) => r.userId === userD.id);
      expect(fromD).toBeDefined();
      expect(fromD?.level).toBe('L2');
      expect(fromD?.amount).toBe('60000'); // 3% of 2000000 (L2 rate is 3%, not 30%)
      expect(fromD?.lastTradeAt).toBe('2024-01-20T00:00:00.000Z');
    }, 30000);

    it('should show last trade timestamp for each referee', async () => {
      const referralService = app.get(ReferralService);
      const { userB, userC } = await createUserChain();

      // C trades multiple times
      await createTrade(userC.id, '1000000', new Date('2024-01-01'));
      await createTrade(userC.id, '1000000', new Date('2024-01-15'));
      await createTrade(userC.id, '1000000', new Date('2024-02-01'));

      const earnings = await referralService.getEarnings(userB.id, {});

      const fromC = earnings.byReferee.find((r) => r.userId === userC.id);
      expect(fromC?.lastTradeAt).toBe('2024-02-01T00:00:00.000Z');
    }, 30000);
  });

  describe('Summary balances', () => {
    it('should show claimable and claimed balances', async () => {
      const referralService = app.get(ReferralService);
      const claimsService = app.get(ClaimsService);
      const { userB, userC } = await createUserChain();

      // C trades, B earns commission
      await createTrade(userC.id, '1000000', new Date());

      // B should have 300000 claimable
      let earnings = await referralService.getEarnings(userB.id, {});
      expect(earnings.summary.claimable).toBe('300000');
      expect(earnings.summary.claimed).toBe('0');

      // B claims 100000
      await claimsService.createClaim(userB.id, '100000');

      // Check updated balances
      earnings = await referralService.getEarnings(userB.id, {});
      expect(earnings.summary.claimable).toBe('200000');
      expect(earnings.summary.claimed).toBe('100000');
    }, 30000);
  });

  describe('Pagination', () => {
    it('should handle large networks with cursor pagination', async () => {
      const referralService = app.get(ReferralService);
      const { userA } = await createUserChain();

      // Create 10 direct referees of userA
      const referees: User[] = [];
      for (let i = 0; i < 10; i++) {
        const referee = await prisma.user.create({
          data: {
            email: `referee${i}@test.com`,
            referralCode: `REF${i}`,
            referrerId: userA.id,
          },
        });
        referees.push(referee);

        // Each referee trades
        await createTrade(referee.id, '1000000', new Date());
      }

      // Get first page (5 items)
      const page1 = await referralService.getNetwork(userA.id, 1, undefined, 5);
      expect(page1.nodes).toHaveLength(5);
      expect(page1.page.next).toBe(true);
      expect(page1.page.cursor).toBeDefined();

      // Get second page
      const page2 = await referralService.getNetwork(
        userA.id,
        1,
        page1.page.cursor!,
        5,
      );
      expect(page2.nodes).toHaveLength(5);
      expect(page2.page.next).toBe(false);
    }, 60000);
  });

  describe('Complex multi-level scenarios', () => {
    it('should correctly aggregate earnings across multiple levels and referees', async () => {
      const referralService = app.get(ReferralService);
      const { userA, userB, userC, userD } = await createUserChain();

      // Multiple trades at different levels
      await createTrade(userB.id, '1000000', new Date()); // A gets L1: 300000
      await createTrade(userC.id, '2000000', new Date()); // A gets L2: 60000
      await createTrade(userD.id, '3000000', new Date()); // A gets L3: 60000

      const earnings = await referralService.getEarnings(userA.id, {});

      // A should have L1, L2, and L3
      expect(earnings.byLevel.length).toBeGreaterThanOrEqual(3);

      const l1 = earnings.byLevel.find((e) => e.level === 'L1');
      expect(l1?.amount).toBe('300000');

      const l2 = earnings.byLevel.find((e) => e.level === 'L2');
      expect(l2?.amount).toBe('60000');

      const l3 = earnings.byLevel.find((e) => e.level === 'L3');
      expect(l3?.amount).toBe('60000');

      // Total claimable = 300000 + 60000 + 60000 = 420000
      expect(earnings.summary.claimable).toBe('420000');
    }, 30000);
  });
});
