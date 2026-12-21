# Tenant policy executions (R22-F01)

This service maintains a per-organization graph for customer policy decisions.
Its grants cannot change FmgMake application memberships. The existing authorization
system checks access to the service before each request. Provisioning an account,
changing a workspace role or inviting a user remains an application operation.

## Calling the service

Use the generated public API in [the OpenAPI source](../../docs/api-v3-reference/src/paths/api_v3_rebac-executions.yml).
The organization comes from an authenticated API key with organization access.
The same-origin workspace page uses a Better Auth session with `x-workspace-id`.
Both workspace management and organization access management must succeed.
Do not combine credentials. The client cannot choose the tenant in the JSON body.

For an organization the caller manages, this example creates one relationship
in the isolated policy graph. Use an organization key with write access. Replace
the sample resource and subject IDs with your identifiers.

```sh
curl --fail-with-body "$WEBAPP_URL/api/v3/rebac-executions" \
  -H "x-api-key: $API_KEY" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: example-grant-1' \
  --data '{"schemaVersion":"v1","payload":{"operation":"write_relationships","updates":[{"operation":"touch","resource":{"objectType":"organization","objectId":"demo"},"relation":"member","subject":{"object":{"objectType":"user","objectId":"reader"}}}]}}'
```

Check `read` with the same subject and resource, using a **new** request key.
Use `fully_consistent` for an authoritative decision, or pass a provider ZedToken
and `at_least_as_fresh` for read-after-write. `at_exact_snapshot` requires a
revision still available to the provider. Send `delete` instead of `touch` with
another fresh key to revoke. A previously successful replay describes the original
decision and must never serve as a new authorization check.

```sh
curl --fail-with-body "$WEBAPP_URL/api/v3/rebac-executions" \
  -H "x-api-key: $API_KEY" -H 'Content-Type: application/json' \
  -H 'Accept: text/event-stream' -H 'Idempotency-Key: example-check-1' \
  --data '{"schemaVersion":"v1","payload":{"operation":"check_permission","resource":{"objectType":"organization","objectId":"demo"},"permission":"read","subject":{"object":{"objectType":"user","objectId":"reader"}},"consistency":"fully_consistent"}}'
```

JSON responses contain `data.id`. SSE clients read `recordId` from each
`state_transition` or `data.recordId` from the terminal CloudEvent. On a lost
connection, use `GET /api/v3/rebac-executions?id=...` with the same credentials.
If the ID never arrived, retry the identical payload and key. A stream's HTTP 200
means it opened. Verify the terminal status, degraded flag and decision. An error
frame or failed receipt cannot grant access. Keys are scoped by tenant. Conflicting
payloads or competing workers may return 409. Checkpoint and room records are
deleted with the organization. Treat the database as sensitive, restrict maintenance
access and monitor table growth. Checksums detect inconsistent records. They are
not tamper-proof signatures against administrators with write access.

The policy compiler limits submissions to 256 nodes, 1,024 edges and depth 32.
Batches contain up to 100 updates. Room validation checks **metadata** including
the tenant, epoch and encryption policy. This API never accepts private room keys
and does not perform messaging encryption. Contract snapshots in `contracts/`
are repository-derived and need provider conformance checks before federation.

## Compatibility

- Tracker #7 clients can submit schema v1 to the scoped API-key adapter
  `/api/v2/fmgmake/shared-authzed-spicedb-rebac-service`. It retains the older
  tenant field and error envelope. The service, checkpoint table and graph match v3.
- Existing local tuple CRUD clients use `/api/v2/fmgmake/rebac` or
  `/api/v2/fmgmake/shared-authzed-spicedb-rebac`. A legacy tuple's `zedToken`
  is an integrity tag. It cannot be used as a SpiceDB revision. These records
  never project to application memberships or to the v3 graph. Request-key receipts
  for those clients are cleaned in batches after 24 hours. Retire the aliases only
  after migrating and verifying their callers.
- MCP tools `create_rebac_execution` and `get_rebac_execution` share v3 validation
  and audit handling. Use an API key with the workflow scope (derived from workspace
  permissions) and corresponding organization access. OAuth-only workflow grants
  cannot select an organization for these tools.

## Concurrent checkpoints

Each state transition waits for PostgreSQL to commit before processing the
next step. The web store groups up to 32 pending reservations or updates
for a single organization per event loop turn. It keeps reservations
separate from updates. Every update must match the receipt ID, tenant,
idempotency key and previous checksum. Only returned rows advance. A
duplicate reservation or stale checksum fails that request. A database
error fails all callers waiting for the affected statement. No provider
call runs until the reservation and execution checkpoints succeed.

## Rollout and recovery

1. Back up PostgreSQL and the relationship datastore. Run migration drift checks
   against a disposable shadow database. Deploy schema changes before any new app
   instance. Use the normal production migration job. Verify the tenant key constraint,
   inventory classification, grants and outbox health on staging.
2. Use existing `AUTHZED_ENABLED`, `AUTHZED_ENDPOINT`, `AUTHZED_TOKEN` and the
   platform's transport security settings. Use TLS outside isolated tests. Apply
   the repository SpiceDB schema and complete the existing backfill and outbox drain.
   Keep `ENCRYPTION_KEY` stable for legacy tuple integrity. Never switch backends
   as an automatic response to an outage.
3. Remote objects use tenant-scoped IDs. Permission reads use a bounded 60-second
   cache only with a live Watch and relaxed consistency. A Watch gap invalidates
   the cache. Synchronous operations have a five-second attempt budget with up to
   three jittered retries for transient failures. Health probes use a 1.5-second
   budget. Five failures within 30 seconds open the circuit. Recheck health after
   15 seconds. Degraded remote reads deny by default. Writes fail closed. Explicit
   standalone deployments use a separate PostgreSQL graph with a 4,096-tuple cap.
   Standalone grants follow the organization and team memberships in
   `authzed/schema.zed`. A workspace team grant needs the `member` userset.
   A team without an organization cannot grant access. Local graph entries
   use structured resource and subject fields because IDs can contain
   delimiters. If you tested the earlier unpublished text format, export
   verified relationships from your source of truth and replay them into a
   fresh graph before cutover. Never reinterpret ambiguous legacy strings.
   Reconcile graph contents before a planned backend change.
4. Canary with two organizations. Test grant, denial, revoke, provider interruption
   and replay. Monitor response codes, stale in-progress rows, circuit state, Watch
   health, outbox age and memory. For an interrupted write, reconcile its graph
   state and recorded revision before retrying under any new key. Never delete an
   in-progress reservation to force replay.
5. To roll back, drain writes and return to the previous app image. Keep the
   additive tables and backups. Quarantine unresolved receipts, reconcile external
   effects, and resume only after verifying a read from both tenants. Never drop a
   live checkpoint or weaken the encryption policy during recovery.

## Verification

```sh
pnpm --filter @formbricks/database check:migration-drift
pnpm --dir apps/web test app/api/v2/fmgmake app/api/v3/rebac-executions modules/fmgmake/f01 modules/rebac modules/api/v2/fmgmake lib/authzed/revision
pnpm --dir apps/web test:integration modules/fmgmake/f01 modules/rebac
pnpm exec playwright test apps/web/playwright/rebac-executions.spec.ts --project=chromium --workers=1
```

Run the browser test against an isolated migrated application with the projection
worker active. Run the control-operation microbenchmark on an idle worker. It
uses a local evaluator and an in-memory store. Measure the deployed service
separately with real credentials, PostgreSQL, SpiceDB and representative tenant
traffic before making a per-pod throughput claim.
