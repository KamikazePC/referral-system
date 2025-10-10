import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '../../generated/prisma';
import { Decimal } from '@prisma/client/runtime/library';

@Injectable()
export class ClaimsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Create a claim for a user
   * Validates amount <= claimableUSDC and updates balances atomically
   */
  async createClaim(
    userId: string,
    amountStr: string,
  ): Promise<{ ok: boolean; newClaimable: string; claimId: string }> {
    const amount = new Decimal(amountStr);

    if (amount.lessThanOrEqualTo(0)) {
      throw new BadRequestException('Claim amount must be positive');
    }

    return await this.prisma.$transaction(
      async (tx) => {
        // Lock the user row and get current balance
        const user = await tx.user.findUnique({
          where: { id: userId },
          select: { claimableUSDC: true, claimedUSDC: true },
        });

        if (!user) {
          throw new NotFoundException('User not found');
        }

        // Validate amount <= claimableUSDC
        if (amount.greaterThan(user.claimableUSDC)) {
          throw new BadRequestException(
            `Insufficient claimable balance. Available: ${user.claimableUSDC.toString()}, Requested: ${amount.toString()}`,
          );
        }

        // Create claim - MODIFIED to be SETTLED immediately
        const claim = await tx.claim.create({
          data: {
            userId,
            amount,
            status: 'SETTLED', // Changed from 'PENDING'
            settledAt: new Date(), // Add settlement timestamp
          },
        });

        // Update user balances: decrement claimableUSDC, increment claimedUSDC
        await tx.$executeRaw`
          UPDATE "User"
          SET 
            "claimableUSDC" = "claimableUSDC" - ${amountStr}::decimal,
            "claimedUSDC" = "claimedUSDC" + ${amountStr}::decimal
          WHERE id = ${userId}
        `;

        // Get updated balance
        const updatedUser = await tx.user.findUnique({
          where: { id: userId },
          select: { claimableUSDC: true },
        });

        return {
          ok: true,
          newClaimable: updatedUser!.claimableUSDC.toString(),
          claimId: claim.id,
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    );
  }
}
