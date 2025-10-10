import { Test, TestingModule } from '@nestjs/testing';
import { ReferralService } from './referral.service';
import { PrismaService } from '../prisma/prisma.service';
import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  User,
  CommissionLevel,
  CommissionRuleType,
} from '../../generated/prisma';
import { Decimal } from '@prisma/client/runtime/library';

describe('ReferralService', () => {
  let service: ReferralService;
  let prismaService: PrismaService;

  const createMockUser = (id: string, referralCode: string): User => ({
    id,
    email: `${id}@test.com`,
    password: `key_${id}`,
    referralCode,
    referrerId: null,
    feeTierBps: 100,
    ruleType: CommissionRuleType.DEFAULT,
    customL1Bps: null,
    customL2Bps: null,
    customL3Bps: null,
    feesWaived: false,
    claimableUSDC: new Decimal(0),
    claimedUSDC: new Decimal(0),
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReferralService,
        {
          provide: PrismaService,
          useValue: {
            user: {
              findUnique: jest.fn(),
              create: jest.fn(),
            },
            commissionLedger: {
              groupBy: jest.fn(),
            },
            cashbackLedger: {
              aggregate: jest.fn(),
            },
            $queryRaw: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<ReferralService>(ReferralService);
    prismaService = module.get<PrismaService>(PrismaService);
  });

  describe('generateCode', () => {
    it('should generate 8-character alphanumeric code', () => {
      const code = service.generateCode();

      expect(code).toHaveLength(8);
      expect(code).toMatch(/^[0-9A-Z]+$/);
    });

    it('should generate unique codes', () => {
      const codes = new Set<string>();
      for (let i = 0; i < 100; i++) {
        codes.add(service.generateCode());
      }

      // Should have close to 100 unique codes (allowing for tiny collision chance)
      expect(codes.size).toBeGreaterThan(95);
    });
  });

  describe('generateOrGetCode', () => {
    it('should return existing referral code', async () => {
      const user = createMockUser('user1', 'ABCD1234');

      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(user);

      const result = await service.generateOrGetCode('user1');

      expect(result.referralCode).toBe('ABCD1234');
      expect(result.url).toBe('https://app.example.com/signup?ref=ABCD1234');
    });

    it('should throw NotFoundException if user does not exist', async () => {
      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(service.generateOrGetCode('nonexistent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('register', () => {
    it('should register user without referral code', async () => {
      (prismaService.user.findUnique as jest.Mock)
        .mockResolvedValueOnce(null) // Email not found
        .mockResolvedValueOnce(null); // Referral code unique

      const newUser = createMockUser('user1', 'NEWCODE1');
      (prismaService.user.create as jest.Mock).mockResolvedValue(newUser);

      const result = await service.register('test@example.com', 'pass12345');

      expect(result.user.id).toBe('user1');
      expect(result.referrer).toBeNull();
      /* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/unbound-method */
      expect(prismaService.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          email: 'test@example.com',
          password: 'pass12345',
          referrerId: undefined,
        }),
      });
      /* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/unbound-method */
    });

    it('should register user with valid referral code', async () => {
      const referrer = createMockUser('referrer1', 'REFCODE1');

      (prismaService.user.findUnique as jest.Mock)
        .mockResolvedValueOnce(null) // Email not found
        .mockResolvedValueOnce(referrer) // Referral code found
        .mockResolvedValueOnce({ referrerId: null }) // Depth check
        .mockResolvedValueOnce(null); // New referral code unique

      const newUser = createMockUser('user1', 'NEWCODE1');
      newUser.referrerId = 'referrer1';
      (prismaService.user.create as jest.Mock).mockResolvedValue(newUser);

      const result = await service.register(
        'test@example.com',
        'pass12345',
        'REFCODE1',
      );

      expect(result.user.id).toBe('user1');
      expect(result.user.referrerId).toBe('referrer1');
      expect(result.referrer).toMatchObject({
        id: 'referrer1',
        email: 'referrer1@test.com',
      });
    });

    it('should throw ConflictException if email already exists', async () => {
      const existingUser = createMockUser('user1', 'EXISTING');

      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(
        existingUser,
      );

      await expect(
        service.register('existing@example.com', 'pass12345'),
      ).rejects.toThrow(ConflictException);
    });

    it('should throw NotFoundException if referral code is invalid', async () => {
      (prismaService.user.findUnique as jest.Mock)
        .mockResolvedValueOnce(null) // Email not found
        .mockResolvedValueOnce(null); // Referral code not found

      await expect(
        service.register('test@example.com', 'pass12345', 'INVALID'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should handle referral code uniqueness collision and retry', async () => {
      (prismaService.user.findUnique as jest.Mock)
        .mockResolvedValueOnce(null) // Email not found
        .mockResolvedValueOnce({ id: 'existing', referralCode: 'COLLISION' }) // First code taken
        .mockResolvedValueOnce(null); // Second code unique

      const newUser = createMockUser('user1', 'UNIQUE123');
      (prismaService.user.create as jest.Mock).mockResolvedValue(newUser);

      const result = await service.register('test@example.com', 'pass12345');

      expect(result.user).toBeDefined();
    });
  });

  describe('getNetwork', () => {
    it('should return empty network if user has no referees', async () => {
      const user = createMockUser('user1', 'CODE1');

      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(user);
      (prismaService.$queryRaw as jest.Mock).mockResolvedValue([]);

      const result = await service.getNetwork('user1');

      expect(result.nodes).toEqual([]);
      expect(result.page.next).toBe(false);
      expect(result.page.cursor).toBeNull();
    });

    it('should return multi-level tree with correct levels', async () => {
      const user = createMockUser('user1', 'CODE1');

      const treeData = [
        {
          id: 'l1a',
          email: 'l1a@test.com',
          createdAt: new Date('2024-01-01'),
          level: 1,
        },
        {
          id: 'l1b',
          email: 'l1b@test.com',
          createdAt: new Date('2024-01-02'),
          level: 1,
        },
        {
          id: 'l2a',
          email: 'l2a@test.com',
          createdAt: new Date('2024-01-03'),
          level: 2,
        },
        {
          id: 'l3a',
          email: 'l3a@test.com',
          createdAt: new Date('2024-01-04'),
          level: 3,
        },
      ];

      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(user);
      (prismaService.$queryRaw as jest.Mock).mockResolvedValue(treeData);

      const result = await service.getNetwork('user1', 3, undefined, 50);

      expect(result.nodes).toHaveLength(4);
      expect(result.nodes[0].level).toBe(1);
      expect(result.nodes[3].level).toBe(3);
    });

    it('should handle pagination with cursor', async () => {
      const user = createMockUser('user1', 'CODE1');

      const page1 = [
        {
          id: 'l1a',
          email: 'l1a@test.com',
          createdAt: new Date('2024-01-01'),
          level: 1,
        },
        {
          id: 'l1b',
          email: 'l1b@test.com',
          createdAt: new Date('2024-01-02'),
          level: 1,
        },
        {
          id: 'l1c',
          email: 'l1c@test.com',
          createdAt: new Date('2024-01-03'),
          level: 1,
        }, // Extra for hasNext
      ];

      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(user);
      (prismaService.$queryRaw as jest.Mock).mockResolvedValue(page1);

      const result = await service.getNetwork('user1', 3, undefined, 2);

      expect(result.nodes).toHaveLength(2);
      expect(result.page.next).toBe(true);
      expect(result.page.cursor).toBe(page1[1].createdAt.toISOString());
    });

    it('should throw NotFoundException if user does not exist', async () => {
      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(service.getNetwork('nonexistent')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should limit depth to 1-3 range', async () => {
      const user = createMockUser('user1', 'CODE1');

      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(user);
      (prismaService.$queryRaw as jest.Mock).mockResolvedValue([]);

      // Depth 0 should default to 3
      await service.getNetwork('user1', 0);
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(prismaService.$queryRaw).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        3, // Depth should be 3
        expect.anything(),
        expect.anything(),
      );

      // Depth 5 should cap at 3
      await service.getNetwork('user1', 5);
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(prismaService.$queryRaw).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        3, // Depth should be capped at 3
        expect.anything(),
        expect.anything(),
      );
    });
  });

  describe('getEarnings', () => {
    it('should return summary with claimable and claimed amounts', async () => {
      const user = {
        claimableUSDC: new Decimal('1000000'),
        claimedUSDC: new Decimal('500000'),
      };

      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(user);
      (prismaService.commissionLedger.groupBy as jest.Mock).mockResolvedValue(
        [],
      );
      (prismaService.cashbackLedger.aggregate as jest.Mock).mockResolvedValue({
        _count: 0,
        _sum: { amount: new Decimal(0) },
      });
      (prismaService.$queryRaw as jest.Mock).mockResolvedValue([]);

      const result = await service.getEarnings('user1', {});

      expect(result.summary.claimable).toBe('1000000');
      expect(result.summary.claimed).toBe('500000');
    });

    it('should return earnings grouped by level including cashback', async () => {
      const user = {
        claimableUSDC: new Decimal('1000000'),
        claimedUSDC: new Decimal('0'),
      };

      const commissionsGrouped = [
        {
          level: CommissionLevel.L1,
          _count: 5,
          _sum: { amount: new Decimal('500000') },
        },
        {
          level: CommissionLevel.L2,
          _count: 3,
          _sum: { amount: new Decimal('30000') },
        },
      ];

      const cashbackAgg = {
        _count: 10,
        _sum: { amount: new Decimal('100000') },
      };

      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(user);
      (prismaService.commissionLedger.groupBy as jest.Mock).mockResolvedValue(
        commissionsGrouped,
      );
      (prismaService.cashbackLedger.aggregate as jest.Mock).mockResolvedValue(
        cashbackAgg,
      );
      (prismaService.$queryRaw as jest.Mock).mockResolvedValue([]);

      const result = await service.getEarnings('user1', {});

      expect(result.byLevel).toHaveLength(3); // CASHBACK + L1 + L2
      expect(result.byLevel[0].level).toBe('CASHBACK');
      expect(result.byLevel[0].amount).toBe('100000');
      expect(result.byLevel[1].level).toBe(CommissionLevel.L1);
      expect(result.byLevel[1].amount).toBe('500000');
    });

    it('should filter earnings by date range', async () => {
      const user = {
        claimableUSDC: new Decimal('1000000'),
        claimedUSDC: new Decimal('0'),
      };

      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(user);
      (prismaService.commissionLedger.groupBy as jest.Mock).mockResolvedValue(
        [],
      );
      (prismaService.cashbackLedger.aggregate as jest.Mock).mockResolvedValue({
        _count: 0,
        _sum: { amount: new Decimal(0) },
      });
      (prismaService.$queryRaw as jest.Mock).mockResolvedValue([]);

      await service.getEarnings('user1', {
        from: '2024-01-01T00:00:00Z',
        to: '2024-12-31T23:59:59Z',
      });

      /* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/unbound-method */
      expect(prismaService.commissionLedger.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            createdAt: {
              gte: expect.any(Date),
              lte: expect.any(Date),
            },
          }),
        }),
      );
      /* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/unbound-method */
    });

    it('should filter earnings by commission level', async () => {
      const user = {
        claimableUSDC: new Decimal('1000000'),
        claimedUSDC: new Decimal('0'),
      };

      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(user);
      (prismaService.commissionLedger.groupBy as jest.Mock).mockResolvedValue([
        {
          level: CommissionLevel.L1,
          _count: 5,
          _sum: { amount: new Decimal('500000') },
        },
      ]);
      (prismaService.cashbackLedger.aggregate as jest.Mock).mockResolvedValue({
        _count: 0,
        _sum: { amount: new Decimal(0) },
      });
      (prismaService.$queryRaw as jest.Mock).mockResolvedValue([]);

      const result = await service.getEarnings('user1', {
        level: CommissionLevel.L1,
      });

      /* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/unbound-method */
      expect(prismaService.commissionLedger.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            level: CommissionLevel.L1,
          }),
        }),
      );
      /* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/unbound-method */

      // Cashback should not be included when filtering by level
      expect(result.byLevel.every((item) => item.level !== 'CASHBACK')).toBe(
        true,
      );
    });

    it('should return earnings by referee with trade timestamps', async () => {
      const user = {
        claimableUSDC: new Decimal('1000000'),
        claimedUSDC: new Decimal('0'),
      };

      const byReferee = [
        {
          sourceUserId: 'ref1',
          email: 'ref1@test.com',
          level: 'L1',
          totalAmount: '300000',
          lastTradeAt: new Date('2024-01-15'),
        },
        {
          sourceUserId: 'ref2',
          email: 'ref2@test.com',
          level: 'L2',
          totalAmount: '30000',
          lastTradeAt: new Date('2024-01-10'),
        },
      ];

      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(user);
      (prismaService.commissionLedger.groupBy as jest.Mock).mockResolvedValue(
        [],
      );
      (prismaService.cashbackLedger.aggregate as jest.Mock).mockResolvedValue({
        _count: 0,
        _sum: { amount: new Decimal(0) },
      });
      (prismaService.$queryRaw as jest.Mock).mockResolvedValue(byReferee);

      const result = await service.getEarnings('user1', {});

      expect(result.byReferee).toHaveLength(2);
      expect(result.byReferee[0].userId).toBe('ref1');
      expect(result.byReferee[0].amount).toBe('300000');
      expect(result.byReferee[0].lastTradeAt).toBe('2024-01-15T00:00:00.000Z');
    });

    it('should throw NotFoundException if user does not exist', async () => {
      (prismaService.user.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(service.getEarnings('nonexistent', {})).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
