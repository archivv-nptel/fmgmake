import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

// Old node-gyp can extract a file with tar 8 but crashes on a fresh runner where
// the same archive is streamed. Exercise the fallback used by SQLite on Linux.
test("SQLite's native builder installs and verifies streamed headers with an empty cache", async () => {
  const sqlite = createRequire(import.meta.resolve("sqlite3/package.json"));
  const cli = sqlite.resolve("node-gyp/bin/node-gyp.js");
  const dir = mkdtempSync(join(tmpdir(), "header-install-"));
  const server = createServer();
  try {
    const root = "node-" + process.version;
    const archive = root + "-headers.tar.gz";
    const header = join("include", "node", "node.h");
    const source = "#define NODE_TEST_HEADER 1\n";
    mkdirSync(join(dir, root, "include", "node"), { recursive: true });
    writeFileSync(join(dir, root, header), source);
    const payload = execFileSync("tar", ["-czf", "-", "-C", dir, root]);
    const checksum = createHash("sha256").update(payload).digest("hex");
    const hits = new Set<string>();
    server.on("request", (req, res) => {
      const file = req.url?.split("/").at(-1) ?? "";
      hits.add(file);
      if (file === archive) res.end(payload);
      else if (file === "SHASUMS256.txt") res.end(checksum + "  " + archive + "\n");
      else res.writeHead(404).end();
    });
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    await promisify(execFile)(process.execPath, [cli, "install", "--devdir=" + dir, "--dist-url=" + url], {
      timeout: 10000,
      env: { ...process.env, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" },
    });
    expect(hits).toEqual(new Set([archive, "SHASUMS256.txt"]));
    expect(readFileSync(join(dir, process.versions.node, header), "utf8")).toBe(source);
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);
