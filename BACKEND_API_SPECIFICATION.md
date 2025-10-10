# Backend API Specification

**Version:** 1.0  
**Last Updated:** October 10, 2025  
**Base URL (Development):** `http://localhost:3000`  
**Base URL (Production):** `https://api.yourdomain.com`

---

## Table of Contents

1. [System Overview](#system-overview)
2. [Authentication](#authentication)
3. [Data Models & Enums](#data-models--enums)
4. [API Endpoints](#api-endpoints)
5. [Commission Rules](#commission-rules)
6. [Fee Distribution Flow](#fee-distribution-flow)
7. [USDC Amount Handling](#usdc-amount-handling)
8. [Error Response Format](#error-response-format)
9. [TypeScript Types for Frontend](#typescript-types-for-frontend)
10. [Example API Client Implementation](#example-api-client-implementation)
11. [Key Business Rules](#key-business-rules)
12. [Rate Limiting](#rate-limiting)
13. [Testing Examples](#testing-examples)

---

## System Overview

### Architecture

- **Framework:** NestJS (TypeScript)
- **Database:** PostgreSQL with Prisma ORM
- **Authentication:** API Key (Bearer token)
- **Rate Limiting:** Built-in throttler (configurable per endpoint)

### Core Modules

- **Referral Module:** User registration, network queries, earnings aggregation
- **Claims Module:** Claim processing with transactional integrity
- **Trade Module:** Trade ingestion and fee processing
- **Fee Bundling Module:** Fee distribution (treasury, cashback, commissions)
- **Profile Module:** User profile and commission rule management
- **Webhook Module:** External trade event ingestion
- **Auth Module:** API key validation guards

### Key Features

- Multi-level referral system (up to 3 levels)
- Flexible commission rules (default, KOL, custom)
- Atomic claim processing with serializable transactions
- Idempotent trade processing
- Recursive CTE for efficient network queries
- Cursor-based pagination

---

## Authentication

### Password Authentication

All protected endpoints require a password sent as a Bearer token.

```http
Authorization: Bearer <password>
```

### How Passwords Work

1. **Provided:** Client supplies a password during registration
2. **Storage:** Stored in `User.password` field (unique, indexed)
3. **Validation:** Database lookup on each authenticated request
4. **Returned:** Returned in registration/login responses
5. **Rotation:** Update the password in database to rotate

### Authentication Guards

- **AuthGuard:** Requires valid password (401 if missing/invalid)
- **OptionalAuthGuard:** Allows requests with or without auth
- **WebhookSignatureGuard:** Validates webhook signature via shared secret

### Example Request

```bash
curl -X GET http://localhost:3000/api/referral/earnings \
  -H "Authorization: Bearer clxxx1234567890abcdef" \
  -H "Content-Type: application/json"
```

---

## Data Models & Enums

### Enums

```typescript
enum Network {
  ARBITRUM = 'ARBITRUM',
  SOLANA = 'SOLANA',
}

enum Token {
  USDC = 'USDC',
}

enum CommissionLevel {
  L1 = 'L1', // Direct referral
  L2 = 'L2', // Second level
  L3 = 'L3', // Third level
}

enum ClaimStatus {
  PENDING = 'PENDING',
  SETTLED = 'SETTLED',
}

enum CommissionRuleType {
  DEFAULT = 'DEFAULT', // Standard 30/3/2%
  KOL_DIRECT50 = 'KOL_DIRECT50', // 50% direct, 0% L2/L3
  KOL_CUSTOM = 'KOL_CUSTOM', // Custom percentages
  WAIVED = 'WAIVED', // No commissions
}
```

### User Model

```typescript
interface User {
  id: string; // CUID (e.g., "clxxx...")
  email: string; // Unique
  password: string; // Unique password provided at registration
  referralCode: string; // Unique, 8-char alphanumeric
  referrerId: string | null; // ID of parent referrer

  // Profile & Commission Settings
  feeTierBps: number; // Default: 100 (1.00%)
  ruleType: CommissionRuleType; // Default: DEFAULT
  customL1Bps: number | null; // Custom L1 commission % (optional)
  customL2Bps: number | null; // Custom L2 commission % (optional)
  customL3Bps: number | null; // Custom L3 commission % (optional)
  feesWaived: boolean; // Default: false

  // Accounting (stored as Decimal, returned as string)
  claimableUSDC: string; // Available to claim (micro-USDC)
  claimedUSDC: string; // Already claimed (micro-USDC)

  // Timestamps
  createdAt: Date;
  updatedAt: Date;
}
```

### Trade Model

```typescript
interface Trade {
  id: string; // CUID or external ID
  userId: string; // Trader's user ID
  network: Network; // ARBITRUM | SOLANA
  token: Token; // USDC
  volume: string; // Trade volume in token minor units
  feePaid: string; // Exact fee paid (micro-USDC)
  occurredAt: Date; // When trade happened
  externalId: string | null; // For idempotency (tradeId from webhook)
  processed: boolean; // Whether fee distribution completed
  createdAt: Date;
}
```

### FeeBundle Model

```typescript
interface FeeBundle {
  id: string; // CUID
  tradeId: string; // Unique reference to Trade
  network: Network;
  token: Token;
  feePaid: string; // Total fee (micro-USDC)
  treasuryAmt: string; // 55% of fee
  cashbackAmt: string; // 10% of fee
  commissionsAmt: string; // 35% of fee
  createdAt: Date;
}
```

### CommissionLedger Model

```typescript
interface CommissionLedger {
  id: string; // CUID
  bundleId: string; // Reference to FeeBundle
  beneficiaryId: string; // User receiving commission
  sourceUserId: string; // Trader who generated the trade
  level: CommissionLevel; // L1, L2, or L3
  amount: string; // Commission amount (micro-USDC)
  createdAt: Date;
}
```

### CashbackLedger Model

```typescript
interface CashbackLedger {
  id: string; // CUID
  bundleId: string; // Reference to FeeBundle (unique)
  userId: string; // Trader receiving cashback
  amount: string; // Cashback amount (micro-USDC)
  createdAt: Date;
}
```

### Claim Model

```typescript
interface Claim {
  id: string; // CUID
  userId: string; // User who made the claim
  amount: string; // Claimed amount (micro-USDC)
  status: ClaimStatus; // PENDING | SETTLED
  createdAt: Date;
  settledAt: Date | null; // When claim was settled
}
```

---

## API Endpoints

### 1. Register User

Register a new user with optional referral code.

```http
POST /api/referral/register
```

**Authentication:** Optional (OptionalAuthGuard)  
**Rate Limit:** 60 requests per minute

#### Request Body

```json
{
  "email": "user@example.com", // Required, valid email format
  "password": "strong-password", // Required, 8-128 chars
  "referralCode": "ABC12345" // Optional, 8-character code
}
```

#### Success Response (201 Created)

```json
{
  "userId": "clxxx1234567890",
  "password": "strong-password",
  "referrer": {
    // null if no referral code provided
    "id": "clzzz1111222233",
    "email": "referrer@example.com"
  }
}
```

#### Error Responses

```json
// 409 Conflict - Email already exists
{
  "statusCode": 409,
  "message": "Email already registered",
  "error": "Conflict"
}

// 404 Not Found - Invalid referral code
{
  "statusCode": 404,
  "message": "Invalid referral code",
  "error": "Not Found"
}

// 400 Bad Request - Validation error
{
  "statusCode": 400,
  "message": [
    "email must be an email"
  ],
  "error": "Bad Request"
}
```

#### Implementation Notes

- Referral code is auto-generated during registration (8-char alphanumeric)
- Email must be unique
- Password is provided by client and stored uniquely
- Can register beyond 3 levels deep, but only top 3 ancestors get commissions
- No circular references possible (enforced by unique email)

---

### 2. Generate Referral Code

Get the user's referral code and shareable URL.

```http
POST /api/referral/generate
```

**Authentication:** Required (AuthGuard)  
**Rate Limit:** 60 requests per minute

#### Request Body

None (empty body)

#### Success Response (200 OK)

```json
{
  "referralCode": "ABC12345",
  "url": "https://app.example.com/signup?ref=ABC12345"
}
```

#### Error Responses

```json
// 401 Unauthorized - Missing or invalid password
{
  "statusCode": 401,
  "message": "Invalid password",
  "error": "Unauthorized"
}

// 404 Not Found - User doesn't exist
{
  "statusCode": 404,
  "message": "User not found",
  "error": "Not Found"
}
```

#### Implementation Notes

- **Idempotent:** Returns existing referral code (generated during registration)
- URL format can be customized in backend service
- Referral code is always present (created with user)

---

### 3. Get Referral Network

Retrieve the user's referral network with breadth-first pagination.

```http
GET /api/referral/network?depth=3&cursor=2025-01-01T00:00:00.000Z&limit=50
```

**Authentication:** Required (AuthGuard)  
**Rate Limit:** 60 requests per minute

#### Query Parameters

| Parameter | Type   | Required | Default | Range | Description                      |
| --------- | ------ | -------- | ------- | ----- | -------------------------------- |
| depth     | number | No       | 3       | 1-3   | Levels deep to traverse          |
| cursor    | string | No       | null    | -     | ISO date string for pagination   |
| limit     | number | No       | 50      | 1-50  | Maximum nodes to return per page |

#### Success Response (200 OK)

```json
{
  "nodes": [
    {
      "userId": "clxxx1234567890",
      "level": 1, // 1 = direct referral, 2 = L2, 3 = L3
      "email": "referee1@example.com",
      "joinedAt": "2025-10-01T12:00:00.000Z"
    },
    {
      "userId": "clyyy9876543210",
      "level": 1,
      "email": "referee2@example.com",
      "joinedAt": "2025-10-02T14:30:00.000Z"
    },
    {
      "userId": "clzzz5555666677",
      "level": 2,
      "email": "referee3@example.com",
      "joinedAt": "2025-10-03T09:15:00.000Z"
    }
  ],
  "page": {
    "cursor": "2025-10-03T09:15:00.000Z", // Use for next page
    "next": true // false if last page
  }
}
```

#### Error Responses

```json
// 401 Unauthorized
{
  "statusCode": 401,
  "message": "Invalid password",
  "error": "Unauthorized"
}

// 404 Not Found
{
  "statusCode": 404,
  "message": "User not found",
  "error": "Not Found"
}
```

#### Implementation Notes

- Uses **recursive CTE** for efficient breadth-first traversal
- Results sorted by **level** (ascending), then **createdAt** (ascending)
- **Cursor** is the `createdAt` timestamp of the last item in current page
- To fetch next page, pass the `cursor` value from previous response
- If `page.next` is `false`, no more results available
- `level` represents depth: 1 = direct referrals, 2 = grandchildren, 3 = great-grandchildren

#### Example: Pagination Flow

```typescript
// First page
const page1 = await getNetwork({ depth: 3, limit: 50 });
// Returns 50 nodes, cursor: "2025-10-05T10:00:00.000Z", next: true

// Second page
const page2 = await getNetwork({
  depth: 3,
  limit: 50,
  cursor: page1.page.cursor,
});
// Returns remaining nodes, next: false
```

---

### 4. Get Earnings

Retrieve comprehensive earnings breakdown with filtering options.

```http
GET /api/referral/earnings?from=2025-01-01&to=2025-12-31&level=L1
```

**Authentication:** Required (AuthGuard)  
**Rate Limit:** 60 requests per minute

#### Query Parameters (All Optional)

| Parameter | Type   | Required | Format                | Description                   |
| --------- | ------ | -------- | --------------------- | ----------------------------- |
| from      | string | No       | ISO date (YYYY-MM-DD) | Filter trades from this date  |
| to        | string | No       | ISO date (YYYY-MM-DD) | Filter trades until this date |
| level     | string | No       | L1, L2, or L3         | Filter by commission level    |

#### Success Response (200 OK)

```json
{
  "summary": {
    "claimable": "12340000", // 12.34 USDC (micro-USDC)
    "claimed": "5670000" // 5.67 USDC (already claimed)
  },
  "byLevel": [
    {
      "level": "CASHBACK", // Cashback from own trades
      "count": 15, // Number of cashback entries
      "amount": "3450000" // 3.45 USDC total
    },
    {
      "level": "L1", // Direct referral commissions
      "count": 120,
      "amount": "7890000" // 7.89 USDC total
    },
    {
      "level": "L2",
      "count": 45,
      "amount": "890000"
    },
    {
      "level": "L3",
      "count": 12,
      "amount": "110000"
    }
  ],
  "byReferee": [
    {
      "userId": "clxxx1234567890",
      "email": "toptrade@example.com",
      "level": "L1",
      "amount": "4560000", // 4.56 USDC from this referee
      "lastTradeAt": "2025-10-09T15:30:00.000Z"
    },
    {
      "userId": "clyyy9876543210",
      "email": "active@example.com",
      "level": "L1",
      "amount": "2340000",
      "lastTradeAt": "2025-10-08T10:00:00.000Z"
    },
    {
      "userId": "clzzz5555666677",
      "email": "secondlevel@example.com",
      "level": "L2",
      "amount": "890000",
      "lastTradeAt": "2025-10-07T12:00:00.000Z"
    }
  ]
}
```

#### Error Responses

```json
// 401 Unauthorized
{
  "statusCode": 401,
  "message": "Invalid API key",
  "error": "Unauthorized"
}

// 404 Not Found
{
  "statusCode": 404,
  "message": "User not found",
  "error": "Not Found"
}

// 400 Bad Request - Invalid date format
{
  "statusCode": 400,
  "message": ["from must be a valid ISO 8601 date string"],
  "error": "Bad Request"
}
```

#### Implementation Notes

- **All amounts in micro-USDC** (6 decimals): 1,000,000 = 1 USDC
- **summary:** Quick totals from `User` table (fast)
- **byLevel:** Grouped aggregation of all earnings by type
  - Includes CASHBACK if no `level` filter specified
  - Only includes specified level if `level` filter provided
- **byReferee:** Per-referee breakdown of commissions
  - Shows which referrals are generating the most revenue
  - Sorted by `amount` descending (top earners first)
  - Includes last trade timestamp for each referee
- **Date filters** apply to `Trade.occurredAt`, not ledger creation time
- **Efficient queries** using existing database indexes

---

### 5. Claim Earnings

Submit a claim to withdraw available earnings.

```http
POST /api/referral/claim
```

**Authentication:** Required (AuthGuard)  
**Rate Limit:** 60 requests per minute

#### Request Body

```json
{
  "amount": "1000000" // Micro-USDC (1.00 USDC)
}
```

**Validation Rules:**

- Must be a positive integer string (regex: `/^\d+$/`)
- Must be greater than 0
- Must not exceed `claimableUSDC` balance

#### Success Response (200 OK)

```json
{
  "ok": true,
  "newClaimable": "11340000", // Updated claimable balance
  "claimId": "clccc7777888899" // Claim record ID
}
```

#### Error Responses

```json
// 400 Bad Request - Invalid amount
{
  "statusCode": 400,
  "message": "Claim amount must be positive",
  "error": "Bad Request"
}

// 400 Bad Request - Insufficient balance
{
  "statusCode": 400,
  "message": "Insufficient claimable balance. Available: 500000, Requested: 1000000",
  "error": "Bad Request"
}

// 400 Bad Request - Format validation
{
  "statusCode": 400,
  "message": ["amount must be a positive integer string"],
  "error": "Bad Request"
}

// 401 Unauthorized
{
  "statusCode": 401,
  "message": "Invalid API key",
  "error": "Unauthorized"
}

// 404 Not Found
{
  "statusCode": 404,
  "message": "User not found",
  "error": "Not Found"
}
```

#### Implementation Notes

- **Atomic transaction** with serializable isolation level
- **Balance updates** are atomic:
  1. Decrements `claimableUSDC` by amount
  2. Increments `claimedUSDC` by amount
- Creates `Claim` record with status `PENDING`
- Returns updated `claimableUSDC` balance
- **Concurrency safe:** Multiple simultaneous claims handled correctly
- **Validation order:**
  1. Amount format (positive integer string)
  2. Amount > 0
  3. Amount <= claimableUSDC

---

### 6. Trade Webhook

Process a trade event from external system.

```http
POST /api/webhook/trade
```

**Authentication:** Signature-based (WebhookSignatureGuard)  
**Rate Limit:** 30 requests per second per IP

#### Headers

```http
Content-Type: application/json
x-signature: <WEBHOOK_SHARED_SECRET>
```

The `x-signature` header must match the `WEBHOOK_SHARED_SECRET` environment variable.

#### Request Body

```json
{
  "tradeId": "ext-trade-123456", // External trade ID (for idempotency)
  "userId": "clxxx1234567890", // User who made the trade
  "volume": "100000000", // Trade volume in token minor units
  "feePaid": "500000", // Fee paid in micro-USDC (0.50 USDC)
  "token": "USDC",
  "network": "ARBITRUM", // or "SOLANA"
  "occurredAt": "2025-10-09T12:00:00.000Z" // ISO 8601 timestamp
}
```

**Validation Rules:**

- `tradeId`: Required string
- `userId`: Required string (must exist in database)
- `volume`: Positive integer string (regex: `/^\d+$/`)
- `feePaid`: Positive integer string (regex: `/^\d+$/`)
- `token`: Must be "USDC"
- `network`: Must be "ARBITRUM" or "SOLANA"
- `occurredAt`: Valid ISO 8601 date string

#### Success Response (200 OK)

```json
{
  "processed": true,
  "bundleId": "clbbb4444555566",
  "trade": {
    "id": "trade_abc123",
    "userId": "clxxx1234567890",
    "network": "ARBITRUM",
    "token": "USDC",
    "volume": "100000000",
    "feePaid": "1000000",
    "occurredAt": "2025-10-09T12:00:00.000Z",
    "externalId": "ext-trade-123456"
  },
  "feeDistribution": {
    "treasury": "550000",
    "cashback": "100000",
    "commissions": "350000",
    "beneficiaries": [
      {
        "userId": "clyyy9876543210",
        "level": "L1",
        "amount": "300000"
      },
      {
        "userId": "clzzz5555666677",
        "level": "L2",
        "amount": "30000"
      },
      {
        "userId": "claaa1111222233",
        "level": "L3",
        "amount": "20000"
      }
    ]
  }
}
```

**Response Fields:**

- `processed`: Always `true` on success
- `bundleId`: Unique ID of the FeeBundle created
- `trade`: Complete trade details (micro-USDC amounts)
- `feeDistribution`: Breakdown of how the fee was distributed
  - `treasury`: Amount allocated to treasury (55%)
  - `cashback`: Amount given back to trader (10%)
  - `commissions`: Total commission amount (35%)
  - `beneficiaries`: Array of users who received commissions with their amounts

#### Error Responses

```json
// 401 Unauthorized - Invalid signature
{
  "statusCode": 401,
  "message": "Invalid webhook signature",
  "error": "Unauthorized"
}

// 400 Bad Request - Validation error
{
  "statusCode": 400,
  "message": [
    "feePaid must be a positive integer string"
  ],
  "error": "Bad Request"
}

// 429 Too Many Requests - Rate limit exceeded
{
  "statusCode": 429,
  "message": "ThrottlerException: Too Many Requests"
}
```

#### Implementation Notes

- **Idempotent:** Duplicate `tradeId` will not create duplicate records
- **Triggers complete fee distribution:**
  1. Creates `Trade` record
  2. Creates `FeeBundle` record
  3. Distributes fees:
     - 55% → Treasury (stored, not distributed)
     - 10% → Cashback to trader
     - 35% → Commissions (split among L1/L2/L3)
  4. Creates `CommissionLedger` entries
  5. Creates `CashbackLedger` entry
  6. Updates `claimableUSDC` for all beneficiaries
- **Transaction safety:** All operations in serializable transaction
- **Referral chain traversal:** Up to 3 levels
- **Commission calculation:** Based on trader's referrer chain and their rule types

---

## Commission Rules

### Overview

Commission rules determine how the 35% commission pool (of `feePaid`) is distributed among referrers.

### Rule Types

#### 1. DEFAULT (Standard)

**Total:** 35% of feePaid

```
L1 (Direct referrer):    30% of feePaid  (3000 bps)
L2 (Grandparent):         3% of feePaid  (300 bps)
L3 (Great-grandparent):   2% of feePaid  (200 bps)
```

**Example:**

- Trade fee: 10 USDC (10,000,000 micro-USDC)
- L1 gets: 3 USDC (3,000,000)
- L2 gets: 0.3 USDC (300,000)
- L3 gets: 0.2 USDC (200,000)
- Total commissions: 3.5 USDC (35%)

#### 2. KOL_DIRECT50

For influencers who want all commission to go to them.

**Total:** 50% of feePaid (exceeds standard 35% for KOLs)

```
L1 (Direct referrer):    50% of feePaid  (5000 bps)
L2:                       0% of feePaid  (0 bps)
L3:                       0% of feePaid  (0 bps)
```

**Example:**

- Trade fee: 10 USDC
- L1 gets: 5 USDC
- L2 gets: 0 USDC
- L3 gets: 0 USDC
- Total commissions: 5 USDC (50%)

#### 3. KOL_CUSTOM

Custom commission rates (must total ≤ 35% or special approval).

```
L1: customL1Bps (or default 3000)
L2: customL2Bps (or default 300)
L3: customL3Bps (or default 200)
```

**Validation:** `customL1Bps + customL2Bps + customL3Bps ≤ 3500` (35%)

**Example (L1=20%, L2=10%, L3=5%):**

- Trade fee: 10 USDC
- L1 gets: 2 USDC (2000 bps)
- L2 gets: 1 USDC (1000 bps)
- L3 gets: 0.5 USDC (500 bps)
- Total commissions: 3.5 USDC (35%)

#### 4. WAIVED

No fees charged, no commissions paid.

```
L1: 0%
L2: 0%
L3: 0%
```

### Commission Calculation

For a trader with `feePaid`, the system:

1. **Traverses referral chain** (up to 3 levels)
2. **For each level found:**
   - Gets the **ancestor at that level**
   - Resolves their **commission rule**
   - Calculates their **commission amount**
   - Creates **CommissionLedger** entry
   - Increments their **claimableUSDC**
3. **If chain is shorter than 3 levels:**
   - Stops at the top
   - Remaining commission pool stays in treasury

### Example: 3-Level Chain

```
Alice (L3) ← Bob (L2) ← Charlie (L1) ← David (trader)
```

David makes a trade with 10 USDC fee:

| Person  | Level | Rule    | Calculation        | Amount |
| ------- | ----- | ------- | ------------------ | ------ |
| Charlie | L1    | DEFAULT | 10 × 30% = 3.00    | 3.00   |
| Bob     | L2    | DEFAULT | 10 × 3% = 0.30     | 0.30   |
| Alice   | L3    | DEFAULT | 10 × 2% = 0.20     | 0.20   |
| David   | -     | -       | Cashback: 10 × 10% | 1.00   |
| -       | -     | -       | Treasury: 10 × 55% | 5.50   |

**Total:** 10.00 USDC ✓

---

## Fee Distribution Flow

### High-Level Process

```
1. Trade Event Received (Webhook)
   ↓
2. Validate & Create Trade Record
   ↓
3. Check Idempotency (externalId)
   ↓
4. Create FeeBundle Record
   ↓
5. Calculate Fee Distribution
   - Treasury: 55%
   - Cashback: 10%
   - Commissions: 35%
   ↓
6. Traverse Referral Chain (up to 3 levels)
   ↓
7. For Each Level:
   - Get ancestor user
   - Resolve commission rule
   - Calculate commission amount
   - Create CommissionLedger entry
   - Update beneficiary.claimableUSDC
   ↓
8. Create CashbackLedger Entry
   ↓
9. Update trader.claimableUSDC (cashback)
   ↓
10. Commit Transaction
```

### Detailed Example

**Scenario:**

- Trader: David (`clxxx111`)
- Direct referrer (L1): Charlie (`clyyy222`) - DEFAULT rule
- L2 referrer: Bob (`clzzz333`) - DEFAULT rule
- L3 referrer: Alice (`claaa444`) - DEFAULT rule
- Trade fee: 5 USDC (5,000,000 micro-USDC)

**Step-by-Step:**

1. **Create Trade**

   ```sql
   INSERT INTO Trade (id, userId, feePaid, ...)
   VALUES ('trade123', 'clxxx111', '5000000', ...)
   ```

2. **Create FeeBundle**

   ```sql
   INSERT INTO FeeBundle (tradeId, feePaid, treasuryAmt, cashbackAmt, commissionsAmt)
   VALUES ('trade123', '5000000', '2750000', '500000', '1750000')
   -- 55% treasury = 2,750,000
   -- 10% cashback = 500,000
   -- 35% commissions = 1,750,000
   ```

3. **Distribute Commissions**

   **L1 - Charlie (DEFAULT: 30%)**

   ```sql
   INSERT INTO CommissionLedger (beneficiaryId, sourceUserId, level, amount)
   VALUES ('clyyy222', 'clxxx111', 'L1', '1500000')  -- 5 * 30% = 1.5 USDC

   UPDATE User SET claimableUSDC = claimableUSDC + 1500000
   WHERE id = 'clyyy222'
   ```

   **L2 - Bob (DEFAULT: 3%)**

   ```sql
   INSERT INTO CommissionLedger (beneficiaryId, sourceUserId, level, amount)
   VALUES ('clzzz333', 'clxxx111', 'L2', '150000')  -- 5 * 3% = 0.15 USDC

   UPDATE User SET claimableUSDC = claimableUSDC + 150000
   WHERE id = 'clzzz333'
   ```

   **L3 - Alice (DEFAULT: 2%)**

   ```sql
   INSERT INTO CommissionLedger (beneficiaryId, sourceUserId, level, amount)
   VALUES ('claaa444', 'clxxx111', 'L3', '100000')  -- 5 * 2% = 0.1 USDC

   UPDATE User SET claimableUSDC = claimableUSDC + 100000
   WHERE id = 'claaa444'
   ```

4. **Distribute Cashback**

   ```sql
   INSERT INTO CashbackLedger (userId, amount)
   VALUES ('clxxx111', '500000')  -- 5 * 10% = 0.5 USDC

   UPDATE User SET claimableUSDC = claimableUSDC + 500000
   WHERE id = 'clxxx111'
   ```

**Result:**

- Alice: +0.1 USDC claimable
- Bob: +0.15 USDC claimable
- Charlie: +1.5 USDC claimable
- David: +0.5 USDC claimable (cashback)
- Treasury: +2.75 USDC

**Total: 5.00 USDC** ✓

---

## USDC Amount Handling

### Overview

USDC is a stablecoin with **6 decimal places**. The backend stores all amounts as **micro-USDC** (integer strings) to avoid floating-point precision issues.

### Conversion

```
1 USDC = 1,000,000 micro-USDC
```

### Backend Storage

All monetary fields are stored as:

- **Type:** `Decimal(78, 0)` in PostgreSQL
- **Format:** String in API responses (e.g., `"1000000"`)
- **Precision:** Integer (no decimals)

### Frontend Conversion

#### Micro-USDC → Display USDC

```typescript
function microUsdcToUsdc(microUsdc: string): number {
  return Number(microUsdc) / 1_000_000;
}

// Examples
microUsdcToUsdc('1000000'); // 1.0
microUsdcToUsdc('12340000'); // 12.34
microUsdcToUsdc('500'); // 0.0005
microUsdcToUsdc('0'); // 0
```

#### Display USDC → Micro-USDC

```typescript
function usdcToMicroUsdc(usdc: number): string {
  return Math.floor(usdc * 1_000_000).toString();
}

// Examples
usdcToMicroUsdc(1); // "1000000"
usdcToMicroUsdc(10.5); // "10500000"
usdcToMicroUsdc(0.0005); // "500"
usdcToMicroUsdc(12.345678); // "12345678"
```

### Display Formatting

```typescript
function formatUsdc(microUsdc: string): string {
  const usdc = microUsdcToUsdc(microUsdc);
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  }).format(usdc);
}

// Examples
formatUsdc('1000000'); // "$1.00"
formatUsdc('12340000'); // "$12.34"
formatUsdc('500'); // "$0.0005"
formatUsdc('12345678'); // "$12.345678"
```

### Form Input Handling

```typescript
// When user enters amount in a form
function handleAmountInput(displayValue: string): string {
  // Parse user input (e.g., "10.50")
  const usdc = parseFloat(displayValue);

  // Validate
  if (isNaN(usdc) || usdc <= 0) {
    throw new Error('Invalid amount');
  }

  // Convert to micro-USDC for API
  return usdcToMicroUsdc(usdc);
}

// Example usage
const userInput = '10.50'; // User typed "10.50"
const apiAmount = handleAmountInput(userInput); // "10500000"

// Send to API
await claimEarnings({ amount: apiAmount });
```

### Complete Helper Module

```typescript
// src/utils/usdc.ts

export const MICRO_USDC_DECIMALS = 6;
export const MICRO_USDC_MULTIPLIER = 1_000_000;

/**
 * Convert micro-USDC to USDC
 */
export function microUsdcToUsdc(microUsdc: string | number): number {
  return Number(microUsdc) / MICRO_USDC_MULTIPLIER;
}

/**
 * Convert USDC to micro-USDC
 */
export function usdcToMicroUsdc(usdc: number): string {
  return Math.floor(usdc * MICRO_USDC_MULTIPLIER).toString();
}

/**
 * Format micro-USDC as currency string
 */
export function formatUsdc(
  microUsdc: string | number,
  options?: Intl.NumberFormatOptions,
): string {
  const usdc = microUsdcToUsdc(microUsdc);
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
    ...options,
  }).format(usdc);
}

/**
 * Format micro-USDC as plain number string
 */
export function formatUsdcPlain(microUsdc: string | number): string {
  const usdc = microUsdcToUsdc(microUsdc);
  return usdc.toFixed(6).replace(/\.?0+$/, '');
}

/**
 * Parse user input to micro-USDC
 */
export function parseUsdcInput(input: string): string {
  const cleaned = input.replace(/[^0-9.]/g, '');
  const usdc = parseFloat(cleaned);

  if (isNaN(usdc) || usdc < 0) {
    throw new Error('Invalid USDC amount');
  }

  return usdcToMicroUsdc(usdc);
}

/**
 * Validate micro-USDC amount
 */
export function isValidMicroUsdc(value: string): boolean {
  return /^\d+$/.test(value) && BigInt(value) >= 0n;
}
```

### Usage Examples

```typescript
// Display earnings
const earnings = await getEarnings();
console.log(formatUsdc(earnings.summary.claimable));  // "$12.34"

// Claim form
const [claimAmount, setClaimAmount] = useState('');

function handleSubmit(e: FormEvent) {
  e.preventDefault();
  const microUsdc = parseUsdcInput(claimAmount);
  await claimEarnings({ amount: microUsdc });
}

// Display in table
<td>{formatUsdc(referee.amount)}</td>
```

---

## Error Response Format

All API errors follow NestJS standard format.

### Standard Error Structure

```typescript
interface ApiError {
  statusCode: number;
  message: string | string[];
  error: string;
}
```

### HTTP Status Codes

| Code | Name                  | When Used                         |
| ---- | --------------------- | --------------------------------- |
| 400  | Bad Request           | Validation errors, business logic |
| 401  | Unauthorized          | Missing/invalid auth              |
| 404  | Not Found             | Resource doesn't exist            |
| 409  | Conflict              | Duplicate resource (e.g., email)  |
| 429  | Too Many Requests     | Rate limit exceeded               |
| 500  | Internal Server Error | Unexpected server error           |

### Error Examples

#### 400 - Validation Error (Multiple Messages)

```json
{
  "statusCode": 400,
  "message": ["email must be an email", "referralCode must be a string"],
  "error": "Bad Request"
}
```

#### 400 - Business Logic Error (Single Message)

```json
{
  "statusCode": 400,
  "message": "Insufficient claimable balance. Available: 500000, Requested: 1000000",
  "error": "Bad Request"
}
```

#### 401 - Unauthorized

```json
{
  "statusCode": 401,
  "message": "Invalid API key",
  "error": "Unauthorized"
}
```

```json
{
  "statusCode": 401,
  "message": "Missing or invalid authorization header",
  "error": "Unauthorized"
}
```

#### 404 - Not Found

```json
{
  "statusCode": 404,
  "message": "User not found",
  "error": "Not Found"
}
```

```json
{
  "statusCode": 404,
  "message": "Invalid referral code",
  "error": "Not Found"
}
```

#### 409 - Conflict

```json
{
  "statusCode": 409,
  "message": "Email already registered",
  "error": "Conflict"
}
```

#### 429 - Rate Limit

```json
{
  "statusCode": 429,
  "message": "ThrottlerException: Too Many Requests"
}
```

### Frontend Error Handling

```typescript
// src/lib/api-client.ts

async function handleApiError(response: Response): Promise<never> {
  const error: ApiError = await response.json();

  // Format message
  const message = Array.isArray(error.message)
    ? error.message.join(', ')
    : error.message;

  // Create typed error
  throw new ApiError(message, error.statusCode, error.error);
}

class ApiError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public error: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  isValidationError(): boolean {
    return this.statusCode === 400;
  }

  isUnauthorized(): boolean {
    return this.statusCode === 401;
  }

  isNotFound(): boolean {
    return this.statusCode === 404;
  }

  isConflict(): boolean {
    return this.statusCode === 409;
  }

  isRateLimited(): boolean {
    return this.statusCode === 429;
  }
}
```

---

## TypeScript Types for Frontend

Complete type definitions matching backend DTOs.

```typescript
// src/types/api.types.ts

// ============ ENUMS ============

export enum Network {
  ARBITRUM = 'ARBITRUM',
  SOLANA = 'SOLANA',
}

export enum Token {
  USDC = 'USDC',
}

export enum CommissionLevel {
  L1 = 'L1',
  L2 = 'L2',
  L3 = 'L3',
}

export enum ClaimStatus {
  PENDING = 'PENDING',
  SETTLED = 'SETTLED',
}

export enum CommissionRuleType {
  DEFAULT = 'DEFAULT',
  KOL_DIRECT50 = 'KOL_DIRECT50',
  KOL_CUSTOM = 'KOL_CUSTOM',
  WAIVED = 'WAIVED',
}

// ============ REQUEST DTOs ============

export interface RegisterRequest {
  email: string;
  password: string;
  referralCode?: string;
}

export interface ClaimRequest {
  amount: string; // Micro-USDC integer string
}

export interface NetworkQueryParams {
  depth?: number; // 1-3, default 3
  cursor?: string; // ISO date string
  limit?: number; // 1-50, default 50
}

export interface EarningsQueryParams {
  from?: string; // ISO date string (YYYY-MM-DD)
  to?: string; // ISO date string (YYYY-MM-DD)
  level?: CommissionLevel;
}

export interface TradeWebhookRequest {
  tradeId: string;
  userId: string;
  volume: string;
  feePaid: string;
  token: Token;
  network: Network;
  occurredAt: string; // ISO date string
}

// ============ RESPONSE DTOs ============

export interface RegisterResponse {
  userId: string;
  password: string;
  referrer: {
    id: string;
    email: string;
  } | null;
}

export interface GenerateReferralResponse {
  referralCode: string;
  url: string;
}

export interface NetworkNode {
  userId: string;
  level: number;
  email: string;
  joinedAt: string; // ISO date string
}

export interface NetworkResponse {
  nodes: NetworkNode[];
  page: {
    cursor: string | null;
    next: boolean;
  };
}

export interface EarningsSummary {
  claimable: string; // Micro-USDC
  claimed: string; // Micro-USDC
}

export interface EarningsByLevel {
  level: 'CASHBACK' | 'L1' | 'L2' | 'L3';
  count: number;
  amount: string; // Micro-USDC
}

export interface EarningsByReferee {
  userId: string;
  email: string;
  level: 'L1' | 'L2' | 'L3';
  amount: string; // Micro-USDC
  lastTradeAt: string | null; // ISO date string
}

export interface EarningsResponse {
  summary: EarningsSummary;
  byLevel: EarningsByLevel[];
  byReferee: EarningsByReferee[];
}

export interface ClaimResponse {
  ok: boolean;
  newClaimable: string; // Micro-USDC
  claimId: string;
}

export interface TradeWebhookResponse {
  processed: boolean;
  bundleId: string;
  trade?: {
    id: string;
    userId: string;
    network: string;
    token: string;
    volume: string;
    feePaid: string;
    occurredAt: string;
    externalId: string;
  };
  feeDistribution?: {
    treasury: string;
    cashback: string;
    commissions: string;
    beneficiaries?: Array<{
      userId: string;
      level: string;
      amount: string;
    }>;
  };
}

// ============ ERROR ============

export interface ApiError {
  statusCode: number;
  message: string | string[];
  error: string;
}

// ============ MODELS (for reference) ============

export interface User {
  id: string;
  email: string;
  password: string;
  referralCode: string;
  referrerId: string | null;
  feeTierBps: number;
  ruleType: CommissionRuleType;
  customL1Bps: number | null;
  customL2Bps: number | null;
  customL3Bps: number | null;
  feesWaived: boolean;
  claimableUSDC: string;
  claimedUSDC: string;
  createdAt: string;
  updatedAt: string;
}

export interface Trade {
  id: string;
  userId: string;
  network: Network;
  token: Token;
  volume: string;
  feePaid: string;
  occurredAt: string;
  externalId: string | null;
  processed: boolean;
  createdAt: string;
}

export interface Claim {
  id: string;
  userId: string;
  amount: string;
  status: ClaimStatus;
  createdAt: string;
  settledAt: string | null;
}
```

---

## Example API Client Implementation

Production-ready API client with error handling, auth, and type safety.

```typescript
// src/lib/api-client.ts

import {
  RegisterRequest,
  RegisterResponse,
  GenerateReferralResponse,
  NetworkQueryParams,
  NetworkResponse,
  EarningsQueryParams,
  EarningsResponse,
  ClaimRequest,
  ClaimResponse,
  ApiError as ApiErrorResponse,
} from '@/types/api.types';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';

// Custom error class
export class ApiError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public error: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  isValidationError(): boolean {
    return this.statusCode === 400;
  }

  isUnauthorized(): boolean {
    return this.statusCode === 401;
  }

  isNotFound(): boolean {
    return this.statusCode === 404;
  }

  isConflict(): boolean {
    return this.statusCode === 409;
  }

  isRateLimited(): boolean {
    return this.statusCode === 429;
  }
}

class ApiClient {
  private password: string | null = null;

  /**
   * Set API key (called after registration/login)
   */
  setPassword(key: string): void {
    this.password = key;
    // Store in localStorage (or use httpOnly cookies for better security)
    if (typeof window !== 'undefined') {
      localStorage.setItem('password', key);
    }
  }

  /**
   * Get stored API key
   */
  getPassword(): string | null {
    if (!this.password && typeof window !== 'undefined') {
      this.password = localStorage.getItem('password');
    }
    return this.password;
  }

  /**
   * Clear API key (logout)
   */
  clearPassword(): void {
    this.password = null;
    if (typeof window !== 'undefined') {
      localStorage.removeItem('password');
    }
  }

  /**
   * Check if user is authenticated
   */
  isAuthenticated(): boolean {
    return !!this.getPassword();
  }

  /**
   * Internal request method
   */
  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
  ): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...((options.headers as Record<string, string>) || {}),
    };

    // Add auth header if password exists (except for register endpoint)
    const password = this.getPassword();
    if (password && !endpoint.includes('/register')) {
      headers['Authorization'] = `Bearer ${password}`;
    }

    const url = `${API_BASE_URL}${endpoint}`;

    try {
      const response = await fetch(url, {
        ...options,
        headers,
      });

      if (!response.ok) {
        const error: ApiErrorResponse = await response.json();
        const message = Array.isArray(error.message)
          ? error.message.join(', ')
          : error.message;
        throw new ApiError(message, error.statusCode, error.error);
      }

      return await response.json();
    } catch (err) {
      if (err instanceof ApiError) {
        throw err;
      }
      // Network error or other issue
      throw new ApiError(
        'Network error. Please check your connection.',
        0,
        'NetworkError',
      );
    }
  }

  // ============ AUTHENTICATION ============

  /**
   * Register a new user
   */
  async register(data: RegisterRequest): Promise<RegisterResponse> {
    const response = await this.request<RegisterResponse>(
      '/api/referral/register',
      {
        method: 'POST',
        body: JSON.stringify(data),
      },
    );

    // Store password
    this.setPassword(response.password);

    return response;
  }

  // ============ REFERRAL ENDPOINTS ============

  /**
   * Generate or get referral code
   */
  async generateReferral(): Promise<GenerateReferralResponse> {
    return this.request<GenerateReferralResponse>('/api/referral/generate', {
      method: 'POST',
    });
  }

  /**
   * Get referral network
   */
  async getNetwork(params: NetworkQueryParams = {}): Promise<NetworkResponse> {
    const query = new URLSearchParams();

    if (params.depth !== undefined) {
      query.append('depth', params.depth.toString());
    }
    if (params.cursor) {
      query.append('cursor', params.cursor);
    }
    if (params.limit !== undefined) {
      query.append('limit', params.limit.toString());
    }

    const queryString = query.toString();
    const endpoint = `/api/referral/network${queryString ? `?${queryString}` : ''}`;

    return this.request<NetworkResponse>(endpoint);
  }

  /**
   * Get earnings with optional filters
   */
  async getEarnings(
    params: EarningsQueryParams = {},
  ): Promise<EarningsResponse> {
    const query = new URLSearchParams();

    if (params.from) {
      query.append('from', params.from);
    }
    if (params.to) {
      query.append('to', params.to);
    }
    if (params.level) {
      query.append('level', params.level);
    }

    const queryString = query.toString();
    const endpoint = `/api/referral/earnings${queryString ? `?${queryString}` : ''}`;

    return this.request<EarningsResponse>(endpoint);
  }

  /**
   * Claim earnings
   */
  async claimEarnings(data: ClaimRequest): Promise<ClaimResponse> {
    return this.request<ClaimResponse>('/api/referral/claim', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }
}

// Export singleton instance
export const apiClient = new ApiClient();
```

### Usage in React Components

```typescript
// pages/dashboard.tsx
import { apiClient } from '@/lib/api-client';
import { useQuery, useMutation } from '@tanstack/react-query';
import { formatUsdc } from '@/utils/usdc';

export default function Dashboard() {
  // Fetch earnings
  const { data: earnings, isLoading } = useQuery({
    queryKey: ['earnings'],
    queryFn: () => apiClient.getEarnings(),
  });

  // Claim mutation
  const claimMutation = useMutation({
    mutationFn: (amount: string) => apiClient.claimEarnings({ amount }),
    onSuccess: (data) => {
      toast.success(`Claimed successfully! New balance: ${formatUsdc(data.newClaimable)}`);
    },
    onError: (error: ApiError) => {
      toast.error(error.message);
    },
  });

  if (isLoading) return <div>Loading...</div>;

  return (
    <div>
      <h1>Earnings</h1>
      <p>Claimable: {formatUsdc(earnings?.summary.claimable || '0')}</p>
      <p>Claimed: {formatUsdc(earnings?.summary.claimed || '0')}</p>

      <button onClick={() => claimMutation.mutate('1000000')}>
        Claim 1 USDC
      </button>
    </div>
  );
}
```

---

## Key Business Rules

### 1. Referral Chain

- **Maximum commission depth:** 3 levels (L1, L2, L3)
- **Registration depth:** Unlimited (can register beyond 3 levels)
- **Commission traversal:** Only top 3 ancestors receive commissions
- **Circular prevention:** Enforced by unique email constraint
- **Self-referral:** Impossible (email must be unique)

### 2. Commission Distribution

- **Total commission pool:** 35% of `feePaid` (configurable per user)
- **Default split:**
  - L1: 30% of feePaid
  - L2: 3% of feePaid
  - L3: 2% of feePaid
- **Custom rules:** Must not exceed 35% total (or special approval)
- **Missing levels:** If chain is shorter, remaining goes to treasury
- **Example:** If only L1 exists, L2 and L3 portions stay in treasury

### 3. Fee Distribution

Fixed percentages for each trade:

- **Treasury:** 55%
- **Cashback:** 10% (to trader)
- **Commissions:** 35% (split among referrers)

### 4. Claim Validation

- **Amount format:** Must be positive integer string (e.g., `"1000000"`)
- **Amount range:** Must be > 0 and ≤ `claimableUSDC`
- **Balance update:** Atomic (decrements claimable, increments claimed)
- **Concurrency:** Safe for multiple simultaneous claims
- **Transaction:** Serializable isolation level

### 5. Idempotency

- **Trade processing:** Via `tradeId` (stored as `externalId`)
- **Duplicate trades:** Silently ignored (no error)
- **Referral generation:** Returns existing code
- **Registration:** Email uniqueness enforced (409 error on duplicate)

### 6. Authentication

- **Password requirements:** 8-128 characters
- **Storage:** Database lookup (indexed for performance)
- **Lifetime:** No expiration by default
- **Security:** Should be stored securely (httpOnly cookies recommended)
- **Transmission:** Bearer token in Authorization header

### 7. Rate Limiting

- **General endpoints:** 60 requests per minute per user
- **Webhook endpoint:** 30 requests per second per IP
- **Enforcement:** Automatic throttling with 429 response
- **Reset:** Time-based window (rolling or fixed)

### 8. Data Consistency

- **Transactions:** All fee distributions use serializable isolation
- **Atomicity:** All or nothing (rollback on error)
- **Concurrent trades:** Safe processing with database locks
- **Balance accuracy:** Always consistent (no race conditions)

### 9. Validation Rules

- **Email:** Must be valid format and unique
- **Referral code:** 8 alphanumeric characters, unique
- **USDC amounts:** Positive integer strings matching `/^\d+$/`
- **Dates:** ISO 8601 format (e.g., `2025-10-09T12:00:00.000Z`)
- **Enums:** Must match predefined values exactly

### 10. Error Handling

- **Validation errors:** 400 with detailed messages
- **Auth errors:** 401 with clear message
- **Not found:** 404 for missing resources
- **Conflicts:** 409 for duplicate resources
- **Rate limits:** 429 with throttle message
- **Server errors:** 500 (rare, logged for debugging)

---

## Rate Limiting

### Configuration

| Endpoint Type | Limit       | Window | Tracked By |
| ------------- | ----------- | ------ | ---------- |
| General API   | 60 requests | 1 min  | API Key    |
| Webhook       | 30 requests | 1 sec  | IP Address |

### Implementation

Built-in NestJS throttler with in-memory storage (can be configured for Redis).

### Rate Limit Response

```json
{
  "statusCode": 429,
  "message": "ThrottlerException: Too Many Requests"
}
```

### Headers (Optional)

Some throttlers include headers:

```http
X-RateLimit-Limit: 60
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1696851600
```

### Frontend Handling

```typescript
async function handleRateLimit(error: ApiError) {
  if (error.isRateLimited()) {
    // Wait and retry
    await new Promise((resolve) => setTimeout(resolve, 60000));
    return retry();
  }
  throw error;
}
```

---

## Testing Examples

### cURL Examples

#### Register User

```bash
curl -X POST http://localhost:3000/api/referral/register \
  -H "Content-Type: application/json" \
  -d '{
    "email": "alice@example.com",
    "referralCode": "ABC12345"
  }'
```

#### Generate Referral

```bash
curl -X POST http://localhost:3000/api/referral/generate \
  -H "Authorization: Bearer clxxx1234567890" \
  -H "Content-Type: application/json"
```

#### Get Network

```bash
curl -X GET "http://localhost:3000/api/referral/network?depth=3&limit=50" \
  -H "Authorization: Bearer clxxx1234567890"
```

#### Get Earnings

```bash
curl -X GET "http://localhost:3000/api/referral/earnings?from=2025-01-01&to=2025-12-31" \
  -H "Authorization: Bearer clxxx1234567890"
```

#### Claim Earnings

```bash
curl -X POST http://localhost:3000/api/referral/claim \
  -H "Authorization: Bearer clxxx1234567890" \
  -H "Content-Type: application/json" \
  -d '{ "amount": "1000000" }'
```

#### Webhook (Trade)

```bash
curl -X POST http://localhost:3000/api/webhook/trade \
  -H "x-signature: your-webhook-secret" \
  -H "Content-Type: application/json" \
  -d '{
    "tradeId": "ext-123",
    "userId": "clxxx1234567890",
    "volume": "100000000",
    "feePaid": "500000",
    "token": "USDC",
    "network": "ARBITRUM",
    "occurredAt": "2025-10-09T12:00:00.000Z"
  }'
```

### JavaScript/TypeScript Examples

```typescript
// Register
const response = await fetch('http://localhost:3000/api/referral/register', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    email: 'alice@example.com',
    referralCode: 'ABC12345',
  }),
});

const data = await response.json();
console.log('Password:', data.password);

// Get Earnings
const earnings = await fetch('http://localhost:3000/api/referral/earnings', {
  headers: {
    Authorization: `Bearer ${password}`,
  },
});

const earningsData = await earnings.json();
console.log('Claimable:', earningsData.summary.claimable);
```

---

## Additional Notes

### Environment Variables

Required environment variables:

```env
DATABASE_URL="postgresql://user:password@localhost:5432/referral_db"
WEBHOOK_SHARED_SECRET="your-secure-secret-here"
PORT=3000
```

### Database Indexes

Optimized for performance:

```sql
-- User lookups
CREATE INDEX ON "User" ("password");
CREATE INDEX ON "User" ("referralCode");
CREATE INDEX ON "User" ("referrerId");

-- Earnings queries
CREATE INDEX ON "CommissionLedger" ("beneficiaryId", "createdAt");
CREATE INDEX ON "CommissionLedger" ("sourceUserId", "createdAt");

-- Trade lookups
CREATE INDEX ON "Trade" ("userId");
CREATE INDEX ON "Trade" ("externalId");

-- Fee bundle queries
CREATE INDEX ON "FeeBundle" ("network", "token");
```

### Performance Considerations

- **Recursive CTEs** for efficient network queries (single query vs N queries)
- **Cursor pagination** for large datasets (more efficient than offset)
- **Database indexes** on all frequently queried fields
- **Serializable transactions** for consistency (may impact concurrency)
- **Decimal storage** as integers to avoid floating-point errors

### Security Best Practices

1. **API Key Storage:**
   - Frontend: Use httpOnly cookies (best) or secure localStorage
   - Never expose in URLs or logs
   - Implement rotation mechanism

2. **Webhook Security:**
   - Validate `x-signature` header
   - Consider adding timestamp validation (prevent replay)
   - Use HTTPS in production

3. **Rate Limiting:**
   - Protects against abuse and DoS
   - Consider implementing per-user limits
   - Use Redis for distributed rate limiting

4. **Input Validation:**
   - All inputs validated via class-validator
   - SQL injection prevented by Prisma
   - XSS prevention handled by frontend framework

### Monitoring & Observability

Recommended logging:

- **API requests:** Endpoint, method, status, duration
- **Authentication failures:** Track suspicious activity
- **Rate limit hits:** Monitor for abuse
- **Webhook failures:** Alert on processing errors
- **Transaction rollbacks:** Investigate consistency issues

---

## Changelog

### Version 1.0 (October 10, 2025)

- Initial API specification
- All endpoints documented
- Complete TypeScript types
- Example API client
- USDC conversion utilities
- Commission rules explained
- Fee distribution flow documented

---

## Support

For questions or issues:

1. Check this specification document
2. Review the `IMPLEMENTATION_SUMMARY.md` file
3. Check the `API_SETUP.md` for setup instructions
4. Contact backend team

---

**End of Backend API Specification**
