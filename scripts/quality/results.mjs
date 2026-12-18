import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { changedFiles } from "./policy.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const tracked = () => git("ls-files", "-z").split("\0").filter(Boolean);
const testFile = /\.test\.[cm]?[jt]sx?$/;
const webIntegration = (file) => file.startsWith("apps/web/") && file.endsWith(".integration.test.ts");

// Only conditional fixtures already in the tree. The service suites must execute in their dedicated job.
const optionalUnit = new Map([
  ["apps/web/modules/core/rate-limit/rate-limit-load.test.ts", 11],
  ["apps/web/modules/auth/lib/secondary-storage.redis-tls.test.ts", 4],
  ["packages/cache/src/cache-integration.test.ts", 8],
  ["packages/jobs/src/jobs-integration.test.ts", 8],
  ["packages/jobs/src/upgrade.integration.test.ts", 1],
  ["packages/database/src/scripts/online-indexes.integration.test.ts", 2],
  ["packages/database/src/scripts/migration-runner.integration.test.ts", 4],
  ["packages/database/src/scripts/online-upgrade.integration.test.ts", 4],
  [
    "packages/database/migration/20261104140000_backfill_matrix_condition_ids/migration.integration.test.ts",
    1,
  ],
]);

function countSuite(suite, optional) {
  const path = relative(process.cwd(), suite.name);
  if (!suite.assertionResults.length || suite.status === "failed")
    throw new Error("Empty or failed suite: " + path);
  let ignored = 0,
    count = 0;
  for (const result of suite.assertionResults) {
    if (result.status === "passed") {
      count++;
    } else if (result.status === "skipped" && ignored < (optional.get(path) ?? 0)) ignored++;
    else throw new Error("Unexpected " + result.status + " in " + path + ": " + result.fullName);
  }
  return { path, count, ignored };
}

export function verifySuites(reports, expected, optional = new Map()) {
  const missing = new Set(expected);
  let passed = 0,
    skipped = 0;
  for (const report of reports) {
    if (!report.success || !report.numPassedTests || report.numFailedTests || report.numTodoTests)
      throw new Error("Missing or failed Vitest results");
    let count = 0;
    for (const suite of report.testResults) {
      const result = countSuite(suite, optional);
      count += result.count;
      passed += result.count;
      skipped += result.ignored;
      missing.delete(result.path);
    }
    if (count !== report.numPassedTests) throw new Error("Inconsistent Vitest test counts");
  }
  if (!passed || missing.size) throw new Error("Missing test execution: " + [...missing].join(", "));
  return { passed, skipped };
}

export function lineCoverage(file, coverage, ranges) {
  if (!coverage) throw new Error("Missing coverage for " + file);
  const lines = new Map();
  for (const [id, location] of Object.entries(coverage.statementMap)) {
    const line = location.start.line;
    if (ranges.some(([start, end]) => line >= start && line < end)) {
      const hits = coverage.s[id];
      if (!Number.isFinite(hits)) throw new Error("Invalid coverage for " + file);
      lines.set(line, (lines.get(line) ?? true) && hits > 0);
    }
  }
  const missed = [...lines].filter(([, hit]) => !hit).map(([line]) => line);
  if (missed.length * 100 > lines.size * 15)
    throw new Error(file + " below 85% changed-line coverage. Missed lines " + missed.join(", "));
  return lines.size;
}

async function verifyCoverage(base, roots) {
  const coverage = new Map();
  for (const root of roots) {
    const report = readJson(resolve(root, "coverage/coverage-final.json"));
    for (const [path, data] of Object.entries(report)) coverage.set(relative(process.cwd(), path), data);
  }
  let total = 0;
  for (const file of changedFiles(base, "HEAD")) {
    if (
      !/^(apps\/web\/(?:app|lib|modules)\/|packages\/[^/]+\/src\/|apps\/deployment-check\/src\/)/.test(
        file
      ) ||
      !/\.[cm]?[jt]sx?$/.test(file) ||
      testFile.test(file) ||
      /(?:\.d\.ts$|\.stories\.|\/(?:__mocks__|__fixtures__|generated)\/)/.test(file)
    )
      continue;
    const patch = git(
      "--literal-pathspecs",
      "diff",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      "-U0",
      base,
      "HEAD",
      "--",
      file
    );
    const ranges = [...patch.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)]
      .map(([, line, size]) => [Number(line), Number(line) + Number(size ?? 1)])
      .filter(([a, b]) => b > a);
    if (!ranges.length || patch.includes("deleted file mode")) continue;
    if (!coverage.has(file)) {
      // Type-only modules do not emit executable code.
      const { default: ts } = await import("typescript");
      const js = ts.transpileModule(readFileSync(file, "utf8"), {
        fileName: file,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ESNext,
          jsx: ts.JsxEmit.ReactJSX,
          removeComments: true,
        },
      }).outputText;
      if (!js.replace(/export\s*\{\s*\};?/g, "").trim()) continue;
    }
    total += lineCoverage(file, coverage.get(file), ranges);
  }
  console.log(total + " changed executable lines measured");
}

async function main() {
  const [mode, base, ...paths] = process.argv.slice(2);
  if (mode === "live") {
    if (!base || !paths.length) throw new Error("Specify a report and required test files");
    console.log(verifySuites([readJson(base)], paths));
    return;
  }
  const files = tracked();
  if (mode === "integration") {
    console.log(
      verifySuites([readJson("apps/web/test-results/integration.json")], files.filter(webIntegration))
    );
    return;
  }
  if (mode !== "unit" || !base) throw new Error("Expected unit BASE, integration, or live REPORT FILE...");
  const roots = [
    ".",
    ...files
      .filter(
        (f) => /^(?:apps\/[^/]+|packages\/[^/]+|docker)\/package.json$/.test(f) && readJson(f).scripts?.test
      )
      .map((f) => f.slice(0, -13)),
  ];
  const reports = roots.map((root) => readJson(resolve(root, "test-results/unit.json")));
  console.log(
    verifySuites(
      reports,
      files.filter((f) => testFile.test(f) && !webIntegration(f)),
      optionalUnit
    )
  );
  await verifyCoverage(base, roots);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
