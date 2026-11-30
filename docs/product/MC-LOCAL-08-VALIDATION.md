# AadiTech — cumulative local completion MC-LOCAL-01 through MC-LOCAL-08

**Status:** Cumulative source changeset; pending full repository integration. Exact baseline `bca2b9d864d77edca5216d29928b5d6d6cb85272` (PR #124). Previously verified baseline-only CI #1049: 3,759 tests / 152 files, 71.49% statement coverage, Windows MSI jobs skipped. No remote writes, new commits or CI triggers in this iteration. This archive is not the complete repository, signed installer or deployment artifact. Recovered previous persistent changeset and retained all seven prior packages' evidence.

## MC-LOCAL-08 — asset inventory and desired assignment (PR-020, PR-021)

- Administrative asset profiles keyed by current tenant and exact device ID, with optional asset tag, site, department, owner label, assigned user label, normalized tags, one group and device-specific desired policy override. User labels are operator-entered metadata, not verified employee accounts or access-control principals. Asset tags are not globally unique identifiers. No lifecycle transition, credential reissue or destructive action is enabled.
- Current enrolled-device rows joined to profile records; tenant-scoped hostname/asset-tag literal search, site/department/group/tag filters, cursor pagination, details, and formula-safe CSV export for the requested page via baseline `csvRow`. No raw device credential fields returned. Lists and catalog reference reads are not transactional snapshots. Group membership is recorded in the profile, not the old `member_count` field. No claim of authoritative group-wide counts.
- Desired policy resolution: device override takes precedence over group reference. Missing references are explicitly unresolved; neither assignment nor creation is a policy rollout. No organization-default policy, effective-date/versioned policy catalog, agent configuration transport, maintenance suppression or endpoint acknowledgement implemented. Group and policy catalog creation uses separate validated admin-only endpoints, persistent tenant-owned existing tables, and confirms insertion and readback. Existing legacy routes remain unchanged. Catalog creation duplicate ID returns conflict; not an idempotent creation receipt. Portal catalog shows first 50 records, API supports cursor pages. No group/policy deletion or editing introduced.
- Assignment changes use revision compare-and-set and request ID, with full bounded history snapshots, actor and server receipt timestamps in existing `system_settings` row. Most recent identical retry returns current record; conflicting or older request IDs reject. 100 revisions maximum per device; refuses further mutation instead of erasing history. Hash-based keys remain within 128 characters. Retention/privacy governance, archive, asset transfer/re-enrollment generation semantics, reference mutation locking and migration to indexed relational membership remain unresolved. Existing asynchronous audit integration is supplemental, not a transactionally immutable audit. The profile history is mutable by database administrators and is not tamper-proof.
- Existing portal Groups view now presents actual assignments and filters, read-only views for monitoring/operator, administrator editor and group/policy forms, history and authenticated page CSV. No fabricated active auto-update indicator. Catalog and assignment roles are workspace-scoped; finer permissions and owner approval remain pending. No new database migrations; existing exact 24-migration gate retained.

## Local verification

- Prior package rerun: 645 Node checks and 12 Python SQLite queue tests passed (657).
- New module: **67 Node checks passed**, including 11 actual SQLite-backed store cases (pagination, filtering, tenant ownership, group inheritance, device override, unassignment, revision CAS/races, stale references, persisted corruption and catalog creation), query/role validation, route adapter and VM portal cases. SQLite emulates MySQL `SHA2`, `CONCAT`, `JSON_UNQUOTE`, `JSON_CONTAINS` and `NOW(3)`; MySQL dialect, collation, execution plans and lock behavior not validated. Route adapter is not Express integration; VM is not browser acceptance.
- Final rerun: **712 Node checks + 12 Python SQLite queue tests = 724 passed, 0 failed**. See `mc08-asset-test-results.txt`, `mc08-cumulative-node-results.txt`, `mc08-cumulative-queue-results.txt`. Source module, portal and apply script syntax checked. Three direct source anchors verified on pinned repository (group view start/end, route registration). Full cumulative transform against exact checkout not executed; previous source modules and apply instructions remain intact.
- Five existing tracking documents receive additive updates through `apply.mjs`; previous seven validation reports retained. No owner decision, requirement status, acceptance gate or production readiness promoted. 50–100 independent development tasks target not achieved; tests are not tasks. Full persistent checkout, required Node 24, real MySQL, Express, PowerShell, browser, Windows/MSI and LAN acceptance remain blockers. DEC-001–005 unresolved. No repository source or remote documentation modified.

## Apply once to clean exact baseline (not on top of a prior package)

The cumulative transformer checks exact HEAD and source blob hashes, checks anchors and syntax, and attempts restoration on normal write failures (not crash-atomic). No network, commit or push operation. Do not reset existing work automatically. Use repository-required Node 24.

```powershell
node .\aaditech-completion-code-08\apply.mjs "C:\Projects\AadiTech" --check
node .\aaditech-completion-code-08\apply.mjs "C:\Projects\AadiTech"
Set-Location "C:\Projects\AadiTech"
git diff --check
npm ci
npx vitest run --coverage
node --test tests/license-evidence-query.test.mjs tests/ticket-workflow-sql.test.mjs tests/fleet-evidence-local.test.mjs tests/patch-maintenance-local.test.mjs tests/health-policy-local.test.mjs tests/alert-operations-local.test.mjs tests/asset-registry-local.test.mjs
python tests/agent-queue-completion.test.py
```

Do not publish until consolidated verification, original acceptance criteria, owner decisions and appropriate real deployment rehearsals pass. Previous baseline CI is not CI for these local modifications.
