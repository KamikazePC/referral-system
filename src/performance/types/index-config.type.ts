/**
 * Configuration for required database indexes
 */
export interface IndexConfig {
  table: string;
  name: string;
  columns: string[];
  unique?: boolean;
}

/**
 * Predefined list of required indexes for the referral system
 */
export const REQUIRED_INDEXES: IndexConfig[] = [
  // User indexes
  {
    table: 'User',
    name: 'User_email_key',
    columns: ['email'],
    unique: true,
  },
  {
    table: 'User',
    name: 'User_password_key',
    columns: ['password'],
    unique: true,
  },
  {
    table: 'User',
    name: 'User_referralCode_key',
    columns: ['referralCode'],
    unique: true,
  },
  {
    table: 'User',
    name: 'User_referrerId_idx',
    columns: ['referrerId'],
  },

  // Trade indexes
  {
    table: 'Trade',
    name: 'Trade_externalId_key',
    columns: ['externalId'],
    unique: true,
  },
  {
    table: 'Trade',
    name: 'Trade_userId_idx',
    columns: ['userId'],
  },

  // FeeBundle indexes
  {
    table: 'FeeBundle',
    name: 'FeeBundle_tradeId_key',
    columns: ['tradeId'],
    unique: true,
  },
  {
    table: 'FeeBundle',
    name: 'FeeBundle_network_token_idx',
    columns: ['network', 'token'],
  },

  // CommissionLedger indexes
  {
    table: 'CommissionLedger',
    name: 'CommissionLedger_bundleId_idx',
    columns: ['bundleId'],
  },
  {
    table: 'CommissionLedger',
    name: 'CommissionLedger_beneficiaryId_idx',
    columns: ['beneficiaryId'],
  },
  {
    table: 'CommissionLedger',
    name: 'CommissionLedger_sourceUserId_idx',
    columns: ['sourceUserId'],
  },
  {
    table: 'CommissionLedger',
    name: 'CommissionLedger_beneficiaryId_createdAt_idx',
    columns: ['beneficiaryId', 'createdAt'],
  },
  {
    table: 'CommissionLedger',
    name: 'CommissionLedger_sourceUserId_createdAt_idx',
    columns: ['sourceUserId', 'createdAt'],
  },

  // CashbackLedger indexes
  {
    table: 'CashbackLedger',
    name: 'CashbackLedger_bundleId_key',
    columns: ['bundleId'],
    unique: true,
  },
  {
    table: 'CashbackLedger',
    name: 'CashbackLedger_userId_idx',
    columns: ['userId'],
  },

  // Claim indexes
  {
    table: 'Claim',
    name: 'Claim_userId_idx',
    columns: ['userId'],
  },
];
