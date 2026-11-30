# AadiTech — cumulative local completion MC-LOCAL-01 through MC-LOCAL-10

**Status:** Local source changeset, not a verified release. Pinned to exact commit `bca2b9d864d77edca5216d29928b5d6d6cb85272` (PR #124). Previous exact-head CI evidence (3,759 tests / 152 files, 71.49% statement coverage; MSI jobs skipped) remains historical evidence and does not cover this changeset. No Git write, commit, push or CI trigger in this increment. This is not a complete checkout or installer.

## MC-LOCAL-10 — recurring workspace reports (PR-021; SRC1-L197)

- Daily and weekly recurring report materialization using the existing 13 report types and their actual tenant-scoped source stores. The schedule starts due immediately, then advances from its original cadence in fixed UTC 24-hour or seven-day increments; missed intervals are coalesced rather than replayed. The requested first page (up to ten devices/records per source page) or specified history range is captured, not a consistent complete-fleet snapshot. Invalid or oversized outputs fail instead of silently truncating.
- Schedule creation, idempotent request replay/readback after lost acknowledgement, pause/resume/removal, tenant-scoped list, authenticated JSON/CSV/XLSX/PDF downloads of the stored latest successful snapshot. Current workspace SUPER_ADMIN only. Existing live users, active tenant and approved secondary memberships are rechecked at generation, publication and download. Other admins may see schedule metadata and stop/remove an orphan but cannot read another owner's saved filters or artifact, or resume their schedule. Role loss blocks access and suspends a due job. A permission change may race an in-flight report query; publication has an additional check, and access is rechecked on download, not a transactionally immutable authorization snapshot.
- One schedule per report type per tenant (13 maximum). Existing `system_settings` persistence avoids changes to the immutable 24-migration gate. Revision and server-issued generation compare-and-set fences protect mutations and stale delete/recreate requests. Five-minute lease with DB-clock expiry protects publication; stale workers cannot overwrite a newer revision. A worker may perform duplicate read-only computation after a lease expires; only the current valid lease can publish. Fifteen-minute retry delay; a failed refresh retains the prior unexpired successful snapshot. No external transmission or privileged endpoint action.
- Latest snapshot only, capped at 512 KiB normalized JSON, seven-day access expiry (physical cleanup is eventual during worker scans; downtime and backups are not covered). Pause drops the saved report; removal requires pause/suspension. Revision fences also protect pause during computation. Fixed caps and retention are implementation choices pending data-governance review, not approved enterprise policy. No permanent archive, per-run audit ledger, delivery recipients, email/webhook or guaranteed exact execution deadline.
- Server worker scans at most ten schedule keys per minute, one per replica with CAS/lease arbitration. Runs only in actual non-test server startup. Stops polling and drains its active computation during the existing runtime shutdown boundary. Scheduling is explicitly opted into by a workspace admin creating a schedule; there is no default generated report. Large-fleet throughput, distributed timing, real MySQL locking and outage recovery acceptance remain pending. No changes to signed patch/remediation execution, asset lifecycle or remote agent configuration in this increment because their authorization and physical endpoint dependencies remain unresolved.
- Reports portal includes scheduled report creation using existing filters, refresh, pause/resume/remove, current state and last outcome, next due time, owner-only snapshot downloads. Existing on-demand report view, route aliases and prior source modules are preserved. Existing asynchronous audit integration logs schedule mutations/downloads; background run outcome is in the durable schedule record, not an independently durable audit receipt.

## Executed local verification

- 43 new Node checks passed, including actual SQLite-backed schedule persistence and authorization, independent tenant scope, one lease under concurrent calls, pause while in flight, expiration/takeover, stale generation fencing, role revocation during generation, retry, lost insert acknowledgement, worker shutdown, actual default report store asset projection, and portal rendering. SQLite adapts MySQL JSON and clock syntax. No real MySQL, Express or browser test is claimed.
- Full cumulative local rerun: **809 Node checks + 12 Python/SQLite queue checks + 4 independent format reader checks = 825 passed, 0 failed.** Includes all previous local regression tests; not the 3,759-test full repository suite. See `mc10-schedule-test-results.txt`, `mc10-cumulative-node-results.txt`, `mc10-cumulative-queue-results.txt`, `mc10-format-readback-results.txt`. Three pinned server startup/registration/shutdown anchors verified unique; new identifiers do not collide with baseline server. Source, portal and transformer syntax checked. Full repository transformation not executed.
- Prior source and regression files preserved. Previous README archived as `MC-LOCAL-09-README.md`. Five tracking documents receive additive MC-LOCAL-10 evidence through the transformer, retaining original requirement states, IDs, dependencies and acceptance gates. Remote tracking documents not modified. 50–100 independent development tasks target not achieved; regression tests are not product tasks.

## Blockers / release gate

Direct GitHub hostname lookup remains unavailable, no complete local checkout, Node 22 rather than required Node 24, no MySQL/Docker/PowerShell/Windows/MSI or real browser acceptance. DEC-001–005 and actual signed privileged execution remain unresolved. Actual device lifecycle transitions, remote policy configuration, report external delivery and retention/privacy acceptance remain pending. Do not claim the project is complete or publish a release based on isolated tests. The cumulative implementation should now be applied and tested in a complete persistent development workspace before more independent modules are added; the local source staging folder is not a persistent full-repo checkout.

## Apply once to clean exact baseline (not over a prior package)

The transformer verifies exact HEAD and pinned file hashes before writes, checks unique anchors and syntax, attempts restoration on normal write failures (not crash-atomic). No Git push or network actions. Do not reset existing user work. Use required Node 24. Run all previously documented regression commands plus the new scheduler tests:

```powershell
node .\aaditech-completion-code-10\apply.mjs "C:\Projects\AadiTech" --check
node .\aaditech-completion-code-10\apply.mjs "C:\Projects\AadiTech"
Set-Location "C:\Projects\AadiTech"
git diff --check
npm ci
npx vitest run --coverage
node --test tests/license-evidence-query.test.mjs tests/ticket-workflow-sql.test.mjs tests/fleet-evidence-local.test.mjs tests/patch-maintenance-local.test.mjs tests/health-policy-local.test.mjs tests/alert-operations-local.test.mjs tests/asset-registry-local.test.mjs tests/report-center-local.test.mjs tests/report-schedules-local.test.mjs
python tests/agent-queue-completion.test.py
python tests/report-center-format-readback.py
```

For real MySQL/Express/browser/Windows, reproduce the repository's existing acceptance scripts and exercise multi-replica scheduling, lease expiry/restart, current role revocation, retention during downtime and shutdown. External delivery must not be enabled merely because these local checks pass.


## MC10 integrated workspace verification

MC10-INTEGRATION — Exact pinned archive tree reconstructed by restoring LF in five archive-converted batch/command files; original integration tool applied 49 files; corrected one standalone test fixture reference; 809 Node (267 Vitest-import-adapted), 12 queue and 4 independent format tests passed on Node 22.16.0; full Node 24 dependency installation, Vitest, MySQL/Express, browser, Windows and signed MSI gates remain blocked. No new product task or acceptance promotion, no Git push. See `docs/product/MC10-INTEGRATED-WORKSPACE.md`.
