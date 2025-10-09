-- CreateEnum
CREATE TYPE "Network" AS ENUM ('ARBITRUM', 'SOLANA');

-- CreateEnum
CREATE TYPE "Token" AS ENUM ('USDC');

-- CreateEnum
CREATE TYPE "LedgerType" AS ENUM ('COMMISSION', 'CASHBACK', 'TREASURY');

-- CreateEnum
CREATE TYPE "ClaimStatus" AS ENUM ('PENDING', 'SETTLED');

-- CreateEnum
CREATE TYPE "CommissionLevel" AS ENUM ('L1', 'L2', 'L3');

-- CreateEnum
CREATE TYPE "CommissionRuleType" AS ENUM ('DEFAULT', 'KOL_DIRECT50', 'KOL_CUSTOM', 'WAIVED');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "apiKey" TEXT NOT NULL,
    "referralCode" TEXT NOT NULL,
    "referrerId" TEXT,
    "feeTierBps" INTEGER NOT NULL DEFAULT 100,
    "ruleType" "CommissionRuleType" NOT NULL DEFAULT 'DEFAULT',
    "customL1Bps" INTEGER,
    "customL2Bps" INTEGER,
    "customL3Bps" INTEGER,
    "feesWaived" BOOLEAN NOT NULL DEFAULT false,
    "claimableUSDC" DECIMAL(78,0) NOT NULL DEFAULT 0,
    "claimedUSDC" DECIMAL(78,0) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Trade" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "network" "Network" NOT NULL,
    "token" "Token" NOT NULL,
    "volume" DECIMAL(78,0) NOT NULL,
    "feePaid" DECIMAL(78,0) NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "externalId" TEXT,
    "processed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Trade_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FeeBundle" (
    "id" TEXT NOT NULL,
    "tradeId" TEXT NOT NULL,
    "network" "Network" NOT NULL,
    "token" "Token" NOT NULL,
    "feePaid" DECIMAL(78,0) NOT NULL,
    "treasuryAmt" DECIMAL(78,0) NOT NULL,
    "cashbackAmt" DECIMAL(78,0) NOT NULL,
    "commissionsAmt" DECIMAL(78,0) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FeeBundle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionLedger" (
    "id" TEXT NOT NULL,
    "bundleId" TEXT NOT NULL,
    "beneficiaryId" TEXT NOT NULL,
    "sourceUserId" TEXT NOT NULL,
    "level" "CommissionLevel" NOT NULL,
    "amount" DECIMAL(78,0) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommissionLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CashbackLedger" (
    "id" TEXT NOT NULL,
    "bundleId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amount" DECIMAL(78,0) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CashbackLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Claim" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amount" DECIMAL(78,0) NOT NULL,
    "status" "ClaimStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "Claim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdempotencyKey" (
    "key" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdempotencyKey_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_apiKey_key" ON "User"("apiKey");

-- CreateIndex
CREATE UNIQUE INDEX "User_referralCode_key" ON "User"("referralCode");

-- CreateIndex
CREATE INDEX "User_referrerId_idx" ON "User"("referrerId");

-- CreateIndex
CREATE UNIQUE INDEX "Trade_externalId_key" ON "Trade"("externalId");

-- CreateIndex
CREATE INDEX "Trade_userId_idx" ON "Trade"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "FeeBundle_tradeId_key" ON "FeeBundle"("tradeId");

-- CreateIndex
CREATE INDEX "FeeBundle_network_token_idx" ON "FeeBundle"("network", "token");

-- CreateIndex
CREATE INDEX "CommissionLedger_bundleId_idx" ON "CommissionLedger"("bundleId");

-- CreateIndex
CREATE INDEX "CommissionLedger_beneficiaryId_idx" ON "CommissionLedger"("beneficiaryId");

-- CreateIndex
CREATE INDEX "CommissionLedger_sourceUserId_idx" ON "CommissionLedger"("sourceUserId");

-- CreateIndex
CREATE INDEX "CommissionLedger_beneficiaryId_createdAt_idx" ON "CommissionLedger"("beneficiaryId", "createdAt");

-- CreateIndex
CREATE INDEX "CommissionLedger_sourceUserId_createdAt_idx" ON "CommissionLedger"("sourceUserId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CashbackLedger_bundleId_key" ON "CashbackLedger"("bundleId");

-- CreateIndex
CREATE INDEX "CashbackLedger_userId_idx" ON "CashbackLedger"("userId");

-- CreateIndex
CREATE INDEX "Claim_userId_idx" ON "Claim"("userId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trade" ADD CONSTRAINT "Trade_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeBundle" ADD CONSTRAINT "FeeBundle_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "Trade"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionLedger" ADD CONSTRAINT "CommissionLedger_bundleId_fkey" FOREIGN KEY ("bundleId") REFERENCES "FeeBundle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionLedger" ADD CONSTRAINT "CommissionLedger_beneficiaryId_fkey" FOREIGN KEY ("beneficiaryId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionLedger" ADD CONSTRAINT "CommissionLedger_sourceUserId_fkey" FOREIGN KEY ("sourceUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashbackLedger" ADD CONSTRAINT "CashbackLedger_bundleId_fkey" FOREIGN KEY ("bundleId") REFERENCES "FeeBundle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashbackLedger" ADD CONSTRAINT "CashbackLedger_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
