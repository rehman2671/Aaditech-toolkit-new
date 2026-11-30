# AadiTech — cumulative local completion MC-LOCAL-01 through MC-LOCAL-05

**Status:** Local source implementation and component-level verification only. Not applied to the full repository, published, merged or production accepted. Exact base `bca2b9d864d77edca5216d29928b5d6d6cb85272` (PR #124). Base-only CI #1049 previously passed 3,759 tests in 152 files, statement coverage 71.49%; MSI jobs skipped. No remote writes or CI triggers performed for this package. This archive is a cumulative changeset, not a complete repository checkout.

## MC-LOCAL-05 — durable patch maintenance planning

- Five authenticated API handlers under `/api/v1/patch-maintenance/plans`: list (bounded keyset pagination), detail, draft creation, review and cancellation. All responses use `Cache-Control: no-store`. Scope derives from existing verified workspace principal; canonical tenant IDs and positive integer user IDs, operator/admin creation and cancellation, administrator-only review by a different user from creator, monitoring read-only. JSON mutation shape and content type validated; no caller-provided tenant, deployment state or execution permission accepted. Existing route authentication still requires full Express integration verification.
- Exact device/tenant joins select the latest `updatecompliance` event by server receipt and ID. Only nonrevoked device, sanitized event, matching owner, successful reported local catalog search, named pending KB, and server receipt age between 0 and 24 hours admit creation or review. This is **historical reported evidence**, not proof of current credential generation, catalog freshness, current endpoint state or legal/compliance status. Evidence can change after read; review has no execution authority.
- Draft creation with UUID request ID, exact payload/creator replay, conflicts on changed requests, duplicate-key recovery, and durable state read on retry after ambiguous write ACK. Review/cancellation use monotonic revision compare-and-set, separate administrator review, append action history, reject stale revisions and invalid/terminal transitions, and support exact last-action retry. Clock and window guard use database UTC time, including SQL guard at insert/review; proposed window 15 minutes–8 hours within 90 days, a conservative implementation default pending owner approval. Derived upcoming/active/expired state never triggers work. No overlapping-plan or fleet scheduling policy is implemented yet.
- Plan record and action history stored in a single isolated JSON record in existing `system_settings`, keyed `tenant:<uuid>:patch-maintenance:v1:<request-uuid>`; no migration or change to the 24-migration bound-runtime gate. This is a deliberate schema compatibility decision, not an approved permanent large-fleet storage design. No migration has been added. Verify real MySQL JSON comparisons/date parsing, collation, privileges, backup/restore, retention, query scaling, pool lifecycle and installation identity binding before release. No cryptographically immutable audit or database-enforced independent actor history is claimed. All executed SQL write paths use per-record insert or guarded CAS, not legacy setting upsert. No deployed in-memory fallback.
- Portal entry point on patch screen; device/KB, UTC window and history display, local-time input, role-aware controls, review/cancel, cursor pagination and exact in-session draft retry. Draft is discarded when principal/workspace changes; browser reload loses retry state. UI and API always distinguish planning from authorization/installation. Legacy patch summary/approval behavior retained (metadata only); no Windows installation executor, scheduled dispatch, signing, consent, rollback, reboot, post-install verification or external ITSM integration is enabled. Those dependencies and DEC-005 remain open.

## Executed verification

- Prior MC-LOCAL-01–04 checks rerun: 386 Node plus 12 Python SQLite tests, 398 passes.
- New MC-LOCAL-05: **102 Node tests passed** (including 18 tests named real SQLite covering the MySQL-dialect-adapted SQL lifecycle, contention, tenant isolation, evidence, lost ACK, clock guards and records; plus role/validation, route adapters and VM portal checks). SQLite test adapter substitutes MySQL date and JSON functions; not a live MySQL test. The full Express runtime and browser/Windows tests have not run.
- **488 Node + 12 Python SQLite = 500 local checks passed, zero failed.** Logs `mc05-patch-test-results.txt`, `mc05-cumulative-node-results.txt`, `mc05-cumulative-queue-results.txt`. Five unique new source anchors confirmed against the pinned GitHub server and portal; bootstrap user shape and patch view navigation checked. `apply.mjs` syntax checked. Prior exact baseline CI is separate from these unmerged changes. Full-repository transform not executed; hash and anchor validation runs on a clean real checkout. No acceptance status changed. No 50–100 independent development task claim; tests are separate.
- Five existing tracking documents receive additive evidence notes preserving all parent IDs, edges, original requirements, unresolved decisions and historic results; older four local validation reports are retained. Remote files are unchanged.

## Apply once to a clean exact-baseline checkout

This archive supersedes MC-LOCAL-01/02/03/04. Do not apply it on top of those changes. Reconcile local edits without resetting work. The script verifies HEAD and original blob hashes, validates transformed JS and portal blocks before writes, and attempts restoration on normal write failures (not crash-atomic). It performs no Git commit, push or network request.

```powershell
node .\aaditech-completion-code-05\apply.mjs "C:\Projects\AadiTech" --check
node .\aaditech-completion-code-05\apply.mjs "C:\Projects\AadiTech"
Set-Location "C:\Projects\AadiTech"
git diff --check
npm ci
npx vitest run --coverage
node --test tests/license-evidence-query.test.mjs tests/ticket-workflow-sql.test.mjs tests/fleet-evidence-local.test.mjs tests/patch-maintenance-local.test.mjs
python tests/agent-queue-completion.test.py
```

Retain historical validation reports. Before publishing, verify the exact applied source and full MySQL/API, PowerShell 5.1/7, signed MSI and WAN-off LAN acceptance. Next dependency is approved patch execution architecture: signed per-device command and maintenance/consent enforcement, overlapping-window policy, actual Windows Update execution and independent postcondition, with reboot/rollback controls. No reviewed plan confers that permission. Owner decisions, original full-scope multi-OS, remediation, installer and report requirements remain open.
