#!/usr/bin/env bash
set -euo pipefail

# One project per browser plus an isolated phase for the timing side-channel test.
run_journeys() {
  local phase="$1"
  shift
  local report="$PWD/test-results/community-$phase.json"
  PLAYWRIGHT_JSON_OUTPUT_FILE="$report" PLAYWRIGHT_HTML_OPEN=never PLAYWRIGHT_HTML_OUTPUT_DIR="playwright-report/$phase" \
    pnpm test:e2e --forbid-only --fail-on-flaky-tests --reporter=line,json,html,github "$@"
  jq -e '.stats | .expected > 0 and .skipped == 0 and .unexpected == 0 and .flaky == 0' "$report"
}
# Exercise changed journey specs in addition to the stable community matrix.
changed=()
if [[ -n "${BASE_SHA:-}" ]]; then
  git diff --name-only --diff-filter=ACMR -z "$BASE_SHA" HEAD -- 'apps/web/playwright/*.spec.ts' > "$RUNNER_TEMP/journeys"
  mapfile -d '' -t changed < "$RUNNER_TEMP/journeys"
fi
run_journeys browsers --project=chromium --project=firefox-csp \
  signup.spec.ts cross-tenant-contact-access.spec.ts cross-tenant-survey-access.spec.ts \
  survey-csp.spec.ts api/auth/security.spec.ts "${changed[@]}"
run_journeys timing --project=chromium-timing --no-deps api/auth/security.spec.ts
