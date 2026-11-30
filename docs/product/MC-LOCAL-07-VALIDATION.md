# AadiTech — cumulative local completion MC-LOCAL-01 through MC-LOCAL-07

**Status:** Local changeset implementation, pending full repository integration. Baseline: `bca2b9d864d77edca5216d29928b5d6d6cb85272` (PR #124). The last verified baseline-only CI #1049 passed 3,759 tests across 152 files, with 71.49% statement coverage; Windows MSI jobs skipped. No remote writes, new commits or CI triggers. This archive is not the full repository or a deployment artifact. Previous six packages and evidence are retained. The persistent local *changeset* directory was recovered; a complete persistent checkout with Node 24/MySQL/PowerShell remains unavailable.

## MC-LOCAL-07 — alert operations (PR-024, PR-021, PR-020)

- Added `alert-operations.js`: workspace-scoped alert queue with bounded cursor pagination (1–100 rows), search by literal hostname, rule or message, state, severity and device-ID filters; stable descending alert ID; separate workspace-wide status and active critical counts; per-alert details; bounded formula-safe CSV page export through the existing CSV utility. Counts and pages are independent SQL reads, not an atomic snapshot. Unknown status/severity remains unknown. SQL uses bound parameters and explicit tenant predicates. Historical alerts can refer to retired devices; no current device or remediation attestation is implied.
- Preserved all three existing acknowledge aliases and both resolve aliases and their JSON response contract, adding `changed` and `technical_resolution_verified:false`. Admin/operator writes only, monitoring read-only. Acknowledge only open, close open/acknowledged, already requested state is idempotent; no reopening a closed record. Tenant and prior-state predicates make writes conditional; concurrent close and acknowledge cannot reopen a resolved record. Confirm affected rows and reread current persisted state. An ambiguous write or database/pool change returns unconfirmed; read before retrying. Existing explicit offline test-mode fixture compatibility retained; production uses MySQL only. Existing asynchronous audit integration is retained for changed responses, not a transactionally atomic audit trail; a crash between transition and audit can leave a gap. Closed alert is not verified technical resolution, does not cancel outbox deliveries, and does not authorize a remote action.
- Operational portal launched from existing Alerts view, with filter controls, cursor navigation, independent workspace counters, details, authorized acknowledgement/closure, explicit close confirmation, authenticated CSV download. Admin-only notification queue status uses existing API; `DELIVERED` described as relay/destination acceptance, not end-user delivery. Old alert settings remain in place. No new alert rule semantics, maintenance suppression, duplicate incident aggregation, external notification retry command, or unsafe execution added. No schema migration introduced; existing 24-migration gate preserved.

## Verification and limitations

- Executed previous cumulative package: 586 Node checks and 12 Python/SQLite queue tests passed (598).
- Executed **59 new alert checks**: query and role validation, owned row normalization, counts, nine store cases including six real SQLite-backed cases (pagination, literal search, cross-tenant denial, state transitions, concurrent closure and acknowledgement/closure race), route adapter status and CSV cases, portal VM controls/cursor and admin notification visibility. The route CSV test injects a simple formula-escaping adapter; deployed route calls existing `csvRow`, independently tested in baseline. SQLite substitutes `NOW(3)`; actual MySQL concurrency, collation, timestamp behavior and execution plan not tested. Route adapter is not full Express testing; VM is not real browser testing.
- Final rerun: **645 Node checks + 12 Python/SQLite queue checks = 657 passed, 0 failed**. Logs: `mc07-alert-test-results.txt`, `mc07-cumulative-node-results.txt`, `mc07-cumulative-queue-results.txt`. `apply.mjs`, new module and portal source syntax checked. Four new integration anchors checked on exact pinned source (existing ack start, resolve end boundary, portal function/header); prior import inserted by cumulative transformer is checked by unique replacement. Complete source transformation, integration and Node 24 acceptance not run.
- Five tracking documents prepared with additive notes and local evidence; old IDs, dependency edges, original scope and acceptance gates unchanged. No requirement status promotion and no claimed completion percentage. 50–100 independent development task target not achieved. Tests are not development tasks. DEC-001–005, signed Windows patch executor/consent, rollback, maintenance suppression, independent remediation outcome, full reports/scheduling and physical LAN acceptance remain pending.

## Apply once to clean exact baseline (not on top of prior local package)

`apply.mjs` checks exact Git HEAD and source blob hashes before applying the entire cumulative changeset. It has no network, commit or push operation. It validates anchors and syntax and attempts restoration on normal write failure; not crash-atomic. Preserve existing work; do not reset automatically. Use repository-required Node 24.

```powershell
node .\aaditech-completion-code-07\apply.mjs "C:\Projects\AadiTech" --check
node .\aaditech-completion-code-07\apply.mjs "C:\Projects\AadiTech"
Set-Location "C:\Projects\AadiTech"
git diff --check
npm ci
npx vitest run --coverage
node --test tests/license-evidence-query.test.mjs tests/ticket-workflow-sql.test.mjs tests/fleet-evidence-local.test.mjs tests/patch-maintenance-local.test.mjs tests/health-policy-local.test.mjs tests/alert-operations-local.test.mjs
python tests/agent-queue-completion.test.py
```

All original full integration, independent reviews, deployment and physical acceptance requirements remain authoritative. Do not publish until consolidated acceptance has been exercised. Do not count the previous baseline CI as CI for this local changeset.
