# AadiTech — cumulative local completion MC-LOCAL-01/02/03

**Status:** Local implementation source prepared and component-level verification passed. Not applied to the full repository, not production-accepted, not published. Exact base commit `bca2b9d864d77edca5216d29928b5d6d6cb85272` (PR #124). Base-only CI #1049 was successful with 3,759 tests, 152 files and 71.49% statements; MSI jobs skipped. No Git writes or CI reruns this turn. This is a cumulative code package, not a complete repository archive.

## MC-LOCAL-03 — local helpdesk workflow

- Implement validated title, optional enrolled hostname, severity (including legacy uppercase input), server-generated bounded ticket IDs and internal-only ticket creation. Project prefix capped at 27 characters to fit the existing 64-character ID column; no secrets or external ticket integrations. A nonempty description is explicitly rejected with `TICKET_DESCRIPTION_NOT_SUPPORTED`, rather than silently discarded; durable description/comment/history/assignment schema design and migration remain outstanding.
- Add tenant-scoped list, detail, status mutation and filtered CSV APIs. Existing canonical and legacy routes retained, including array list shape and pagination headers; new envelope supports portal navigation. `GET /api/v1/tickets/:id` and `PATCH /api/v1/tickets/:id/status` have legacy equivalents. List uses parameterized SQL count and bounded offset/limit selection; state/severity and literal keyword filtering. Count and page are separate reads and can diverge under concurrent changes. CSV is capped at 500 matching tickets and uses the existing secure CSV encoder.
- Four operator-controlled states: Open, In Progress, Resolved, Closed. Allowed transitions are explicit; status changes require expected current status, an operator or super admin, tenant and ID predicates and an internal ticket. Conditional SQL update prevents competing writes from the same observed state; it is not a revision-number fence across an ABA cycle. Legacy non-internal ticket metadata remains read-only. Human resolution status does not attest a verified remediation outcome.
- Production ticket API operations bind to the observed MySQL pool, reject unavailable or changed pools and ambiguous results, and never fall back to memory. The explicit test-only offline store shares the baseline ticket fixture array. Legacy exported DB helpers remain for compatibility but are not used by the new HTTP handlers. Creation readback and status affected-row checks are fail-closed; a lost response after a committed write is still ambiguous. Create retries are not idempotent. Existing asynchronous audit facility records successful creation/status changes, without claiming transaction-atomic or independently witnessed audit delivery.
- Portal includes search/filter, bounded navigation, state selectors, authenticated same-origin CSV download, admin-only provider controls and operator/admin-only mutation controls. No false green ticket badge or full-fleet count from a single page. Existing cloud evidence rendering preserved; its fixture updated for ticket envelope and browser context. Existing system remains local-only; provider preferences do not activate Jira/ServiceNow/Zendesk.
- Preserve MC-LOCAL-01 software evidence and agent SQLite queue work, MC-LOCAL-02 activation evidence and authorization work. See separate historical validation documents. The combined apply script appends evidence to five project tracking/roadmap documents, keeping requirement IDs/dependencies and prior CI evidence unchanged; no acceptance or owner-decision status promoted.

## Executed verification

- Previous 174 Node checks and 12 real SQLite queue tests rerun successfully (186). MC-LOCAL-03 added 101 isolated Node validation, store, and handler adapter cases plus five actual SQLite SQL rehearsal tests (106). SQLite rehearses the query logic; only the MySQL-specific `NOW(3)` clock expression is adapted to a SQLite fixture function. SQLite is not proof of MySQL semantics, locking, collation or production readiness.
- Cumulative 280 Node checks + 12 Python SQLite queue tests = 292 passed, zero failed. Logs: `mc03-cumulative-node-results.txt`, `mc03-cumulative-queue-results.txt`.
- 27 new source anchors verified unique against the pinned GitHub source (20 portal, 3 server, 2 db, 2 cloud fixture). Apply script and new JS source syntax checked. Actual full-repository transform and final browser/Express/MySQL behavior are unexecuted in this session. Four new Express/Supertest regression definitions included for execution in the full repository. No physical Windows or installer acceptance.

## Apply once to a clean exact-baseline checkout

The cumulative package supersedes MC-LOCAL-01 and MC-LOCAL-02. Apply directly to the exact baseline, not on top of those patches. The script refuses differing tracked files or existing new paths. Preserve any local changes and reconcile in a development workspace; do not reset or overwrite work to force a match. No network or Git writes are performed by the script. It verifies HEAD and original blob hashes, validates transformed JS/portal syntax before writing, and attempts restoration after a normal write failure (not crash-atomic).

```powershell
node .\aaditech-completion-code-03\apply.mjs "C:\Projects\AadiTech" --check
node .\aaditech-completion-code-03\apply.mjs "C:\Projects\AadiTech"
Set-Location "C:\Projects\AadiTech"
git diff --check
npm ci
npx vitest run --coverage
node --test tests/license-evidence-query.test.mjs tests/ticket-workflow-sql.test.mjs
python tests/agent-queue-completion.test.py
```

Run full MySQL/API, browser, PowerShell, Windows installer and LAN acceptance before publishing a consolidated milestone. Remaining architecture/owner approvals, hardware evidence, actual patch execution, remediation approval and postcheck, signed installer and production gates stay open. This package does not satisfy the 50–100 independent development task target, nor complete the whole product. No test case is counted as an independent product task.
