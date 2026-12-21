import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Batch1OperationsPanel } from "./Batch1OperationsPanel";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const transition = 'event: state_transition\ndata: {"recordId":"rec1"}\n\n';
const done = 'event: done\ndata: {"httpStatus":200}\n\n';
const stream = (text: string) => new Response(text, { headers: { "content-type": "text/event-stream" } });
const state = (status: string, result: unknown, id = "rec1") =>
  Response.json({ data: { id, status, result, degradedFallbackUsed: status === "DEGRADED_COMPLETED" } });
const mount = () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  render(<Batch1OperationsPanel workspaceId="work" organizationId="org" />);
  expect(screen.getByRole("status")).toHaveTextContent("common.no_results");
  expect(screen.getByText("common.add")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("common.user_id"), { target: { value: "person" } });
  return request;
};
afterEach(() => vi.unstubAllGlobals());

test("resumes an interrupted stream using a scoped checkpoint, marks degraded denied results", async () => {
  const request = mount()
    .mockResolvedValueOnce(stream(transition))
    .mockResolvedValueOnce(state("EXECUTING", null))
    .mockResolvedValueOnce(state("DEGRADED_COMPLETED", { allowed: false }));
  fireEvent.click(screen.getByText("workspace.workflows.test"));
  expect(screen.getByRole("status")).toHaveTextContent("common.loading");
  expect(screen.getByText("common.remove")).toBeDisabled();
  await screen.findByText(/DEGRADED_COMPLETED/);
  expect(screen.getByRole("status")).toHaveTextContent("common.no");
  expect(request).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenLastCalledWith(
    "/api/v3/rebac-executions?id=rec1",
    expect.objectContaining({ headers: { "x-workspace-id": "work" }, cache: "no-store" })
  );
  expect(JSON.parse(request.mock.calls[0][1].body).payload).toMatchObject({
    permission: "read",
    resource: { objectId: "org" },
    subject: { object: { objectId: "person" } },
  });
});

test("reuses a single idempotency key on reconnect and explicit retry, including replayed event ids", async () => {
  const request = mount()
    .mockResolvedValueOnce(stream(""))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(stream('event: cloudevent\ndata: {"data":{"recordId":"rec1"}}\n\n' + done))
    .mockResolvedValueOnce(state("COMPLETED", { writtenCount: 1 }));
  fireEvent.click(screen.getByText("common.add"));
  expect(await screen.findByRole("alert")).toHaveTextContent("common.error_loading_data");
  fireEvent.click(screen.getByText("common.retry"));
  await screen.findByText(/common.completed/);
  expect(request).toHaveBeenCalledTimes(4);
  const posts = request.mock.calls.slice(0, 3).map(([, options]) => options);
  expect(posts[0].headers["idempotency-key"]).toBeTruthy();
  expect(new Set(posts.map((item) => item.headers["idempotency-key"])).size).toBe(1);
  expect(JSON.parse(posts[0].body).payload.updates[0]).toMatchObject({
    operation: "touch",
    relation: "member",
  });
});

test.each([
  ["COMPLETED", "foreign"],
  ["FAILED", "rec1"],
])("never displays untrusted results for %s / %s", async (status, id) => {
  const request = mount()
    .mockResolvedValueOnce(stream(transition + done))
    .mockResolvedValueOnce(state(status, { allowed: true }, id));
  fireEvent.click(screen.getByText("common.remove"));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.queryByText(/common.yes/)).not.toBeInTheDocument();
  expect(JSON.parse(request.mock.calls[0][1].body).payload.updates[0].operation).toBe("delete");
});
