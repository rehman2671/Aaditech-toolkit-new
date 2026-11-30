# AadiTech — cumulative local completion MC-LOCAL-01/02/03/04

**Status:** Local source implementation, component-level verification. Not applied to the full repository, not published or production-accepted. Exact base `bca2b9d864d77edca5216d29928b5d6d6cb85272` (PR #124). Base-only CI #1049 passed 3,759 tests across 152 files with 71.49% statement coverage; MSI jobs were skipped. No remote Git writes or CI reruns were performed for this package. This archive is a cumulative changeset, not a complete repository checkout.

## MC-LOCAL-04 — hardware, disk and Windows update observations

- Replace the hostname-keyed Fleet panel with paginated device-ID/tenant-bound historical inventory. A single parameterized query chooses the latest record of each of four collector kinds (`hardware`, `diskhealth`, `updatecompliance`, `health`) by server receipt time and event ID; it never merges different devices sharing a hostname or reads NULL-owned legacy events. Revoked credentials suppress evidence. Historical reports are not current-credential-bound or independently attested. Pool replacement or loss of readiness rejects a result; test-only offline fixtures remain explicitly separate. Offset paging may shift under concurrent device changes.
- Implement a normalized allowlisted hardware projection (CPU model, core/thread counts, RAM, GPU, OS/version, BIOS version, disk model/capacity, bounded battery evidence). Collector now preserves unknown RAM instead of fabricated zero, counts cores across CPUs, limits returned strings and disk entries, preserves real zero battery charge, and calculates wear only from matching single-battery capacity observations with valid range. Legacy battery capacity pairs are not treated as verified. Raw BIOS and disk serial numbers are deliberately not collected in the new collector or returned by the new API pending a privacy-reviewed asset identity access policy; original asset inventory requirements remain open. This is an implementation decision, not approval to remove an original requirement. Historical stored data is not deleted or globally redacted.
- Normalize disk free space, health observations, SMART-positive evidence, CPU/RAM/uptime, temperature, reboot-positive evidence and stopped automatic service counts. A missing/negative legacy SMART or reboot flag is not independent evidence of health/no reboot. Legacy disk and health collectors are unchanged; no claim of complete measurement coverage.
- Implement bounded Windows QFE (`Get-HotFix`) installed-KB observations and a Windows Update Agent offline local-catalog search for noninstalled, nonhidden software updates. Limit installed KBs and returned pending KB IDs to 40; enumerate at most 100 pending updates for KB metadata. Report query outcomes separately; update count is number of updates, not number of unique KBs. Unknown, unsupported, partial and legacy data remain unknown. QFE may omit installed packages and the local cached catalog may be stale or incomplete; query success does not establish full patch compliance. No online search, download, installation, service configuration, elevated execution, reboot or automatic patch rollout is added. Actual maintenance/approval and installed postcheck requirements remain open. WUA/CIM execution is untested on Windows.
- Add `GET /api/v1/fleet/evidence` and `GET /api/v1/fleet/evidence/export`, with bounded page size 1–50, nonnegative offset up to 1,000,000, no-store and fail-closed errors. Export uses the existing formula-safe CSV encoder and is explicitly page-scoped; the local handler tests use a fixture encoder rather than executing the whole server. No raw serial/key data are included in the normalized projection. Separate recent-check-in indicator is based on server-received last-seen time, not a device health verdict. Fleet portal escapes fields and offers previous/next and authenticated same-origin CSV downloads; Patch page links to observed evidence while retaining approval metadata. License detail remains in the admin-only software view. Generic event and device report JSON suppress payloads of the recognized `licenses` and `license_info` kinds, including legacy key-bearing records; this does not scrub stored records or guarantee unrelated arbitrary event kinds are secret-free.
- Preserve all previous three local packages and original IDs/edges. Five existing documentation files receive cumulative evidence notes; no parent status, owner decision or production acceptance is advanced.

## Executed verification

- Previous 280 Node and 12 real Python SQLite queue checks rerun (292). New 106 Node tests include 6 real SQLite executions of the exact fleet evidence SQL, normalized evidence, query validation, API adapters, payload restriction, recent check-in and VM portal rendering.
- **386 Node + 12 Python SQLite = 398 checks passed, zero failed.** Logs `mc04-cumulative-node-results.txt` and `mc04-cumulative-queue-results.txt`. Nine new source anchors checked unique against pinned GitHub files, and two collector original blob IDs fetched. `apply.mjs` passed Node syntax checks. Actual full-repository transform has not run; script checks exact baseline and source hashes and syntax before writing. PowerShell, Express integration, actual MySQL, browser and physical Windows/installer acceptance were not executed. SQLite does not prove MySQL semantics, scaling or locking.
- Regression tests are not counted as independent development tasks. This increment does not achieve the requested 50–100 independent task target. No code has been pushed, merged or installed.

## Apply once to a clean exact-baseline checkout

This archive supersedes MC-LOCAL-01, MC-LOCAL-02 and MC-LOCAL-03. Do not apply it on top of those changes. Reconcile local edits without resetting work. No network, commit or push is performed by the script. It verifies HEAD and original blob hashes, validates transformed JS and portal blocks before writes, and attempts restoration after normal write failures (not crash-atomic).

```powershell
node .\aaditech-completion-code-04\apply.mjs "C:\Projects\AadiTech" --check
node .\aaditech-completion-code-04\apply.mjs "C:\Projects\AadiTech"
Set-Location "C:\Projects\AadiTech"
git diff --check
npm ci
npx vitest run --coverage
node --test tests/license-evidence-query.test.mjs tests/ticket-workflow-sql.test.mjs tests/fleet-evidence-local.test.mjs
python tests/agent-queue-completion.test.py
```

Retain prior validation reports as historical evidence. Complete real MySQL/API, PowerShell 5.1/7, Windows signed MSI and WAN-off LAN acceptance before a consolidated publish. Full patch executor, safe maintenance policy and consent, verified remediation, actual hardware/asset identity policy, remaining original multi-OS and report coverage, architecture decisions and production approvals remain outstanding.
