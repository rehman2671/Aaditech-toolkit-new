# AadiTech — local completion implementation MC-LOCAL-01

**Status:** Source changes prepared, isolated Node and SQLite tests passed; full checkout application, repository integration, PowerShell/Windows and live MySQL acceptance not executed in this environment. No remote writes, Git commits, pushes or CI triggers. Production acceptance remains false.

Baseline: `bca2b9d864d77edca5216d29928b5d6d6cb85272` (`batch/mass-01-portal-regression-20261126`, PR 124). The prior exact-head CI run 45720939861 reported 3,759 passing tests, 71.49% statement coverage, API/PowerShell/offline Docker successes and skipped MSI jobs. These results do not verify this implementation.

## Implementation

- Replace installed-software inference from process rows with latest tenant/device-scoped `software` collector event. Strict report identity, sanitation, shape, count, and receipt time checks. Unknown version/publisher stay null. The server receipt is historical evidence, not proof of current installation, fresh collection, or credential rotation lineage.
- Add bounded search/pagination and deterministic latest receipt selection; scope both canonical and legacy routes, reject invalid query and DB failure, suppress revoked/ambiguous device states. CSV uses existing formula-safe serializer and adds evidence state and receipt columns. Limit export to 500 devices and 16 MiB, reject oversized output rather than silently truncate. Portal labels page counts, report status, unknown fields, receipt time, and previous/next controls. Offset pagination is not snapshot-consistent when devices change.
- Preserve queue durability: SQLite trigger updates retained event rows atomically with the batch ACK, validates saved ID array, and accepts old partially acknowledged/pruned rows (server ACK had to be validated first by existing code). The agent checks exactly one affected batch. Pruning only removes delivered rows, reserves room for new samples, and never evicts pending rows. Conditional SQLite insertion bounds new admissions across workers; full queue defers new collection. Detailed collector failures remain in local logs. Old oversized pending queues drain without data deletion; source acquisition is best-effort and no guarantee is made that data not admitted to a full queue can be reconstructed.
- Existing requirement IDs, dependency edges, acceptance flags and historical regression register remain intact. Three project tracking files receive explicit local-only evidence on application. No owner ADR or release decision is made by this package. License attestation, collector coverage/truncation, agent credential rotation binding and full multi-OS parity remain open.

## Apply to an existing checkout (no network or push)

Requires Node.js 22 and Git; extract the ZIP. Use an exact baseline checkout (never reset or overwrite local edits to force a match). `apply.mjs` checks Git HEAD and Git blob SHA-1s for every existing file to modify and refuses unknown source. CRLF checkouts are supported. All transformations are staged in memory before writing; transformed JavaScript and the software portal script are syntax-checked before the checkout is modified. New paths must not exist. A normal write error attempts restoration; it is not a crash-atomic filesystem transaction.

```powershell
node .\aaditech-completion-code\apply.mjs "C:\Projects\AadiTech" --check
node .\aaditech-completion-code\apply.mjs "C:\Projects\AadiTech"
Set-Location "C:\Projects\AadiTech"
git diff --check
npm ci
npx vitest run --coverage
python tests/agent-queue-completion.test.py
```

The application adds `software-inventory.js`, `tests/unit/software-inventory-completion.test.js`, `tests/agent-queue-completion.test.py`, and this document under `docs/product`, and changes `db.js`, `server.js`, `Enterprise/portal/index.html`, `Enterprise/agent/Agent-Collect.ps1`, `tests/unit/export-route-security.test.js`, `DELIVERY-TRACKER.json`, `DELIVERY-ROADMAP.md`, and `MASS-IMPLEMENTATION-REGRESSION-REGISTER.json`. It does not publish anything.

## Executed local checks

```
node --test tests/software-inventory.test.mjs
python tests/agent-queue.test.py
```

63 Node tests passed, including handler adapter tests (not real Express/Supertest); 12 SQLite test methods passed, including invalid-ID subcases, statement rollback, reopen after uncommitted ACK, replay, legacy recovery, pruning, and two-connection capacity. The SQL tests use disposable local SQLite files and the exact trigger included in this package. They do not execute the Windows PowerShell wrapper. The full original checkout and installed package dependencies were unavailable. `apply.mjs` syntax was checked; it has not run against the full repository. Before any milestone push, run exact merged checkout tests, production-like MySQL query validation, existing Windows PowerShell/agent queue tests (including actual sqlite3 CLI and trigger support), MSI/upgrade tests and relevant portal acceptance. Confirm output truncation, device report coverage and tenancy boundaries with real evidence. Keep the previous CI baseline and every existing acceptance gate until independently verified.
