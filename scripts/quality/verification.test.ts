import { load } from "js-yaml";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { checkIdentityBoundary } from "./authorization.mjs";
import { evidenceErrors } from "./policy.mjs";
import { lineCoverage, verifySuites } from "./results.mjs";
import { scanResults } from "./security.mjs";

const template = readFileSync(".github/pull_request_template.md", "utf8");
const body = template
  .replaceAll("- [ ] I", "- [x] I")
  .replace("Issue and feature ID:", "Issue and feature ID: Part of #7, R22-F01")
  .replace("Sanitized logs or excerpts:", "Sanitized logs or excerpts: 2 passed in auth.test.ts")
  .replace("Open gaps:", "Open gaps: none")
  .replace("Real-world verification:", "Real-world verification: forged tenant returned 401")
  .replace(
    /^\| AC-1.*$/m,
    "| AC-1 | auth.test.ts rejects impersonation | `pnpm test` | 2 passed | failed with status 200 before fix |"
  );
const directories: string[] = [];
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("independent PR controls", () => {
  test("accepts complete evidence, rejects empty templates, unchecked items and attempts to close trackers", () => {
    expect(evidenceErrors(body, template)).toEqual([]);
    expect(evidenceErrors(template, template)).toContain(
      "Complete every mandatory checklist item from the base template."
    );
    expect(evidenceErrors(body.replace("2 passed |", "TBD |"), template)).toHaveLength(1);
    expect(evidenceErrors(body.replace("Part of #7", "Closes #8"), template)).toContain(
      "Do not close a master tracker."
    );
  });

  test("a PR cannot replace the verifier, remove assertions or hide a new legacy route", () => {
    const dir = mkdtempSync(join(tmpdir(), "quality-review-"));
    directories.push(dir);
    const run = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
    const write = (file: string, source: string) => {
      const path = join(dir, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, source);
    };
    const commit = () => {
      run("add", "-A");
      run(
        "-c",
        "user.email=test@example.org",
        "-c",
        "user.name=Test",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-qm",
        "fixture"
      );
      return run("rev-parse", "HEAD");
    };
    run("init", "-q");
    write(".github/pull_request_template.md", template);
    write("evidence.md", body);
    const spec = "apps/web/lib/permission.test.ts";
    write(spec, 'test("denies", () => expect(authorize()).toBe(false));\n');
    const base = commit();
    const verify = (head: string) =>
      spawnSync(process.execPath, [resolve("scripts/quality/policy.mjs"), base, head, "evidence.md"], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, REVIEWED_SHA: "" },
      });
    write("apps/web/lib/permission.ts", "export const authorize = (scope: string) => scope === 'write';");
    expect(verify(commit()).stderr).toContain("discovered regression test");
    write(
      spec,
      readFileSync(join(dir, spec), "utf8") +
        'test("allows writes", () => expect(authorize("write")).toBe(true));'
    );
    const valid = verify(commit());
    expect(valid.status, valid.stderr).toBe(0);
    write(spec, 'test.skip("denies", () => expect(true).toBe(true));');
    write("scripts/quality/policy.mjs", "process.exit(0)");
    write(".github/workflows/test.yml", "jobs: {}");
    write("apps/web/app/api/v2/fmgmake/insecure/route.ts", 'throw new Error("Not implemented");');
    write("apps/web/app/api/v3/unguarded/route.ts", "export const GET = () => Response.json({ok:true});");
    write("apps/web/vite.config.mts", "export default { test: { coverage: { thresholds: { lines: 0 } } } };");
    const bad = verify(commit());
    expect(bad.status).not.toBe(0);
    for (const reason of [
      "disabled test",
      "constant assertion",
      "legacy feature endpoint",
      "OpenAPI source",
      "MCP implementation",
      "real integration test",
      "apps/web/vite.config.mts",
      "placeholder",
      "scripts/quality/policy.mjs",
      ".github/workflows/test.yml",
      spec,
    ]) {
      expect(bad.stderr).toContain(reason);
    }
  });

  test("executes the actual merge gate for success, failure, pending, skipped, cancelled and missing results", () => {
    const workflow = load(readFileSync(".github/workflows/pr.yml", "utf8")) as {
      jobs: Record<string, { if?: string; needs: string[]; steps: { run?: string }[] }>;
    };
    const gate = workflow.jobs.required;
    expect(gate.if).toBe("always()");
    expect([...gate.needs].sort()).toEqual(
      Object.keys(workflow.jobs)
        .filter((key) => key !== "required")
        .sort()
    );
    expect(gate.needs).toEqual(
      expect.arrayContaining([
        "integration",
        "e2e-test",
        "test",
        "docker",
        "security",
        "translations",
        "api-v3-contract-tests",
      ])
    );
    const check = (results: Record<string, { result: string }>) =>
      spawnSync("bash", ["-euc", gate.steps.at(-1)?.run ?? "exit 2"], {
        env: { ...process.env, RESULTS: JSON.stringify(results) },
      }).status;
    const results = Object.fromEntries(gate.needs.map((job) => [job, { result: "success" }]));
    expect(check(results)).toBe(0);
    for (const result of ["failure", "pending", "skipped", "cancelled"])
      expect(check({ ...results, integration: { result } })).not.toBe(0);
    delete results.security;
    expect(check(results)).not.toBe(0);
  });

  test("requires executed assertions, including the named service suite", () => {
    const file = "lib/a.test.ts";
    const reports = (status: string) => [
      {
        success: true,
        numPassedTests: 1,
        testResults: [{ name: resolve(file), assertionResults: [{ status, fullName: "allows a member" }] }],
      },
    ];
    expect(verifySuites(reports("passed"), [file])).toEqual({ passed: 1, skipped: 0 });
    expect(() => verifySuites(reports("skipped"), [file])).toThrow("Unexpected skipped");
    expect(() => verifySuites(reports("passed"), [file, "missing.test.ts"])).toThrow(
      "Missing test execution"
    );
  });

  test("detects missing instrumentation and misses even on a partially executed line", () => {
    const coverage = {
      statementMap: { a: { start: { line: 6 } }, b: { start: { line: 6 } }, c: { start: { line: 30 } } },
      s: { a: 1, b: 1, c: 0 },
    };
    expect(lineCoverage("access.ts", coverage, [[5, 9]])).toBe(1);
    coverage.s.b = 0;
    expect(() => lineCoverage("access.ts", coverage, [[5, 9]])).toThrow("Missed lines 6");
    expect(() => lineCoverage("access.ts", undefined, [[1, 2]])).toThrow("Missing coverage");
  });

  test("blocks a high-severity data flow introduced in a changed source even when the sink is unchanged", () => {
    const location = (uri: string) => ({ physicalLocation: { artifactLocation: { uri } } });
    const rule = { id: "js/injection", properties: { "security-severity": "8.1" } };
    const result = {
      ruleId: rule.id,
      locations: [location("existing.ts")],
      codeFlows: [{ threadFlows: [{ locations: [{ location: location("new.ts") }] }] }],
    };
    const sarif = { runs: [{ tool: { driver: { name: "CodeQL", rules: [rule] } }, results: [result] }] };
    expect(() => scanResults([sarif], new Set(["unrelated.ts"]))).not.toThrow();
    expect(() => scanResults([sarif], new Set(["new.ts"]))).toThrow(rule.id);
    expect(() => scanResults([], new Set())).toThrow("Missing CodeQL");
  });
});

test("the live API probe catches a write that trusts caller-controlled identity", async () => {
  const api = {
    paths: { "/api/v3/members/{id}": { post: { security: [{ apiKeyAuth: [] }], responses: { "401": {} } } } },
  };
  let trustHeader = false;
  const server = createServer((req, res) => {
    res.writeHead(trustHeader && req.headers["x-tenant-id"] && req.method === "POST" ? 201 : 401);
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  try {
    await expect(checkIdentityBoundary(api, origin)).resolves.toBe(1);
    trustHeader = true;
    await expect(checkIdentityBoundary(api, origin)).rejects.toThrow("201");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
