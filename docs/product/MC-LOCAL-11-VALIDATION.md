# MC-LOCAL-11 — Integrated helpdesk context and notes

**Status:** Implemented in the complete MC10 source workspace; component-level local verification passed. No GitHub push, CI trigger, production signing, deployment, acceptance promotion, or owner decision. This is a local candidate, not an approved release. The baseline archive corresponds to pinned commit `bca2b9d864d77edca5216d29928b5d6d6cb85272` (original raw tree `f42e371fa291be8a393db934899be48e58d96390`); MC10 was already integrated on top. MC11 uses that integrated workspace, not a new disconnected overlay.

## Functional scope and accounting

Two distinct previously recorded development deliverables from `MC-LOCAL-03-VALIDATION.md` are implemented; backend, migration, route and portal work are parts of these deliverables, not separately counted tasks.

1. **Durable ticket descriptions.** New forward migration `025_ticket_description.sql` adds nullable `tickets.description`. Existing rows preserve unknown context as NULL. Create accepts up to 4,000 UTF-16 code units, normalizes CRLF/CR, allows multiline text and tabs, rejects invalid control characters, and confirms the persisted value on readback. Detail responses include the field only for normalized SUPER_ADMIN/OPERATOR; ordinary ticket list and CSV projections do not select or expose it. Legacy noninternal tickets remain read-only with no internal description disclosed. Portal submits the optional description and obtains private context on demand. This is text, not executable markup.
2. **Durable technician notes.** `026_ticket_notes.sql` adds a tenant/ticket/note-ID keyed table with author ID, timestamp and foreign key to the ticket. Scoped INSERT SELECT admits internal tickets only; joined reads retain tenant/ticket predicates. A client-generated UUID v4 is an idempotency key within the ticket: retrying the same normalized text and actor returns the existing note; conflicting reuse returns 409. A different tenant/ticket can use the same UUID without revealing existence in another tenant. SUPER_ADMIN/OPERATOR-only create/read routes, bounded pagination (maximum 50 notes per page), explicit 404/409/503 responses, and successful-create metadata-only audit are implemented. No note edit/delete route, external synchronization, remediation execution, or proof of resolution. The portal fetches details on demand, renders text with DOM textContent, paginates notes and retains the pending request ID/text during an ambiguous response within the open panel. Closing/reloading the panel loses that client-side retry state; durable idempotency still works for the same supplied UUID. Offset paging is not a transactionally consistent snapshot while new notes are appended.

### Dependency and migration decisions

- The two migrations are additive; all 24 existing migration bytes remain identical. Updated exact signed-release manifest count, initialization/read-only admission, unsigned bundle generation, test-mode migration listing and repository fixture expectations to 26. No migration gate was disabled or relaxed to accept an arbitrary manifest length. `database/mysql/schema.sql` remains the historical standalone schema reference; use the supported ordered migrations, not manual schema import followed by replay. No MySQL server or existing deployment was modified. Actual upgrade, fresh install, failure/recovery and backup/restore still require real MySQL evidence. DDL failure is not automatically rolled back.
- Preserve existing role normalization and persisted workspace membership checks; this change does not add new roles or permissions. Notes and descriptions are internal support data: avoid secrets; retention, deletion/erasure, independent audit custody and privacy review remain pending. Audit is not transaction-atomic; create retries for a whole ticket are still not idempotent. Assignment, complete status-transition history and ABA-proof transition revision remain outstanding.
- No change to the original DOCX, RTM, owner decisions DEC-001–005, stack/runtime policy, acceptance gate thresholds, or generated Git-index metadata. The archive has no authentic Git history. No feature expansion beyond recorded ticket context gaps. Do not use the local source candidate as a production release.

## Fresh execution evidence

| Check | Actual result |
|---|---|
| Integrated native Node tests | 568/568 (542 existing + 26 MC11) |
| Three completion suites with temporary `vitest` import replaced by `node:test` | 267/267 |
| Python/SQLite agent queue | 12/12 |
| Independent report-format readback | 4/4 |
| Chromium DOM component fixture | 3/3 |
| Total fresh checks | 854/854 |
| Portal inline JavaScript and changed JavaScript syntax | PASS |
| Original migrations 001–024 compared byte-for-byte | PASS |
| `npm ci --offline --no-audit --no-fund` | BLOCKED: ENOTCACHED `zod@4.6.7`; Node 22.16.0 violates required Node 24 |
| npm registry DNS | BLOCKED in this environment |

The 26 new native checks include the populated SQLite description ALTER, dialect-adapted notes DDL and execution of the actual tenant-scoped application SQL, validation, retry collision and pagination behavior, role middleware wiring and redacted detail, migration history planning, and fixture-only unsigned OCI packaging plus an externally generated disposable Ed25519 signature and staged admission of 26 exact migration files. SQLite is not proof of MySQL 8 locking, DDL or collation semantics. The new Express/Supertest test definition has not run. Chromium initial navigation attempts were blocked by browser administrator policy; final three tests use the actual portal functions extracted into an about:blank DOM fixture with stubbed storage/fetch and a fixture UUID if needed, not the live API or network. Initial failure logs are retained separately. Do not count tests as development work. Historical evidence retained in the companion archive `regression-evidence/`; current logs in `regression-evidence/mc11/`.

## Remaining acceptance blockers and next action

- Provide a persistent real Git checkout at the verified base (or reconcile any newer work) and a Node 24 runtime with the exact locked npm packages accessible. Apply the cumulative patch only after `git apply --check`, run `npm ci`, `npm run lint`, `npm test`, native component tests and both Python regression suites. For optional Chromium fixture, install Python Playwright and provide local Chromium; this fixture cannot replace real portal acceptance.
- Run actual Express/Supertest, MySQL 8 fresh and populated 24-to-26 migration/upgrade, concurrent note retries, DB recovery, signed release packaging and application startup, browser access and multi-tenant behavior; prove backup/restore and reviewed retention. Existing real MySQL, Windows, PowerShell, signed MSI, WAN-disconnected LAN/Hostinger acceptance and independent owner decisions remain blocked.
- 50–100 independent-task target not achieved: only two new development deliverables, no regression-count inflation. Do not continue to create unverified schema/feature batches merely to raise counts. Complete the executable environment and resolve DEC-001–005 before broad stack/parity/privileged feature work. No production readiness claim.
