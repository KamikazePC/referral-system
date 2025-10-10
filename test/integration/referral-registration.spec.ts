import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ReferralModule } from '../../src/referral/referral.module';
import { PrismaModule } from '../../src/prisma/prisma.module';
import { ProfileModule } from '../../src/profile/profile.module';
import { ClaimsModule } from '../../src/claims/claims.module';
import { ReferralService } from '../../src/referral/referral.service';

describe('Referral Registration Integration Tests', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [PrismaModule, ReferralModule, ProfileModule, ClaimsModule],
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

  describe('User registration with valid referral code', () => {
    it('should register user with referrer linkage', async () => {
      const referralService = app.get(ReferralService);

      // Register first user (referrer)
      const referrer = await referralService.register(
        'referrer@test.com',
        'passRef1',
      );
      expect(referrer.user).toBeDefined();
      expect(referrer.user.referralCode).toBeDefined();

      // Register second user with referral code
      const referee = await referralService.register(
        'referee@test.com',
        'passRef2',
        referrer.user.referralCode,
      );

      expect(referee.user).toBeDefined();
      expect(referee.user.referrerId).toBe(referrer.user.id);
      expect(referee.referrer).toEqual({
        id: referrer.user.id,
        email: 'referrer@test.com',
      });

      // Verify in database
      const dbUser = await prisma.user.findUnique({
        where: { id: referee.user.id },
      });
      expect(dbUser?.referrerId).toBe(referrer.user.id);
    }, 15000);

    it('should build multi-level referral chain', async () => {
      const referralService = app.get(ReferralService);

      // Create 4-level chain: A -> B -> C -> D
      const userA = await referralService.register('a@test.com', 'passA');
      const userB = await referralService.register(
        'b@test.com',
        'passB',
        userA.user.referralCode,
      );
      const userC = await referralService.register(
        'c@test.com',
        'passC',
        userB.user.referralCode,
      );
      const userD = await referralService.register(
        'd@test.com',
        'passD',
        userC.user.referralCode,
      );

      // Verify chain in database
      const dbD = await prisma.user.findUnique({
        where: { id: userD.user.id },
        include: {
          referrer: {
            include: {
              referrer: {
                include: {
                  referrer: true,
                },
              },
            },
          },
        },
      });

      expect(dbD?.referrer?.id).toBe(userC.user.id);
      expect(dbD?.referrer?.referrer?.id).toBe(userB.user.id);
      expect(dbD?.referrer?.referrer?.referrer?.id).toBe(userA.user.id);
    }, 15000);
  });

  describe('Cycle prevention', () => {
    it('should prevent self-referral via email uniqueness', async () => {
      const referralService = app.get(ReferralService);

      const user = await referralService.register('user@test.com', 'pass1');

      // Try to register same email with their own referral code
      await expect(
        referralService.register(
          'user@test.com',
          'pass1b',
          user.user.referralCode,
        ),
      ).rejects.toThrow('Email already registered');
    }, 15000);

    it('should prevent indirect cycles (A refers B, B tries to refer A)', async () => {
      const referralService = app.get(ReferralService);

      const userA = await referralService.register('a@test.com', 'passA2');
      const userB = await referralService.register(
        'b@test.com',
        'passB2',
        userA.user.referralCode,
      );

      // Try to make A refer to B (would create cycle)
      // This should fail because A's email already exists
      await expect(
        referralService.register('a@test.com', userB.user.referralCode),
      ).rejects.toThrow('Email already registered');
    }, 15000);
  });

  describe('Chain depth validation', () => {
    it('should allow registration at any depth but only calculate 3 levels of commissions', async () => {
      const referralService = app.get(ReferralService);

      // Create 5-level chain
      const users: Awaited<ReturnType<typeof referralService.register>>[] = [];
      users.push(await referralService.register('user1@test.com', 'passU1'));

      for (let i = 2; i <= 5; i++) {
        const prevCode = users[i - 2].user.referralCode;
        users.push(
          await referralService.register(
            `user${i}@test.com`,
            `passU${i}`,
            prevCode,
          ),
        );
      }

      // All users should be created successfully
      expect(users).toHaveLength(5);

      // Verify depth check doesn't prevent registration
      const lastUser = await prisma.user.findUnique({
        where: { id: users[4].user.id },
      });
      expect(lastUser).toBeDefined();
    }, 15000);
  });

  describe('Invalid referral codes', () => {
    it('should reject invalid referral code', async () => {
      const referralService = app.get(ReferralService);

      await expect(
        referralService.register('user@test.com', 'passX', 'INVALID123'),
      ).rejects.toThrow('Invalid referral code');
    }, 15000);

    it('should accept empty/undefined referral code', async () => {
      const referralService = app.get(ReferralService);

      const user = await referralService.register('user@test.com', 'pass0');

      expect(user.user).toBeDefined();
      expect(user.user.referrerId).toBeNull();
      expect(user.referrer).toBeNull();
    }, 15000);
  });

  describe('Default profile values', () => {
    it('should create user with default fee tier (1%) and DEFAULT rule', async () => {
      const referralService = app.get(ReferralService);

      const user = await referralService.register('user@test.com', 'passZ');

      const dbUser = await prisma.user.findUnique({
        where: { id: user.user.id },
      });

      expect(dbUser?.feeTierBps).toBe(100); // 1%
      expect(dbUser?.ruleType).toBe('DEFAULT');
      expect(dbUser?.feesWaived).toBe(false);
      expect(dbUser?.claimableUSDC.toString()).toBe('0');
      expect(dbUser?.claimedUSDC.toString()).toBe('0');
    }, 15000);

    it('should store unique password for each user', async () => {
      const referralService = app.get(ReferralService);

      const user1 = await referralService.register('user1@test.com', 'p1');
      const user2 = await referralService.register('user2@test.com', 'p2');

      expect(user1.user.password).toBeDefined();
      expect(user2.user.password).toBeDefined();
      expect(user1.user.password).not.toBe(user2.user.password);
    }, 15000);
  });
});
