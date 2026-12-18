#!/usr/bin/env bash
set -euo pipefail
: "${ONLINE_UPGRADE_TEST_DATABASE_URL:?use an isolated PostgreSQL instance}"
: "${ONLINE_UPGRADE_TEST_REDIS_URL:?use a disposable Valkey database}"
: "${REDIS_URL:?use a dedicated disposable Valkey instance}"

run_live() {
  local workspace="$1"
  shift
  local report="$workspace/test-results/live.json"
  local files=()
  for file in "$@"; do files+=("$workspace/$file"); done
  pnpm --dir "$workspace" exec vitest run "$@" --allowOnly=false --maxWorkers=1 \
    --reporter=default --reporter=json --outputFile.json=test-results/live.json
  node scripts/quality/results.mjs live "$report" "${files[@]}"
}

run_live packages/database src/scripts/online-upgrade.integration.test.ts \
  src/scripts/migration-runner.integration.test.ts src/scripts/online-indexes.integration.test.ts \
  migration/20261104140000_backfill_matrix_condition_ids/migration.integration.test.ts
run_live packages/jobs src/upgrade.integration.test.ts src/jobs-integration.test.ts
run_live packages/cache src/cache-integration.test.ts
run_live apps/web modules/core/rate-limit/rate-limit-load.test.ts
