#!/usr/bin/env bash
set -euo pipefail

REPO="${1:-archivv-nptel/fmgmake}"
GUIDE_FILE="${2:-ci/standing-guide-issue.md}"
TITLE="Mandatory Feature Implementation, Testing & Verification Guide"

if ! command -v gh >/dev/null 2>&1; then
  echo "ERROR: GitHub CLI (gh) is required with issues:write permission." >&2
  exit 1
fi

if [[ ! -f "$GUIDE_FILE" ]]; then
  echo "ERROR: Standing guide file not found: $GUIDE_FILE" >&2
  exit 1
fi

EXISTING_NUM="$(gh issue list --repo "$REPO" --state open --search "\"${TITLE}\" in:title" --json number,title --jq ".[] | select(.title == \"${TITLE}\") | .number" | head -n 1 || true)"

if [[ -n "$EXISTING_NUM" ]]; then
  echo "Updating existing standing guide issue #${EXISTING_NUM}..."
  gh issue edit "$EXISTING_NUM" --repo "$REPO" --body-file "$GUIDE_FILE"
  ISSUE_NUM="$EXISTING_NUM"
else
  echo "Creating standing guide issue '${TITLE}'..."
  URL="$(gh issue create --repo "$REPO" --title "$TITLE" --body-file "$GUIDE_FILE")"
  ISSUE_NUM="${URL##*/}"
  echo "Created: $URL"
fi

echo "Pinning issue #${ISSUE_NUM} on ${REPO}..."
gh issue pin "$ISSUE_NUM" --repo "$REPO"
gh issue view "$ISSUE_NUM" --repo "$REPO" --json number,title,state,url
