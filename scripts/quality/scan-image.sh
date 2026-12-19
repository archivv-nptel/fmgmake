#!/usr/bin/env bash
# Keep the scanner exit code and surface actionable diagnostics on the check itself.
set -euo pipefail
image="${1:?candidate image required}"
severity="${2:?severity required}"
ignorefile="${3:-/dev/null}"
report="$(mktemp)"
trap 'rm -f "$report"' EXIT
status=0
trivy image --image-src docker --scanners vuln --severity "$severity" --ignore-unfixed \
  --ignorefile "$ignorefile" --exit-code 1 --format json --output "$report" "$image" || status=$?
jq -r '.Results[].Vulnerabilities[]? |
  "::error::" + ([.VulnerabilityID, .PkgName, .InstalledVersion, "upgrade to", .FixedVersion] | @tsv)' "$report"
jq -e '(.Results | type == "array" and length > 0) and ([.Results[].Vulnerabilities[]?] | length == 0)' "$report"
exit "$status"
