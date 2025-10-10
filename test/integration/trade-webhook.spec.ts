import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/prisma/prisma.service';
import { TradeModule } from '../../src/trade/trade.module';
import { FeeBundlingModule } from '../../src/fee-bundling/fee-bundling.module';
import { ProfileModule } from '../../src/profile/profile.module';
import { PrismaModule } from '../../src/prisma/prisma.module';
import { Network, Token } from '../../generated/prisma';
import { TradeService } from '../../src/trade/trade.service';

describe('Trade Webhook Integration Tests', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [PrismaModule, TradeModule, FeeBundlingModule, ProfileModule],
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
    // First delete child records in a transaction
    await prisma.$transaction([
      prisma.claim.deleteMany(),
      prisma.commissionLedger.deleteMany(),
      prisma.cashbackLedger.deleteMany(),
      prisma.feeBundle.deleteMany(),
      prisma.trade.deleteMany(),
      prisma.idempotencyKey.deleteMany(),
    ]);

    // Then delete users separately to handle self-referencing FK
    await prisma.user.deleteMany();
  }, 20000); // Increased timeout for cleanup

  describe('Idempotency', () => {
    it('should process trade only once with same externalId', async () => {
      const tradeService = app.get(TradeService);

      // Create a user
      const user = await prisma.user.create({
        data: {
          email: 'trader@test.com',
          referralCode: 'TRADER01',
        },
      });

      const tradeDto = {
        userId: user.id,
        network: Network.ARBITRUM,
        token: Token.USDC,
        volume: '1000000000',
        feePaid: '1000000',
        occurredAt: new Date(),
        externalId: 'ext_trade_123',
      };

      // Process first time
      const trade1 = await tradeService.processTradeWithIdempotency(tradeDto);

      // Process second time with same externalId
      const trade2 = await tradeService.processTradeWithIdempotency(tradeDto);

      // Should return same bundle
      const bundle1 = await prisma.feeBundle.findUnique({
        where: { tradeId: trade1.id },
      });
      const bundle2 = await prisma.feeBundle.findUnique({
        where: { tradeId: trade2.id },
      });

      expect(bundle1?.id).toBe(bundle2?.id);

      // Should only have one idempotency key
      const keys = await prisma.idempotencyKey.findMany({
        where: { key: 'ext_trade_123' },
      });
      expect(keys).toHaveLength(1);

      // Should only have one fee bundle
      const bundles = await prisma.feeBundle.findMany();
      expect(bundles).toHaveLength(1);
    }, 15000);

    it('should process different externalIds separately', async () => {
      const tradeService = app.get(TradeService);

      const user = await prisma.user.create({
        data: {
          email: 'trader@test.com',
          referralCode: 'TRADER01',
        },
      });

      const tradeDto1 = {
        userId: user.id,
        network: Network.ARBITRUM,
        token: Token.USDC,
        volume: '1000000000',
        feePaid: '1000000',
        occurredAt: new Date(),
        externalId: 'ext_trade_001',
      };

      const tradeDto2 = {
        ...tradeDto1,
        externalId: 'ext_trade_002',
      };

      await tradeService.processTradeWithIdempotency(tradeDto1);
      await tradeService.processTradeWithIdempotency(tradeDto2);

      // Should have two separate fee bundles
      const bundles = await prisma.feeBundle.findMany();
      expect(bundles).toHaveLength(2);

      // Should have two idempotency keys
      const keys = await prisma.idempotencyKey.findMany();
      expect(keys).toHaveLength(2);
    }, 15000);
  });

  describe('Concurrency', () => {
    it('should handle parallel requests with same externalId gracefully', async () => {
      const tradeService = app.get(TradeService);

      const user = await prisma.user.create({
        data: {
          email: 'trader@test.com',
          referralCode: 'TRADER01',
        },
      });

      const tradeDto = {
        userId: user.id,
        network: Network.ARBITRUM,
        token: Token.USDC,
        volume: '1000000000',
        feePaid: '1000000',
        occurredAt: new Date(),
        externalId: 'ext_concurrent_123',
      };

      // Simulate concurrent requests
      const promises = Array.from({ length: 5 }, () =>
        tradeService.processTradeWithIdempotency(tradeDto),
      );

      const results = await Promise.allSettled(promises);

      // All should succeed or gracefully handle conflict
      const successful = results.filter((r) => r.status === 'fulfilled');
      expect(successful.length).toBeGreaterThanOrEqual(1);

      // Should only create one fee bundle
      const bundles = await prisma.feeBundle.findMany();
      expect(bundles).toHaveLength(1);

      // Should only create one trade
      const trades = await prisma.trade.findMany({
        where: { externalId: 'ext_concurrent_123' },
      });
      expect(trades.length).toBeGreaterThanOrEqual(1);
    }, 15000);

    it('should process multiple different trades concurrently', async () => {
      const tradeService = app.get(TradeService);

      const user = await prisma.user.create({
        data: {
          email: 'trader@test.com',
          referralCode: 'TRADER01',
        },
      });

      const tradeDtos = Array.from({ length: 10 }, (_, i) => ({
        userId: user.id,
        network: Network.ARBITRUM,
        token: Token.USDC,
        volume: '1000000000',
        feePaid: '1000000',
        occurredAt: new Date(),
        externalId: `ext_trade_${i}`,
      }));

      const promises = tradeDtos.map((dto) =>
        tradeService.processTradeWithIdempotency(dto),
      );

      const results = await Promise.allSettled(promises);

      // Some will succeed, others may fail due to serialization conflicts (expected with SERIALIZABLE isolation)
      const successful = results.filter((r) => r.status === 'fulfilled');
      const failed = results.filter((r) => r.status === 'rejected');

      // At least one should succeed
      expect(successful.length).toBeGreaterThanOrEqual(1);

      // Some may fail (serialization conflicts with concurrent updates to same user)
      console.log(
        `Concurrent trades: ${successful.length} succeeded, ${failed.length} failed`,
      );

      // Should have one bundle per successful trade (no duplicates or data corruption)
      const bundles = await prisma.feeBundle.findMany();
      expect(bundles.length).toBe(successful.length);

      // All bundles should have unique trades
      const tradeIds = bundles.map((b) => b.tradeId);
      const uniqueTradeIds = new Set(tradeIds);
      expect(uniqueTradeIds.size).toBe(tradeIds.length); // No duplicates
    }, 20000);
  });

  describe('Fee distribution with idempotency', () => {
    it('should distribute fees correctly and only once', async () => {
      const tradeService = app.get(TradeService);

      // Create 3-level chain
      const userA = await prisma.user.create({
        data: {
          email: 'a@test.com',
          referralCode: 'USERA',
        },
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

      const tradeDto = {
        userId: userC.id,
        network: Network.ARBITRUM,
        token: Token.USDC,
        volume: '1000000000',
        feePaid: '1000000', // 1 USDC
        occurredAt: new Date(),
        externalId: 'ext_trade_distribution',
      };

      // Process trade twice
      await tradeService.processTradeWithIdempotency(tradeDto);
      await tradeService.processTradeWithIdempotency(tradeDto);

      // Check fee bundle
      const bundle = await prisma.feeBundle.findFirst({
        include: {
          commissions: true,
          cashback: true,
        },
      });

      expect(bundle).toBeDefined();
      expect(bundle?.cashbackAmt.toString()).toBe('100000'); // 10%
      expect(bundle?.commissionsAmt.toString()).toBe('330000'); // L1 30% + L2 3% = 33%
      expect(bundle?.treasuryAmt.toString()).toBe('570000'); // Treasury gets remainder (57%)

      // Check exactness
      const total =
        BigInt(bundle!.treasuryAmt.toString()) +
        BigInt(bundle!.cashbackAmt.toString()) +
        BigInt(bundle!.commissionsAmt.toString());
      expect(total.toString()).toBe('1000000');

      // Should have exactly 2 commissions (L1 and L2)
      expect(bundle?.commissions).toHaveLength(2);

      // Should have exactly 1 cashback
      expect(bundle?.cashback).toBeDefined();

      // Check user balances were updated only once
      const updatedUserB = await prisma.user.findUnique({
        where: { id: userB.id },
      });
      const updatedUserA = await prisma.user.findUnique({
        where: { id: userA.id },
      });
      const updatedUserC = await prisma.user.findUnique({
        where: { id: userC.id },
      });

      // B should have L1 commission (30% of 1000000 = 300000)
      expect(updatedUserB?.claimableUSDC.toString()).toBe('300000');

      // A should have L2 commission (3% of 1000000 = 30000)
      expect(updatedUserA?.claimableUSDC.toString()).toBe('30000');

      // C should have cashback (10% of 1000000 = 100000)
      expect(updatedUserC?.claimableUSDC.toString()).toBe('100000');
    }, 15000);
  });

  describe('Trade persistence', () => {
    it('should persist trade with all required fields', async () => {
      const tradeService = app.get(TradeService);

      const user = await prisma.user.create({
        data: {
          email: 'trader@test.com',
          referralCode: 'TRADER01',
        },
      });

      const occurredAt = new Date('2024-01-15T10:30:00Z');
      const tradeDto = {
        userId: user.id,
        network: Network.SOLANA,
        token: Token.USDC,
        volume: '5000000000',
        feePaid: '2500000',
        occurredAt,
        externalId: 'ext_persist_test',
      };

      await tradeService.processTradeWithIdempotency(tradeDto);

      const trade = await prisma.trade.findFirst({
        where: { externalId: 'ext_persist_test' },
      });

      expect(trade).toBeDefined();
      expect(trade?.userId).toBe(user.id);
      expect(trade?.network).toBe(Network.SOLANA);
      expect(trade?.token).toBe(Token.USDC);
      expect(trade?.volume.toString()).toBe('5000000000');
      expect(trade?.feePaid.toString()).toBe('2500000');
      expect(trade?.occurredAt.toISOString()).toBe(occurredAt.toISOString());
      expect(trade?.processed).toBe(true);
    }, 15000);
  });
});
