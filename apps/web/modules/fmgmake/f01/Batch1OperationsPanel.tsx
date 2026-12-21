"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type Command, type Execution, execute } from "@/modules/rebac/execute";
import { Button } from "@/modules/ui/components/button";
import { Input } from "@/modules/ui/components/input";

type Attempt = { command: Command; key: string };

export function Batch1OperationsPanel({
  workspaceId,
  organizationId,
}: {
  readonly workspaceId: string;
  readonly organizationId: string;
}) {
  const { t } = useTranslation();
  const [userId, setUserId] = useState("");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<Attempt>();
  const [result, setResult] = useState<Execution>();
  const active = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      active.current?.abort();
    },
    []
  );
  const invalid = !userId.trim() || pending;

  async function run(command: Command, key: string = crypto.randomUUID()) {
    if (invalid || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setResult(undefined);
    setFailed(undefined);
    try {
      const receipt = await execute(
        { workspaceId, organizationId, userId: userId.trim(), command, key },
        controller.signal
      );
      if (!controller.signal.aborted) setResult(receipt);
    } catch {
      if (!controller.signal.aborted) setFailed({ command, key });
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return (
    <section className="mx-auto max-w-2xl space-y-5 py-8" aria-labelledby="rebac-title">
      <h1 id="rebac-title" className="text-2xl font-semibold">
        ReBAC · {t("workspace.api_keys.permissions")}
      </h1>
      <div className="rounded-xl border bg-white p-6 shadow-sm">
        <p className="text-sm text-slate-600">
          {t("common.organization_id")} <code>{organizationId}</code>
        </p>
        <p className="mt-2 font-mono text-sm">ReBAC · organization#member → read</p>
        <form
          className="mt-6 space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void run("check_permission");
          }}>
          <label htmlFor="rebac-user" className="text-sm font-medium">
            {t("common.user_id")}
          </label>
          <Input
            id="rebac-user"
            value={userId}
            autoComplete="off"
            maxLength={256}
            required
            disabled={pending}
            onChange={(event) => {
              setUserId(event.target.value);
              setResult(undefined);
              setFailed(undefined);
            }}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={invalid}>
              {t("workspace.workflows.test")}
            </Button>
            <Button type="button" variant="outline" disabled={invalid} onClick={() => void run("touch")}>
              {t("common.add")}
            </Button>
            <Button type="button" variant="outline" disabled={invalid} onClick={() => void run("delete")}>
              {t("common.remove")}
            </Button>
          </div>
        </form>
      </div>
      {failed ? (
        <div role="alert" className="flex items-center justify-between rounded-lg border border-red-200 p-4">
          {t("common.error_loading_data")}
          <Button variant="secondary" onClick={() => void run(failed.command, failed.key)}>
            {t("common.retry")}
          </Button>
        </div>
      ) : (
        <output className="block space-y-2 text-sm">
          {pending && t("common.loading")}
          {!pending && !result && t("common.no_results")}
          {result && (
            <>
              {result.degradedFallbackUsed && (
                <span className="rounded bg-amber-100 px-2 py-1">
                  {t("common.warning")} · {result.status}
                </span>
              )}
              {result.result?.allowed !== undefined && (
                <span className="block">
                  read · {result.result.allowed ? t("common.yes") : t("common.no")}
                </span>
              )}
              {result.result?.writtenCount !== undefined && (
                <span className="block">
                  {t("common.completed")} · {result.result.writtenCount}
                </span>
              )}
              <span className="block">
                {t("common.id")} <code>{result.id}</code>
              </span>
            </>
          )}
        </output>
      )}
    </section>
  );
}
