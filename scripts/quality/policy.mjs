// This file is run from the trusted base. Never import or execute PR files here.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
const testFile = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const sourceFile = /\.[cm]?[jt]sx?$/;
const matchesAny =
  (...patterns) =>
  (text) =>
    patterns.some((pattern) => pattern.test(text));
const isControl = matchesAny(
  /^(?:\.github|scripts|packages\/config-[^/]+)\//,
  /^(?:authzed\/validate\.sh|docs\/api-v3-reference\/contract-tests\/|apps\/web\/integration\/)/,
  /(?:^|\/)(?:vitest|vite\.config|playwright(?:\.local)?\.config|tsconfig|\.?oxlint|\.prettier|\.trivyignore)[^/]*$/,
  /(?:^|\/)(?:turbo\.json|\.npmrc|pnpm-workspace\.yaml|pnpm-lock\.yaml|\.dockerignore|Dockerfile|\.gitattributes|package\.json)$/,
  /^(?:AGENTS\.md|CONTRIBUTING\.md|docs\/agents\/feature-verification\.md|CODING_STANDARDS\.md)$/
);
const suppressed = matchesAny(
  /\b(?:it|test|describe)(?:\.\w+)*\.(?:skip|only|todo|fails|fixme|skipIf|runIf)\b/,
  /\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/,
  /\b(?:istanbul|c8|v8) ignore\b|@ts-(?:ignore|nocheck|expect-error)/,
  /(?:eslint|oxlint|prettier)-(?:disable|ignore)|--passWithNoTests|--no-verify/
);
// These exact opt-in declarations have a second, mandatory live run with zero skips.
// Treat any other conditional registration as a violation, including in these suites.
const liveRegistrations = new Map([
  [
    "packages/cache/src/cache-integration.test.ts",
    'describe.runIf(process.env.REDIS_URL)("Cache Integration Tests - End-to-End Redis Operations", () => {',
  ],
  [
    "packages/jobs/src/jobs-integration.test.ts",
    'describe.runIf(process.env.REDIS_URL)("BullMQ integration tests", () => {',
  ],
]);

const placeholder = matchesAny(
  /throw\s+new\s+\w*Error\(\s*["'`](?:todo|not implemented|implement me)/i,
  /\b(?:simulated(?:CpuMs|MemoryKb|WorkingSetMb|LatencyMs)|simulatePluginCrash)\b/i,
  /(?:TODO|FIXME)\s*:?\s*(?:implement|replace (?:this )?(?:stub|mock))/i
);
const trivial = /\bexpect\(\s*(?:true|false|\d+)\s*\)\.to(?:Be|Equal)\(\s*(?:true|false|\d+)\s*\)/;
const checkboxes = (text) => [...text.matchAll(/^- \[([ xX])\] (I .+)$/gm)];

export function evidenceErrors(body, template) {
  const errors = [];
  const required = checkboxes(template);
  const checked = new Set(
    checkboxes(body)
      .filter(([, state]) => state.trim())
      .map(([, , task]) => task.trim())
  );
  if (required.length < 6 || required.some(([, , task]) => !checked.has(task.trim())))
    errors.push("Complete every mandatory checklist item from the base template.");
  if (
    /\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)\s*:?\s*(?:(?:archivv-nptel\/fmgmake)?#|https:\/\/github.com\/archivv-nptel\/fmgmake\/issues\/)[78]\b/i.test(
      body
    )
  )
    errors.push("Do not close a master tracker.");
  const rows = body
    .split(/\r?\n/)
    .filter((line) => /^\s*\|\s*AC-\d+\s*\|/i.test(line))
    .map((line) =>
      line
        .trim()
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim())
    );
  if (
    !rows.length ||
    rows.some(
      (row) =>
        row.length !== 5 ||
        row.some((cell) => !cell || /^(?:n\/a|none|todo|tbd|\.{3}|-)$/i.test(cell)) ||
        !/`[^`]+`/.test(row[2]) ||
        !/\d/.test(row[3]) ||
        !/\b(?:failed|rejected|denied|blocked|error|failure|red)\b/i.test(row[4])
    )
  )
    errors.push("Give each AC a test path, a command in backticks, an observed count and a failing control.");
  for (const field of [
    "Issue and feature ID",
    "Sanitized logs or excerpts",
    "Real-world verification",
    "Open gaps",
  ]) {
    if (
      !body
        .split(/\r?\n/)
        .some((line) => line.startsWith(field + ":") && line.slice(field.length + 1).trim().length >= 3)
    )
      errors.push("Missing " + field);
  }
  return errors;
}

export function changedFiles(base, head) {
  return git("diff", "--no-renames", "--name-only", "-z", base, head, "--").split("\0").filter(Boolean);
}

function fileChanges(base, head, file) {
  if ([...file].some((c) => c.charCodeAt(0) < 32) || /^[-:]/.test(file))
    throw new Error("Unsupported filename in verification diff");
  const patch = git(
    "--literal-pathspecs",
    "diff",
    "--no-renames",
    "--no-ext-diff",
    "--no-textconv",
    "-U0",
    base,
    head,
    "--",
    file
  );
  const added = patch
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++ "))
    .map((line) => line.slice(1));
  const removed = patch
    .split("\n")
    .filter((line) => line.startsWith("-") && !line.startsWith("--- "))
    .map((line) => line.slice(1));

  return {
    file,
    added,
    removed,
    created: /^new file mode /m.test(patch),
    deleted: /^deleted file mode /m.test(patch),
  };
}

function checkTest({ file, added, removed, deleted }, state) {
  // Review replacements too. Changing one expected number can neuter an assertion
  // even when the count of tests and assertions stays the same.
  if (deleted || removed.some((line) => line.trim())) state.review.add(file);
  if (added.some((line) => trivial.test(line))) state.errors.push(file + " adds a constant assertion");
  if (added.some((line) => /\b(?:expect(?:TypeOf)?|assert)\b/.test(line))) state.tests = true;
}

function checkImplementation({ file, added, created }, state) {
  if (
    !added.length ||
    /(?:__mocks__|__fixtures__|\/playwright\/|\.d\.ts$|\.config\.|\/generated\/)/.test(file)
  )
    return;
  if (added.some(placeholder)) state.errors.push(file + " introduces a placeholder or simulated execution");
  if (/^(apps\/web\/(?:app|lib|modules)\/|packages\/[^/]+\/src\/)/.test(file)) state.feature = true;
  if (!created) return;
  if (/^apps\/web\/app\/api\/v2\/fmgmake\/.*\/route\.tsx?$/.test(file))
    state.errors.push(file + " adds a legacy feature endpoint. Use public v3 and MCP.");
  if (/^apps\/web\/app\/api\/v3\/.*\/route\.tsx?$/.test(file)) state.api = true;
  if (!/^(?:apps|packages|scripts|docker|docs|charts|\.github)\//.test(file) && file.includes("/"))
    state.errors.push(
      file + " puts code outside a workspace or test runner. Package it in a built, tested workspace."
    );
}

function checkPublicRoute(files, errors) {
  for (const [pattern, what] of [
    [/^docs\/api-v3-reference\/src\//, "OpenAPI source"],
    [/^apps\/web\/modules\/mcp\/.*\.ts$/, "MCP implementation"],
    [/^apps\/web\/.*\.integration\.test\.ts$/, "real integration test"],
  ]) {
    if (
      !files.some((file) => pattern.test(file) && (!testFile.test(file) || what === "real integration test"))
    )
      errors.push("New public route requires " + what);
  }
}
export function reviewDiff(base, head) {
  const files = changedFiles(base, head);
  const state = {
    errors: [],
    review: new Set(files.filter(isControl)),
    feature: false,
    tests: false,
    api: false,
  };
  for (const file of files) {
    if (
      /^packages\/database\/migration\/.*\/migration\.sql$/.test(file) &&
      !fileChanges(base, head, file).created
    )
      state.errors.push(file + " edits an existing migration");
    if (!sourceFile.test(file) || file.startsWith("scripts/quality/")) continue;
    const change = fileChanges(base, head, file);
    if (change.added.some((line) => line !== liveRegistrations.get(file) && suppressed(line)))
      state.errors.push(file + " introduces a disabled test or suppression");
    if (testFile.test(file)) checkTest(change, state);
    else checkImplementation(change, state);
  }
  const { errors, review, feature, tests, api } = state;
  if (feature && !tests) errors.push("Behavior changes need a discovered regression test with an assertion.");
  if (api) checkPublicRoute(files, errors);
  return { errors, review: [...review] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [base, head, bodyFile] = process.argv.slice(2);
  if (!base || !head || !bodyFile)
    throw new Error("Usage: node scripts/quality/policy.mjs BASE HEAD PR_BODY_FILE");
  const { errors, review } = reviewDiff(base, head);
  errors.push(
    ...evidenceErrors(readFileSync(bodyFile, "utf8"), git("show", base + ":.github/pull_request_template.md"))
  );
  if (review.length && process.env.REVIEWED_SHA !== git("rev-parse", head)) {
    errors.push(
      "Independent maintainer approval on this commit required for verification changes: " + review.join(", ")
    );
  }
  if (errors.length) throw new Error(errors.join("\n"));
  console.log("PR evidence and verification policy passed");
}
