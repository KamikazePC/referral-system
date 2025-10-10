#!/bin/bash

# Test trades endpoint
# Usage: ./test-trades-endpoint.sh [password]

PASSWORD=${1:-"replace-with-user-password"}

echo "======================================"
echo "Testing Trades Endpoint"
echo "======================================"
echo "Password: $PASSWORD"
echo ""

RESPONSE=$(curl -s -X GET "http://localhost:3000/api/referral/trades?limit=10" \
  -H "Authorization: Bearer $PASSWORD" \
  -H "Content-Type: application/json")

echo "Response:"
echo "======================================"
echo "$RESPONSE" | jq '.' 2>/dev/null || echo "$RESPONSE"
echo ""
echo "======================================"

# Show trades count
TRADES_COUNT=$(echo "$RESPONSE" | jq '.items | length' 2>/dev/null || echo "0")
echo "Found $TRADES_COUNT trades"
echo ""

