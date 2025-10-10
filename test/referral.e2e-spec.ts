import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';

type RegisterResponse = {
  userId: string;
  password: string;
  referrer: { id: string } | null;
};

type GenerateResponse = {
  referralCode: string;
  url: string;
};

type EarningsResponse = {
  summary: { claimable: string; claimed: string };
  byLevel: Array<{ level: string; amount: string; count?: number }>;
};

type NetworkResponse = {
  nodes: Array<{ level: number }>;
};

type ClaimResponse = { ok: boolean; newClaimable: string };

// (deduplicated RegisterResponse)

describe('Referral System E2E Tests', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let http: Parameters<typeof request>[0];

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );

    await app.init();
    http = app.getHttpServer() as unknown as Parameters<typeof request>[0];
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
  }, 20000);

  describe('Full Referral Chain Flow', () => {
    it('should create A→B→C→D chain and verify commission distribution', async () => {
      // Step 1: Register user A
      const responseA = await request(http)
        .post('/api/referral/register')
        .send({ email: 'a@test.com', password: 'passwordA1' })
        .expect(201);

      const userA = responseA.body as unknown as RegisterResponse;
      expect(userA.userId).toBeDefined();
      expect(userA.password).toBeDefined();
      expect(userA.referrer).toBeNull();

      // Get A's referral code
      const codeARes = await request(http)
        .post('/api/referral/generate')
        .set('Authorization', `Bearer ${userA.password}`)
        .expect(200);
      const codeA = codeARes.body as unknown as GenerateResponse;

      // Step 2: Register user B with A's referral code
      const responseB = await request(http)
        .post('/api/referral/register')
        .send({
          email: 'b@test.com',
          password: 'passwordB1',
          referralCode: codeA.referralCode,
        })
        .expect(201);

      const userB = responseB.body as unknown as RegisterResponse;
      expect(userB.referrer!.id).toBe(userA.userId);

      // Get B's referral code
      const codeBRes = await request(http)
        .post('/api/referral/generate')
        .set('Authorization', `Bearer ${userB.password}`)
        .expect(200);
      const codeB = codeBRes.body as unknown as GenerateResponse;

      // Step 3: Register user C with B's referral code
      const responseC = await request(http)
        .post('/api/referral/register')
        .send({
          email: 'c@test.com',
          password: 'passwordC1',
          referralCode: codeB.referralCode,
        })
        .expect(201);

      const userC = responseC.body as unknown as RegisterResponse;
      expect(userC.referrer!.id).toBe(userB.userId);

      // Get C's referral code
      const codeCRes = await request(http)
        .post('/api/referral/generate')
        .set('Authorization', `Bearer ${userC.password}`)
        .expect(200);
      const codeC = codeCRes.body as unknown as GenerateResponse;

      // Step 4: Register user D with C's referral code
      const responseD = await request(http)
        .post('/api/referral/register')
        .send({
          email: 'd@test.com',
          password: 'passwordD1',
          referralCode: codeC.referralCode,
        })
        .expect(201);

      const userD = responseD.body as unknown as RegisterResponse;
      expect(userD.referrer!.id).toBe(userC.userId);

      // Step 5: D executes a trade (1 USDC = 1,000,000 minor units)
      const webhookSecret = process.env.WEBHOOK_SHARED_SECRET || 'test-secret';
      await request(http)
        .post('/api/webhook/trade')
        .set('x-signature', webhookSecret)
        .send({
          userId: userD.userId,
          tradeId: 'ext_trade_d_001',
          network: 'ARBITRUM',
          token: 'USDC',
          volume: '10000000000',
          feePaid: '1000000', // 1 USDC
          occurredAt: new Date().toISOString(),
        })
        .expect(200);

      // Step 6: Verify earnings
      // D should get cashback: 10% = 100,000
      const earningsD = await request(http)
        .get('/api/referral/earnings')
        .set('Authorization', `Bearer ${userD.password}`)
        .expect(200);

      expect(
        (earningsD.body as unknown as EarningsResponse).summary.claimable,
      ).toBe('100000'); // 10% cashback
      const cashbackD = (
        earningsD.body as unknown as EarningsResponse
      ).byLevel.find((l) => l.level === 'CASHBACK')!;
      expect(cashbackD.amount).toBe('100000');

      // C should get L1 commission: 30% = 300,000
      const earningsC = await request(http)
        .get('/api/referral/earnings')
        .set('Authorization', `Bearer ${userC.password}`)
        .expect(200);

      expect(
        (earningsC.body as unknown as EarningsResponse).summary.claimable,
      ).toBe('300000');
      const l1C = (earningsC.body as unknown as EarningsResponse).byLevel.find(
        (l) => l.level === 'L1',
      )!;
      expect(l1C.amount).toBe('300000');

      // B should get L2 commission: 3% = 30,000
      const earningsB = await request(http)
        .get('/api/referral/earnings')
        .set('Authorization', `Bearer ${userB.password}`)
        .expect(200);

      expect(
        (earningsB.body as unknown as EarningsResponse).summary.claimable,
      ).toBe('30000');
      const l2B = (earningsB.body as unknown as EarningsResponse).byLevel.find(
        (l) => l.level === 'L2',
      )!;
      expect(l2B.amount).toBe('30000');

      // A should get L3 commission: 2% = 20,000
      const earningsA = await request(http)
        .get('/api/referral/earnings')
        .set('Authorization', `Bearer ${userA.password}`)
        .expect(200);

      expect(
        (earningsA.body as unknown as EarningsResponse).summary.claimable,
      ).toBe('20000');
      const l3A = (earningsA.body as unknown as EarningsResponse).byLevel.find(
        (l) => l.level === 'L3',
      )!;
      expect(l3A.amount).toBe('20000');

      // Step 7: Verify fee bundle exactness (100% distribution)
      const feeBundle = await prisma.feeBundle.findFirst({
        include: { trade: true },
        where: { trade: { externalId: 'ext_trade_d_001' } },
      });

      expect(feeBundle).toBeDefined();
      expect(feeBundle?.treasuryAmt.toString()).toBe('550000'); // 55%
      expect(feeBundle?.cashbackAmt.toString()).toBe('100000'); // 10%
      expect(feeBundle?.commissionsAmt.toString()).toBe('350000'); // 35%

      // Total should equal feePaid
      const total =
        BigInt(feeBundle!.treasuryAmt.toString()) +
        BigInt(feeBundle!.cashbackAmt.toString()) +
        BigInt(feeBundle!.commissionsAmt.toString());
      expect(total.toString()).toBe('1000000'); // 100%

      // Step 8: C executes a trade
      await request(http)
        .post('/api/webhook/trade')
        .set('x-signature', webhookSecret)
        .send({
          userId: userC.userId,
          tradeId: 'ext_trade_c_001',
          network: 'ARBITRUM',
          token: 'USDC',
          volume: '10000000000',
          feePaid: '2000000', // 2 USDC
          occurredAt: new Date().toISOString(),
        })
        .expect(200);

      // Step 9: Verify updated earnings
      // C gets cashback from own trade: 200,000 + previous 0 = 200,000
      const earningsC2 = await request(http)
        .get('/api/referral/earnings')
        .set('Authorization', `Bearer ${userC.password}`)
        .expect(200);

      // C has L1 from D (300,000) + cashback from own trade (200,000) = 500,000
      expect(
        (earningsC2.body as unknown as EarningsResponse).summary.claimable,
      ).toBe('500000');

      // B gets L1 from C's trade: 30% of 2,000,000 = 600,000 + previous 30,000 = 630,000
      const earningsB2 = await request(http)
        .get('/api/referral/earnings')
        .set('Authorization', `Bearer ${userB.password}`)
        .expect(200);

      expect(
        (earningsB2.body as unknown as EarningsResponse).summary.claimable,
      ).toBe('630000');

      // A gets L2 from C's trade: 3% of 2,000,000 = 60,000 + previous 20,000 = 80,000
      const earningsA2 = await request(http)
        .get('/api/referral/earnings')
        .set('Authorization', `Bearer ${userA.password}`)
        .expect(200);

      expect(
        (earningsA2.body as unknown as EarningsResponse).summary.claimable,
      ).toBe('80000');

      // Verify second bundle exactness
      const feeBundle2 = await prisma.feeBundle.findFirst({
        include: { trade: true },
        where: { trade: { externalId: 'ext_trade_c_001' } },
      });

      expect(feeBundle2?.treasuryAmt.toString()).toBe('1100000'); // 55% of 2M
      expect(feeBundle2?.cashbackAmt.toString()).toBe('200000'); // 10% of 2M
      expect(feeBundle2?.commissionsAmt.toString()).toBe('700000'); // 35% of 2M

      const total2 =
        BigInt(feeBundle2!.treasuryAmt.toString()) +
        BigInt(feeBundle2!.cashbackAmt.toString()) +
        BigInt(feeBundle2!.commissionsAmt.toString());
      expect(total2.toString()).toBe('2000000'); // 100%
    }, 15000);
  });

  describe('Verify 100% fee distribution', () => {
    it('should always distribute exactly 100% of fees', async () => {
      // Register users
      const userARes0 = await request(http)
        .post('/api/referral/register')
        .send({ email: 'a@test.com', password: 'passwordA2' })
        .expect(201);
      const userA0 = userARes0.body as unknown as RegisterResponse;

      const codeARes = await request(http)
        .post('/api/referral/generate')
        .set('Authorization', `Bearer ${userA0.password}`)
        .expect(200);
      const codeA = codeARes.body as unknown as GenerateResponse;

      const userB = await request(http)
        .post('/api/referral/register')
        .send({
          email: 'b@test.com',
          password: 'passwordB2',
          referralCode: codeA.referralCode,
        })
        .expect(201);
      const userBBody = userB.body as unknown as RegisterResponse;

      // Test with various fee amounts
      const feeAmounts = ['1000000', '1234567', '9999999', '500000'];
      const webhookSecret = process.env.WEBHOOK_SHARED_SECRET || 'test-secret';

      for (const [index, feePaid] of feeAmounts.entries()) {
        await request(http)
          .post('/api/webhook/trade')
          .set('x-signature', webhookSecret)
          .send({
            userId: userBBody.userId,
            tradeId: `ext_trade_${index}`,
            network: 'ARBITRUM',
            token: 'USDC',
            volume: '10000000000',
            feePaid,
            occurredAt: new Date().toISOString(),
          })
          .expect(200);

        const bundle = await prisma.feeBundle.findFirst({
          include: { trade: true },
          where: { trade: { externalId: `ext_trade_${index}` } },
        });

        const total =
          BigInt(bundle!.treasuryAmt.toString()) +
          BigInt(bundle!.cashbackAmt.toString()) +
          BigInt(bundle!.commissionsAmt.toString());

        expect(total.toString()).toBe(feePaid);

        // Verify percentages are correct
        const expectedTreasury =
          (BigInt(feePaid) * BigInt(5500)) / BigInt(10000);
        const expectedCashback =
          (BigInt(feePaid) * BigInt(1000)) / BigInt(10000);
        const expectedCommissions =
          (BigInt(feePaid) * BigInt(3500)) / BigInt(10000);

        expect(bundle!.treasuryAmt.toString()).toBe(
          expectedTreasury.toString(),
        );
        expect(bundle!.cashbackAmt.toString()).toBe(
          expectedCashback.toString(),
        );
        expect(bundle!.commissionsAmt.toString()).toBe(
          expectedCommissions.toString(),
        );
      }
    }, 15000);
  });

  describe('Network visualization', () => {
    it('should show complete referral network', async () => {
      // Create chain A→B→C
      const userARes1 = await request(http)
        .post('/api/referral/register')
        .send({ email: 'a@test.com', password: 'passwordA3' })
        .expect(201);
      const userA1 = userARes1.body as unknown as RegisterResponse;

      const codeARes2 = await request(http)
        .post('/api/referral/generate')
        .set('Authorization', `Bearer ${userA1.password}`)
        .expect(200);
      const codeA2 = codeARes2.body as unknown as GenerateResponse;

      const userBRes0 = await request(http)
        .post('/api/referral/register')
        .send({
          email: 'b@test.com',
          password: 'passwordB3',
          referralCode: codeA2.referralCode,
        })
        .expect(201);
      const userB0 = userBRes0.body as unknown as RegisterResponse;

      const codeBRes = await request(http)
        .post('/api/referral/generate')
        .set('Authorization', `Bearer ${userB0.password}`)
        .expect(200);
      const codeB = codeBRes.body as unknown as GenerateResponse;

      await request(http)
        .post('/api/referral/register')
        .send({
          email: 'c@test.com',
          password: 'passwordC3',
          referralCode: codeB.referralCode,
        })
        .expect(201);

      // Get A's network
      const network = await request(http)
        .get('/api/referral/network')
        .set('Authorization', `Bearer ${userA1.password}`)
        .query({ depth: 3, limit: 50 })
        .expect(200);

      const networkBody = network.body as unknown as NetworkResponse;
      expect(networkBody.nodes).toHaveLength(2); // B and C
      expect(networkBody.nodes[0].level).toBe(1); // B is level 1
      expect(networkBody.nodes[1].level).toBe(2); // C is level 2
    }, 15000);
  });

  describe('Claims flow', () => {
    it('should allow users to claim earnings', async () => {
      // Setup: A→B, B trades
      const userARes2 = await request(http)
        .post('/api/referral/register')
        .send({ email: 'a@test.com', password: 'passwordA4' })
        .expect(201);
      const userA2 = userARes2.body as unknown as RegisterResponse;

      const codeARes4 = await request(http)
        .post('/api/referral/generate')
        .set('Authorization', `Bearer ${userA2.password}`)
        .expect(200);
      const codeA4 = codeARes4.body as unknown as GenerateResponse;

      const userBRes1 = await request(http)
        .post('/api/referral/register')
        .send({
          email: 'b@test.com',
          password: 'passwordB4',
          referralCode: codeA4.referralCode,
        })
        .expect(201);
      const userB1 = userBRes1.body as unknown as RegisterResponse;

      const webhookSecret = process.env.WEBHOOK_SHARED_SECRET || 'test-secret';
      await request(http)
        .post('/api/webhook/trade')
        .set('x-signature', webhookSecret)
        .send({
          userId: userB1.userId,
          tradeId: 'ext_trade_claim_test',
          network: 'ARBITRUM',
          token: 'USDC',
          volume: '10000000000',
          feePaid: '1000000',
          occurredAt: new Date().toISOString(),
        })
        .expect(200);

      // A should have 300,000 claimable
      const earnings = await request(http)
        .get('/api/referral/earnings')
        .set('Authorization', `Bearer ${userA2.password}`)
        .expect(200);

      expect(
        (earnings.body as unknown as EarningsResponse).summary.claimable,
      ).toBe('300000');

      // A claims 100,000
      const claim = await request(http)
        .post('/api/referral/claim')
        .set('Authorization', `Bearer ${userA2.password}`)
        .send({ amount: '100000' })
        .expect(200);

      const claimBody = claim.body as unknown as ClaimResponse;
      expect(claimBody.ok).toBe(true);
      expect(claimBody.newClaimable).toBe('200000');

      // Verify updated earnings
      const earnings2 = await request(http)
        .get('/api/referral/earnings')
        .set('Authorization', `Bearer ${userA2.password}`)
        .expect(200);

      const earnings2Body = earnings2.body as unknown as EarningsResponse;
      expect(earnings2Body.summary.claimable).toBe('200000');
      expect(earnings2Body.summary.claimed).toBe('100000');

      // Try to claim more than available (should fail)
      await request(http)
        .post('/api/referral/claim')
        .set('Authorization', `Bearer ${userA2.password}`)
        .send({ amount: '300000' })
        .expect(400);
    }, 15000);
  });
});
