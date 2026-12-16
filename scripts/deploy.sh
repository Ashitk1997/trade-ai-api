#!/usr/bin/env bash
# Run on the server inside release-api/: bash deploy.sh
# Installs dependencies and (re)starts the API and the India worker with PM2.
set -euo pipefail
cd "$(dirname "$0")"

if pm2 describe trade-ai-workers >/dev/null 2>&1; then
  echo "This server runs the split layout (trade-ai-workers). Use ecosystem.split.example.cjs, see docs/deployment.md."
  exit 1
fi

env_files=()
for file in .env .env.local ../.env ../.env.local ../../.env ../../.env.local; do
  if [ -f "$file" ]; then env_files+=("$file"); fi
done
if [ ${#env_files[@]} -eq 0 ]; then
  echo "No .env found here or in the parent folder. Nothing was changed."
  exit 1
fi

echo "== Installing dependencies"
npm ci --omit=dev

echo "== Starting"
pm2 delete trade-ai-api >/dev/null 2>&1 || true
pm2 delete trade-ai-india-worker >/dev/null 2>&1 || true
india=no
if grep -qE '^INDIA_ENCRYPTION_KEY=[[:space:]]*"?[0-9a-fA-F]{64}"?[[:space:]]*$' "${env_files[@]}"; then
  india=yes
  pm2 start ecosystem.config.cjs
else
  pm2 start ecosystem.config.cjs --only trade-ai-api
fi
pm2 save

echo "== Checking"
api=no
for _ in $(seq 1 45); do
  if curl -fs -m 3 http://127.0.0.1:4000/health >/dev/null; then api=yes; break; fi
  sleep 2
done
if [ "$api" = no ]; then
  echo "FAILED: the API did not answer within 90 seconds. See: pm2 logs trade-ai-api"
  exit 1
fi
echo "OK: API is running."

if [ "$india" = no ]; then
  echo "India worker NOT started: INDIA_ENCRYPTION_KEY is missing in .env. Forex is not affected."
  echo "Create it once, add it to .env, keep it, then run this script again:"
  echo "  node -e \"console.log('INDIA_ENCRYPTION_KEY='+require('crypto').randomBytes(32).toString('hex'))\""
else
  # The same process must still be there after 10 seconds; a new one means it keeps crashing.
  before=$(pm2 pid trade-ai-india-worker | tr -dc '0-9')
  sleep 10
  after=$(pm2 pid trade-ai-india-worker | tr -dc '0-9')
  if [ "${before:-0}" -gt 0 ] && [ "$before" = "$after" ]; then
    echo "OK: India worker is running."
  else
    echo "FAILED: India worker is not running. The API is not affected. See: pm2 logs trade-ai-india-worker"
    exit 1
  fi
fi
