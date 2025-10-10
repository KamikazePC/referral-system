# API Setup Instructions

## Prerequisites

- Node.js (v18+)
- PostgreSQL database
- npm or yarn

## Installation Steps

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment Variables

Create a `.env` file in the root directory:

```env
DATABASE_URL="postgresql://user:password@localhost:5432/referral_db"
WEBHOOK_SHARED_SECRET="your-webhook-secret-here"
PORT=3000
```

### 3. Run Database Migration

The schema now includes the `password` field for authentication. Run the migration:

```bash
npx prisma migrate dev --name replace-apikey-with-password
```

Or if you want to push directly without creating a migration:

```bash
npx prisma db push
```

### 4. Generate Prisma Client

```bash
npm run prisma:generate
```

### 5. Start the Application

Development mode:

```bash
npm run start:dev
```

Production mode:

```bash
npm run build
npm run start:prod
```

## API Endpoints

### Authentication

All endpoints (except `/api/referral/register` and `/api/webhook/trade`) require a Bearer token:

```
Authorization: Bearer <password>
```

The password is provided by the client during registration and is returned in the response.

### Referral Endpoints

#### 1. Generate Referral Code

```
POST /api/referral/generate
Headers: Authorization: Bearer <password>
Response: { "referralCode": "ABC12345", "url": "https://app.example.com/signup?ref=ABC12345" }
```

#### 2. Register User

```
POST /api/referral/register
Headers: Authorization: Bearer <password> (optional)
Body: { "email": "user@example.com", "password": "strong-password", "referralCode": "ABC12345" }
Response: {
  "userId": "cuid...",
  "password": "strong-password",
  "referrer": { "id": "...", "email": "..." } | null
}
```

#### 3. Get Referral Network

```
GET /api/referral/network?depth=3&cursor=2025-01-01T00:00:00Z&limit=50
Headers: Authorization: Bearer <password>
Response: {
  "nodes": [{ "userId": "...", "level": 1, "email": "...", "joinedAt": "..." }],
  "page": { "cursor": "...", "next": true }
}
```

#### 4. Get Earnings

```
GET /api/referral/earnings?from=2025-01-01&to=2025-12-31&level=L1
Headers: Authorization: Bearer <password>
Response: {
  "summary": { "claimable": "12340000", "claimed": "5670000" },
  "byLevel": [{ "level": "L1", "count": 120, "amount": "..." }],
  "byReferee": [{ "userId": "...", "email": "...", "level": "L2", "amount": "...", "lastTradeAt": "..." }]
}
```

#### 5. Claim Earnings

```
POST /api/referral/claim
Headers: Authorization: Bearer <password>
Body: { "amount": "1000000" }
Response: { "ok": true, "newClaimable": "11340000", "claimId": "..." }
```

### Webhook Endpoint

#### Process Trade

```
POST /api/webhook/trade
Headers: x-signature: <shared-secret>
Body: {
  "tradeId": "ext-123",
  "userId": "...",
  "volume": "100000000",
  "feePaid": "500000",
  "token": "USDC",
  "network": "ARBITRUM",
  "occurredAt": "2025-10-07T12:00:00Z"
}
Response: { "processed": true, "bundleId": "..." }
```

## Rate Limiting

- **Public endpoints**: 60 requests per minute per user
- **Webhook**: 30 requests per second per IP

## Architecture

### Services

- **ReferralService**: Handles referral code generation, user registration, network queries, and earnings aggregation
- **ClaimsService**: Processes claim requests with transactional integrity
- **TradeService**: Processes trades with idempotency
- **FeeBundlingService**: Distributes fees to treasury, cashback, and commissions
- **ProfileService**: Manages user profiles and commission rules

### Authentication

API key-based authentication:

- Each user has a unique `password` stored in the database
- Guards validate the Bearer token against the database
- `AuthGuard`: Requires valid authentication
- `OptionalAuthGuard`: Allows requests without authentication (for registration)

### Database

PostgreSQL with Prisma ORM. Key features:

- Recursive CTEs for efficient network queries
- Serializable transactions for fee distribution
- Idempotency keys for webhook replay protection
- Comprehensive indexes for performance

## Testing

To test the API, you can use curl, Postman, or any HTTP client:

```bash
# Register a user
curl -X POST http://localhost:3000/api/referral/register \
  -H "Content-Type: application/json" \
  -d '{"email":"user@example.com"}'

# Use the returned password for subsequent requests
curl -X POST http://localhost:3000/api/referral/generate \
  -H "Authorization: Bearer <password>"
```

## Troubleshooting

### Error: "Cannot find module 'class-validator'"

Run `npm install` to install all dependencies.

### Error: "password does not exist in type UserWhereUniqueInput"

Run the database migration: `npx prisma migrate dev` or `npx prisma db push`

### Webhook authentication fails

Ensure the `WEBHOOK_SHARED_SECRET` environment variable matches the `x-signature` header value.
