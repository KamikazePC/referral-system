import {
  Injectable,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { User } from '../../generated/prisma';
import { customAlphabet } from 'nanoid';

@Injectable()
export class ReferralService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Generate a unique referral code
   */
  generateCode(userId: string): string {
    // Create short alphanumeric code: 8 chars, URL-safe
    const nanoid = customAlphabet('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', 8);
    return nanoid();
  }

  /**
   * Register a new user with optional referral code
   */
  async register(email: string, referralCode?: string): Promise<User> {
    // Check if email already exists
    const existing = await this.prisma.user.findUnique({
      where: { email },
    });

    if (existing) {
      throw new ConflictException('Email already registered');
    }

    let referrerId: string | undefined;

    // If referral code provided, validate and get referrer
    if (referralCode) {
      const referrer = await this.prisma.user.findUnique({
        where: { referralCode },
      });

      if (!referrer) {
        throw new NotFoundException('Invalid referral code');
      }

      referrerId = referrer.id;
    }

    // Generate unique referral code for new user
    let newReferralCode: string;
    let isUnique = false;

    while (!isUnique) {
      newReferralCode = this.generateCode('');
      const existing = await this.prisma.user.findUnique({
        where: { referralCode: newReferralCode },
      });
      if (!existing) {
        isUnique = true;
      }
    }

    // Create user
    const user = await this.prisma.user.create({
      data: {
        email,
        referralCode: newReferralCode!,
        referrerId,
      },
    });

    return user;
  }

  /**
   * Get referral network for a user
   * @param userId - User ID
   * @param depth - How many levels deep (1-3)
   * @param skip - Pagination offset
   * @param take - Pagination limit
   */
  async getNetwork(
    userId: string,
    depth: number = 1,
    skip: number = 0,
    take: number = 50,
  ): Promise<User[]> {
    // Validate depth
    if (depth < 1 || depth > 3) {
      depth = 1;
    }

    // Build include object based on depth
    const includeReferees: any = { referees: true };

    if (depth >= 2) {
      includeReferees.referees = {
        include: { referees: true },
      };
    }

    if (depth >= 3) {
      includeReferees.referees = {
        include: {
          referees: {
            include: { referees: true },
          },
        },
      };
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: includeReferees,
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Flatten the tree to get all referees
    const allReferees: User[] = [];
    const collectReferees = (users: any[], currentDepth: number) => {
      if (currentDepth > depth) return;

      for (const u of users) {
        allReferees.push(u);
        if (u.referees && u.referees.length > 0) {
          collectReferees(u.referees, currentDepth + 1);
        }
      }
    };

    if ((user as any).referees) {
      collectReferees((user as any).referees, 1);
    }

    // Apply pagination
    return allReferees.slice(skip, skip + take);
  }
}
