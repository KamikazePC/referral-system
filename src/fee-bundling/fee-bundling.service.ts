import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ProfileService } from '../profile/profile.service';
import { retryOnSerializationError } from '../prisma/retry.extension';
import {
  Trade,
  FeeBundle,
  User,
  CommissionLevel,
  Prisma,
} from '../../generated/prisma';
import { Decimal } from '@prisma/client/runtime/library';

@Injectable()
export class FeeBundlingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly profileService: ProfileService,
  ) {}

  /**
   * Bundle fees for a trade and distribute to treasury, cashback, and commissions
   * Fully atomic with ReadCommitted isolation + automatic retry on conflicts
   */
  async bundleForTrade(trade: Trade, externalId?: string): Promise<FeeBundle> {
    return await retryOnSerializationError(
      () =>
        this.prisma.$transaction(
          async (tx) => {
            // 1. Idempotency check - if externalId provided, check/create key
            if (externalId) {
              const existingKey = await tx.idempotencyKey.findUnique({
                where: { key: externalId },
              });

              if (existingKey) {
                // Already processed, find and return existing trade's bundle
                const existingTrade = await tx.trade.findUnique({
                  where: { externalId },
                  include: { feeBundle: true },
                });

                if (existingTrade?.feeBundle) {
                  return existingTrade.feeBundle;
                }
              } else {
                // Create idempotency key
                await tx.idempotencyKey.create({
                  data: {
                    key: externalId,
                    scope: 'trade',
                  },
                });
              }
            }

            // 2. Check if Trade already processed (early return)
            const existingTrade = await tx.trade.findUnique({
              where: { id: trade.id },
              include: { feeBundle: true },
            });

            if (existingTrade?.processed && existingTrade.feeBundle) {
              return existingTrade.feeBundle;
            }

            // 3. Load trader with up to 3 levels of ancestry
            const trader = await tx.user.findUnique({
              where: { id: trade.userId },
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

            if (!trader) {
              throw new Error('Trader not found');
            }

            // 4. Convert feePaid to bigint for calculations
            const feePaid = BigInt(trade.feePaid.toString());

            // 5. Handle fees waived case - enforce feePaid = 0
            let treasuryAmt: bigint;
            let cashbackAmt: bigint;

            if (trader.feesWaived || feePaid === BigInt(0)) {
              treasuryAmt = BigInt(0);
              cashbackAmt = BigInt(0);
            } else {
              // Calculate cashback: 10%
              cashbackAmt = (feePaid * BigInt(1000)) / BigInt(10000); // 10%
            }

            // 6. Build ancestry array [L1, L2, L3]
            const ancestors: Array<{ user: User; level: CommissionLevel }> = [];

            if (trader.referrer && !trader.feesWaived && feePaid > BigInt(0)) {
              ancestors.push({
                user: trader.referrer,
                level: CommissionLevel.L1,
              });

              if (trader.referrer.referrer) {
                ancestors.push({
                  user: trader.referrer.referrer,
                  level: CommissionLevel.L2,
                });

                if (trader.referrer.referrer.referrer) {
                  ancestors.push({
                    user: trader.referrer.referrer.referrer,
                    level: CommissionLevel.L3,
                  });
                }
              }
            }

            // 7. Calculate commissions for each ancestor
            const commissions: Array<{
              beneficiaryId: string;
              level: CommissionLevel;
              amount: bigint;
            }> = [];

            let commissionsAmt = BigInt(0);

            for (const ancestor of ancestors) {
              const rule = this.profileService.resolveRule(ancestor.user);

              let bps: number;
              switch (ancestor.level) {
                case CommissionLevel.L1:
                  bps = rule.l1Bps;
                  break;
                case CommissionLevel.L2:
                  bps = rule.l2Bps;
                  break;
                case CommissionLevel.L3:
                  bps = rule.l3Bps;
                  break;
              }

              // Calculate commission amount: (feePaid * bps) / 10000
              const amount = (feePaid * BigInt(bps)) / BigInt(10000);
              commissionsAmt += amount;

              commissions.push({
                beneficiaryId: ancestor.user.id,
                level: ancestor.level,
                amount,
              });
            }

            // Treasury gets the remainder to ensure exact distribution
            if (trader.feesWaived || feePaid === BigInt(0)) {
              treasuryAmt = BigInt(0);
            } else {
              treasuryAmt = feePaid - cashbackAmt - commissionsAmt;
            }

            // 8. Validate exactness: treasury + cashback + sum(commissions) === feePaid
            this.validateExactness(
              feePaid,
              treasuryAmt,
              cashbackAmt,
              commissions.map((c) => c.amount),
            );

            // 9. Insert FeeBundle
            const feeBundle = await tx.feeBundle.create({
              data: {
                tradeId: trade.id,
                network: trade.network,
                token: trade.token,
                feePaid: new Decimal(feePaid.toString()),
                treasuryAmt: new Decimal(treasuryAmt.toString()),
                cashbackAmt: new Decimal(cashbackAmt.toString()),
                commissionsAmt: new Decimal(commissionsAmt.toString()),
              },
            });

            // 10. Insert CashbackLedger (even if amount = 0)
            await tx.cashbackLedger.create({
              data: {
                bundleId: feeBundle.id,
                userId: trader.id,
                amount: new Decimal(cashbackAmt.toString()),
              },
            });

            // Update trader's claimable balance if cashback > 0
            if (cashbackAmt > BigInt(0)) {
              await tx.$executeRaw`
            UPDATE "User"
            SET "claimableUSDC" = "claimableUSDC" + ${cashbackAmt.toString()}::decimal
            WHERE id = ${trader.id}
          `;
            }

            // 11. Insert CommissionLedger for each beneficiary (0-3 rows)
            for (const commission of commissions) {
              await tx.commissionLedger.create({
                data: {
                  bundleId: feeBundle.id,
                  beneficiaryId: commission.beneficiaryId,
                  sourceUserId: trader.id,
                  level: commission.level,
                  amount: new Decimal(commission.amount.toString()),
                },
              });

              // Update beneficiary's claimable balance if commission > 0
              if (commission.amount > BigInt(0)) {
                await tx.$executeRaw`
              UPDATE "User"
              SET "claimableUSDC" = "claimableUSDC" + ${commission.amount.toString()}::decimal
              WHERE id = ${commission.beneficiaryId}
            `;
              }
            }

            // 12. Mark Trade as processed
            await tx.trade.update({
              where: { id: trade.id },
              data: { processed: true },
            });

            return feeBundle;
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
            timeout: 15000, // 15 seconds
            maxWait: 5000, // 5 seconds max wait to acquire transaction
          },
        ),
      { maxRetries: 5, baseDelay: 100 },
    );
  }

  /**
   * Validate that treasury + cashback + commissions exactly equals feePaid
   * Throws BadRequestException if amounts don't match exactly
   */
  private validateExactness(
    feePaid: bigint,
    treasury: bigint,
    cashback: bigint,
    commissions: bigint[],
  ): void {
    const totalCommissions = commissions.reduce(
      (sum, amt) => sum + amt,
      BigInt(0),
    );
    const total = treasury + cashback + totalCommissions;

    if (total !== feePaid) {
      throw new BadRequestException(
        `Fee distribution mismatch: treasury(${treasury}) + cashback(${cashback}) + commissions(${totalCommissions}) = ${total}, but feePaid = ${feePaid}`,
      );
    }
  }
}
