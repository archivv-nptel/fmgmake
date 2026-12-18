#!/usr/bin/env bash
set -euo pipefail

REPO="${1:-archivv-nptel/fmgmake}"
RULES_FILE="${2:-ci/main-rules.json}"

if ! command -v gh >/dev/null 2>&1; then
  echo "ERROR: GitHub CLI (gh) is required with repository admin permission." >&2
  exit 1
fi

if [[ ! -f "$RULES_FILE" ]]; then
  echo "ERROR: Ruleset file not found: $RULES_FILE" >&2
  exit 1
fi

RULESET_NAME="$(node -e "console.log(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).name)" "$RULES_FILE")"
EXISTING_ID="$(gh api "repos/${REPO}/rulesets" --jq ".[] | select(.name == \"${RULESET_NAME}\") | .id" | head -n 1 || true)"

if [[ -n "$EXISTING_ID" ]]; then
  echo "Updating existing ruleset #${EXISTING_ID} on ${REPO}..."
  gh api --method PUT "repos/${REPO}/rulesets/${EXISTING_ID}" --input "$RULES_FILE" >/dev/null
else
  echo "Creating new ruleset '${RULESET_NAME}' on ${REPO}..."
  gh api --method POST "repos/${REPO}/rulesets" --input "$RULES_FILE" >/dev/null
fi

echo "Verifying active ruleset on ${REPO}..."
gh api "repos/${REPO}/rulesets" --jq ".[] | select(.name == \"${RULESET_NAME}\") | {id, name, enforcement, target}"
