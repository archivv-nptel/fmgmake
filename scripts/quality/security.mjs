import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { changedFiles } from "./policy.mjs";

function locationsOf(result) {
  const locations = [
    ...(result.locations ?? []),
    ...(result.relatedLocations ?? []),
    ...(result.codeFlows ?? []).flatMap((flow) =>
      flow.threadFlows.flatMap((thread) => thread.locations.map((entry) => entry.location))
    ),
  ];
  return locations
    .map((item) => item?.physicalLocation?.artifactLocation?.uri)
    .filter(Boolean)
    .map((uri) => decodeURIComponent(uri).replace(/^\.\//, ""));
}
function blockingRules(run, changed) {
  if (run.tool.driver.name !== "CodeQL" || !Array.isArray(run.results))
    throw new Error("Expected complete CodeQL results");
  if (run.invocations?.some((invocation) => invocation.executionSuccessful === false))
    throw new Error("CodeQL failed");
  const rules = [run.tool.driver, ...(run.tool.extensions ?? [])].flatMap((tool) => tool.rules ?? []);
  const severity = new Map(rules.map((rule) => [rule.id, Number(rule.properties?.["security-severity"])]));
  if (!rules.length) throw new Error("Missing CodeQL rules");
  return run.results
    .filter((result) => {
      const score = severity.get(result.ruleId);
      if (result.level !== "error" && Number.isFinite(score) && score < 7) return false;
      const files = locationsOf(result);
      return (
        !files.length ||
        files.some((path) => changed.has(path) || [...changed].some((file) => path.endsWith("/" + file)))
      );
    })
    .map((result) => result.ruleId);
}
export function scanResults(reports, changed) {
  const tools = reports.flatMap((report) => report.runs);
  const rejected = tools.flatMap((run) => blockingRules(run, changed));
  if (!tools.length) throw new Error("Missing CodeQL analysis");
  if (rejected.length) throw new Error("Review security findings: " + rejected.join(", "));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [directory, base] = process.argv.slice(2);
  const reports = readdirSync(directory, { recursive: true })
    .filter((file) => file.endsWith(".sarif"))
    .map((file) => JSON.parse(readFileSync(join(directory, file), "utf8")));
  scanResults(reports, new Set(changedFiles(base, "HEAD")));
  console.log("CodeQL policy passed");
}
