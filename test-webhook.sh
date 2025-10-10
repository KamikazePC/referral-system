#!/bin/bash

# Test webhook endpoint with proper payload
# Usage: ./test-webhook.sh [userId]

USER_ID=${1:-"replace-with-actual-user-id"}

echo "======================================"
echo "Testing Webhook Endpoint"
echo "======================================"
echo "User ID: $USER_ID"
echo "Trade Volume: 100 USDC"
echo "Fee Paid: 1 USDC"
echo ""

RESPONSE=$(curl -s -X POST http://localhost:3000/api/webhook/trade \
  -H "Content-Type: application/json" \
  -H "x-signature: mock-signature" \
  -d "{
    \"tradeId\": \"test-trade-$(date +%s)\",
    \"userId\": \"$USER_ID\",
    \"volume\": \"100000000\",
    \"feePaid\": \"1000000\",
    \"token\": \"USDC\",
    \"network\": \"ARBITRUM\",
    \"occurredAt\": \"$(date -u +%Y-%m-%dT%H:%M:%S.000Z)\"
  }")

echo "Response:"
echo "======================================"
echo "$RESPONSE" | jq '.' 2>/dev/null || echo "$RESPONSE"
echo ""
echo "======================================"
echo "Done!"
echo ""
echo "Check the backend logs for detailed processing information."

