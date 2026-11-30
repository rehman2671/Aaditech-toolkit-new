# AadiTech — cumulative local completion MC-LOCAL-01 + MC-LOCAL-02

**Status:** Code prepared, local tests passed, repository integration and physical acceptance pending. No Git commit, push, CI trigger or remote branch/document modification. Exact base: `bca2b9d864d77edca5216d29928b5d6d6cb85272` (PR #124). Prior CI #1049 had 3,759/3,759 tests, 152 files, 71.49% statement coverage, API/MySQL, PowerShell and offline Docker jobs successful; MSI build and Windows MSI rehearsal skipped. These results are for the base, not this package.

## New product implementation

- Replace placeholder Windows/Office license data with historical SPP activation observations from the existing `licenses` collector event, with a versioned aggregate-only report schema. The revised PowerShell collector selects licensing status (no product-key fields in the projection) and emits seven bounded status counts, or explicit unavailable state. No elevated action, auto-enable, credential recovery or new installation mechanism is introduced. Existing default-disabled and separate-administrator-approval constraints are retained.
- Classify all seven SPP activation states, mixed status, empty matching product set, unavailable/partial report, malformed, absent, legacy key-only and inactive credential evidence separately. Never claim that a locally activated product is legally entitled, that the Office SPP query covers M365 subscriptions, or that a historical receipt is current activation. Legal entitlement, approved elevated acquisition, original partial-key reporting requirement and independent physical validation remain open; no original requirement is waived. New reports do not retrieve full keys or send suffixes; legacy payloads may still contain suffixes in the generic event store, which this module does not purge or globally redact.
- Read latest report through parameterized MySQL-compatible tenant/device/kind-scoped query, deterministic timestamp/ID tie-break, current credential revocation flag, explicit no-report state, pool identity and DB readiness check; no production process-memory fallback. Historical evidence is not cryptographically bound to the latest credential epoch.
- Require the existing SUPER_ADMIN role middleware on both canonical and legacy license JSON/CSV endpoints, validate scope and pagination before querying, suppress malformed or cross-tenant evidence, return no-store, fail closed on unavailable DB, cap CSV at 500 devices and use existing formula-safe CSV cells. Compatibility fields `windows_ok`, `office_ok`, and key suffixes are null (unknown/not disclosed); CSV compliance stays UNKNOWN.
- Update actual software portal with independent license pagination, activation/evidence/receipt columns, unknown and unavailable states, no false license-compliant/missing counts, consistent ADMIN/SUPER_ADMIN checks and authenticated same-origin CSV downloads for both inventory modules. Preserve original routes, original requirements and existing CSV security controls. Fix previous software CSV test fixture expectation for normalized leading whitespace.
- Retain MC-LOCAL-01 software inventory implementation, SQLite atomic batch acknowledgement, pending-event retention and bounded admission. See `MC-LOCAL-01-README.md` for original scope. Queue SQL transport size/Windows CLI behavior, full collector coverage, and license activation collection enablement remain pending. Update all five existing project tracking/roadmap documents on application, and retain the previous successful CI evidence.

## Local verification (executed)

- MC-LOCAL-01: 63 isolated Node cases and 12 SQLite queue test methods passed on rerun.
- MC-LOCAL-02: 103 isolated Node cases (normalizer, page, CSV, route-handler adapters/role wiring) and 8 real SQLite executions of the exact license selection SQL passed. SQLite is a SQL logic rehearsal, not actual MySQL verification.
- Four new Express/Supertest admin-only route tests are included in the transformed test file, not locally executed. The full source checkout and package dependencies are absent, as are PowerShell, Docker and Windows. Syntax checks and pinned source anchors are not full integration acceptance. No production acceptance promotion.

## Apply once to a clean exact-baseline checkout (no commit or push)

This ZIP is cumulative and supersedes MC-LOCAL-01; apply it directly to the exact baseline, not on top of the prior patch. If MC-LOCAL-01 is already applied, preserve your changes and reconcile in your development workspace; the script intentionally refuses changed files. Never reset/overwrite work to force a match. The script verifies HEAD and original Git blob SHA-1s, transforms in memory, checks JS and portal syntax, and refuses existing new paths before writing. A normal write failure attempts restoration; the write sequence is not crash-atomic.

```powershell
node .\aaditech-completion-code-02\apply.mjs "C:\Projects\AadiTech" --check
node .\aaditech-completion-code-02\apply.mjs "C:\Projects\AadiTech"
Set-Location "C:\Projects\AadiTech"
git diff --check
npm ci
npx vitest run --coverage
node --test tests/license-evidence-query.test.mjs
python tests/agent-queue-completion.test.py
```

Before publishing a consolidated milestone, run exact merged checkout Vitest/MySQL/API integration, Windows PowerShell collector and agent queue tests, actual CIM observation/consent verification, private LAN and MSI acceptance. Keep the original approval and signing gates. The package does not claim that 50–100 independent development tasks or full product completion have been achieved.
