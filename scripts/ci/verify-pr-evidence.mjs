#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const TRACKER_ISSUE_NUMBERS = new Set(["7", "8"]);

const REQUIRED_PR_SECTIONS = [
  { name: "Issue and scope", pattern: /^##\s+Issue and scope\b/im },
  { name: "Acceptance evidence", pattern: /^##\s+Acceptance evidence\b/im },
  { name: "Verification log", pattern: /^##\s+Verification log\b/im },
  { name: "Risks and rollout", pattern: /^##\s+Risks and rollout\b/im },
  { name: "Required checklist", pattern: /^##\s+Required checklist\b/im },
];

function extractSection(text, headingName) {
  const startPattern = new RegExp(String.raw`^##\s+${headingName}\b[^\n]*\n`, "im");
  const match = startPattern.exec(text);
  if (!match) return "";
  const rest = text.slice(match.index + match[0].length);
  const nextHeading = rest.search(/^##\s+/m);
  return nextHeading === -1 ? rest : rest.slice(0, nextHeading);
}

function collectTrackerErrors(text) {
  const errors = [];
  if (!/(?:Part of|Refs?|Closes|Fixes)\s+#\d+/i.test(text)) {
    errors.push("Missing linked issue reference (expected e.g. 'Part of #7' or 'Fixes #<issue>').");
  }
  for (const match of text.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)\b/gi)) {
    if (TRACKER_ISSUE_NUMBERS.has(match[1])) {
      errors.push(
        `Forbidden auto-close keyword "${match[0]}" targeting master tracker #${match[1]}; use "Part of #${match[1]}" instead.`
      );
    }
  }
  return errors;
}

function collectSectionEvidenceErrors(text) {
  const errors = [];
  const acceptanceBlock = extractSection(text, "Acceptance evidence");
  const tableRows = acceptanceBlock
    .split(/\r?\n/)
    .filter((line) => /^\s*\|.+\|\s*$/.test(line) && !/^\s*\|[\s:-]+\|\s*$/.test(line));
  if (tableRows.length < 2) {
    errors.push("Acceptance evidence table must include a header row and at least one populated data row.");
  }

  const verificationBlock = extractSection(text, "Verification log");
  if (!/(?:negative|before[- ]fix|fail(?:ed|ure)|401|403|rejected)/i.test(verificationBlock)) {
    errors.push("Verification log must include a before-fix failure or controlled negative-case result.");
  }
  if (!/`[^`]*(?:pnpm|vitest|tsc|oxlint|prettier|node|playwright|prisma)[^`]*`/i.test(verificationBlock)) {
    errors.push("Verification log must cite at least one executed verification command in backticks.");
  }

  const checklistBlock = extractSection(text, "Required checklist");
  if (checklistBlock) {
    const unchecked = checklistBlock.match(/^\s*-\s*\[\s\]/gm) ?? [];
    const checked = checklistBlock.match(/^\s*-\s*\[[xX]\]/gm) ?? [];
    if (unchecked.length > 0) {
      errors.push(
        `Required checklist has ${unchecked.length} unchecked item(s); keep PR in draft until complete.`
      );
    }
    if (checked.length < 6) {
      errors.push(`Required checklist must have at least 6 checked items (found ${checked.length}).`);
    }
  }
  return errors;
}

/**
 * Validates a pull request body against the FmgMake PR Evidence Standard.
 */
export function validatePrBody(body) {
  const text = typeof body === "string" ? body : "";
  if (text.trim().length < 80) {
    return {
      ok: false,
      errors: ["PR description is empty or too short to contain required acceptance evidence."],
    };
  }

  const errors = [];
  for (const section of REQUIRED_PR_SECTIONS) {
    if (!section.pattern.test(text)) {
      errors.push(`Missing required PR section: "## ${section.name}".`);
    }
  }
  errors.push(...collectTrackerErrors(text), ...collectSectionEvidenceErrors(text));
  return { ok: errors.length === 0, errors };
}

function checkAddedLine(currentFile, added) {
  const errors = [];
  if (currentFile === "scripts/ci/verify-pr-evidence.mjs") return errors;

  const isTestFile = /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(currentFile);
  if (isTestFile && /\b(?:it|test|describe)\.(?:skip|only)\s*\(/.test(added)) {
    errors.push(`${currentFile}: forbidden skipped or focused test detected ("${added.trim()}").`);
  }
  if (/\b(?:TODO|FIXME)\b/.test(added) && /\.[cm]?[jt]sx?$/.test(currentFile)) {
    errors.push(`${currentFile}: unresolved TODO/FIXME marker in added source line.`);
  }
  if (
    /apps\/web\/app\/api\/v2\/fmgmake\/.*handlers\.ts$/.test(currentFile) &&
    /headers\.get\(\s*["']x-actor-(?:roles|permissions)["']\s*\)/.test(added)
  ) {
    errors.push(
      `${currentFile}: spoofable raw role/permission header trust detected; use apps/web/modules/api/v2/fmgmake-auth.ts.`
    );
  }
  if (/^\.github\/workflows\/.+\.ya?ml$/.test(currentFile) && /continue-on-error:\s*true/.test(added)) {
    errors.push(`${currentFile}: workflow step uses 'continue-on-error: true', which can mask failures.`);
  }
  return errors;
}

/**
 * Inspects added lines of a unified git diff for forbidden quality/security regressions.
 */
export function validateDiffStandards(diffText) {
  const errors = [];
  let currentFile = "";
  for (const line of (typeof diffText === "string" ? diffText : "").split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6).trim();
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      errors.push(...checkAddedLine(currentFile, line.slice(1)));
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Validates that a Vitest JSON report has non-zero executed tests,
 * zero failed tests, and zero unauthorized skipped tests.
 */
export function validateTestReport(report) {
  const errors = [];
  if (!report || typeof report !== "object") {
    return { ok: false, errors: ["Missing or invalid test report object."] };
  }
  const total = Number(report.numTotalTests ?? 0);
  const failed = Number(report.numFailedTests ?? 0);
  const pending = Number(report.numPendingTests ?? 0);

  if (!Number.isFinite(total) || total <= 0) {
    errors.push(`Test discovery must execute at least 1 test (found ${total}).`);
  }
  if (failed > 0) {
    errors.push(`Test report contains ${failed} failing test(s).`);
  }
  if (pending > 0) {
    errors.push(`Test report contains ${pending} unauthorized skipped/pending test(s).`);
  }
  return { ok: errors.length === 0, errors };
}

function runCli() {
  const args = process.argv.slice(2);
  let prBodyPath = "";
  let diffPath = "";
  let reportPath = "";

  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--pr-body" && args[i + 1]) {
      prBodyPath = args[i + 1];
      i += 1;
    } else if (args[i] === "--diff" && args[i + 1]) {
      diffPath = args[i + 1];
      i += 1;
    } else if (args[i] === "--test-report" && args[i + 1]) {
      reportPath = args[i + 1];
      i += 1;
    }
  }

  const allErrors = [];
  if (prBodyPath) allErrors.push(...validatePrBody(readFileSync(resolve(prBodyPath), "utf8")).errors);
  if (diffPath) allErrors.push(...validateDiffStandards(readFileSync(resolve(diffPath), "utf8")).errors);
  if (reportPath) {
    allErrors.push(...validateTestReport(JSON.parse(readFileSync(resolve(reportPath), "utf8"))).errors);
  }

  if (allErrors.length > 0) {
    console.error("FmgMake PR/CI Policy Gate FAILED:\n- " + allErrors.join("\n- "));
    process.exitCode = 1;
  } else {
    console.log("FmgMake PR/CI Policy Gate PASSED.");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runCli();
}
