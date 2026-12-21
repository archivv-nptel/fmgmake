import { z } from "zod";

const endpoint = "/api/v3/rebac-executions";
const checkpoint = z.object({
  id: z.string().min(1),
  status: z.enum([
    "PENDING",
    "VALIDATED",
    "COMPILED",
    "EXECUTING",
    "COMPLETED",
    "DEGRADED_COMPLETED",
    "FAILED",
  ]),
  degradedFallbackUsed: z.boolean(),
  result: z.object({ allowed: z.boolean().optional(), writtenCount: z.number().optional() }).nullable(),
});
export type Execution = z.infer<typeof checkpoint>;
export type Command = "check_permission" | "touch" | "delete";
type Request = { workspaceId: string; organizationId: string; userId: string; command: Command; key: string };

const payloadFor = ({ organizationId, userId, command }: Request) => {
  const resource = { objectType: "organization", objectId: organizationId };
  const subject = { object: { objectType: "user", objectId: userId } };
  return command === "check_permission"
    ? { operation: command, resource, subject, permission: "read", consistency: "fully_consistent" }
    : {
        operation: "write_relationships",
        updates: [{ operation: command, resource, subject, relation: "member" }],
      };
};

function processFrame(frame: string, onId: (id: string) => void) {
  const lines = frame.split("\n");
  const event = lines
    .find((line) => line.startsWith("event:"))
    ?.slice(6)
    .trim();
  const data = JSON.parse(lines.find((line) => line.startsWith("data:"))?.slice(5) ?? "null");
  if (event === "state_transition" && typeof data?.recordId === "string") onId(data.recordId);
  if (event === "cloudevent" && typeof data?.data?.recordId === "string") onId(data.data.recordId);
  if (event === "error") throw new Error("Execution unavailable");
  return event === "done";
}

async function stream(response: Response, onId: (id: string) => void) {
  if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream"))
    throw new Error("Expected execution stream");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error("Incomplete execution stream");
      text += value;
      if (text.length > 256_000) throw new Error("Unexpected execution size");
      let end = text.indexOf("\n\n");
      while (end >= 0) {
        const frame = text.slice(0, end);
        text = text.slice(end + 2);
        if (processFrame(frame, onId)) return true;
        end = text.indexOf("\n\n");
      }
    }
  } finally {
    await reader.cancel();
  }
}

async function submit(input: Request, signal: AbortSignal, retry = true): Promise<string> {
  const headers = { "x-workspace-id": input.workspaceId };
  let id: string | undefined;
  const response = await fetch(endpoint, {
    method: "POST",
    signal,
    headers: {
      ...headers,
      "content-type": "application/json",
      accept: "text/event-stream",
      "idempotency-key": input.key,
    },
    body: JSON.stringify({ schemaVersion: "v1", payload: payloadFor(input) }),
  });
  if (!response.ok) throw new Error("Execution refused");

  try {
    await stream(response, (value) => {
      id = value;
    });
  } catch (error) {
    // A lost stream is safe to resume from the checkpoint. A lost response
    // before its first frame is recoverable by replaying the same request key.
    if (signal.aborted) throw error;
    if (id) return id;
    if (retry) return submit(input, signal, false);
    throw error;
  }
  if (!id) throw new Error("Missing execution id");
  return id;
}

export async function execute(input: Request, abort: AbortSignal) {
  const signal = AbortSignal.any([abort, AbortSignal.timeout(30_000)]);
  const headers = { "x-workspace-id": input.workspaceId };
  const id = await submit(input, signal);
  for (let poll = 0; poll < 12; poll++) {
    signal.throwIfAborted();
    const response = await fetch(endpoint + "?id=" + encodeURIComponent(id), {
      headers,
      signal,
      cache: "no-store",
    });
    if (!response.ok) throw new Error("Checkpoint unavailable");
    const result = checkpoint.parse((await response.json()).data);
    if (result.id !== id || result.status === "FAILED") throw new Error("Execution failed");
    if (result.status === "COMPLETED" || result.status === "DEGRADED_COMPLETED") {
      const valid =
        input.command === "check_permission"
          ? typeof result.result?.allowed === "boolean"
          : result.result?.writtenCount === 1;
      if (!valid) throw new Error("Missing execution result");
      return result;
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(150 * (poll + 1), 1000)));
  }
  throw new Error("Execution has not completed");
}
