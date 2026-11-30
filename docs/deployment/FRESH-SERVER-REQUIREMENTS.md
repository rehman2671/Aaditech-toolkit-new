# Fresh-server requirements and regression register

This is an additive owner requirement. Existing product/original requirements remain applicable. Status is a handoff for fresh deployment, not certification or a promise that deployment cannot encounter new host-specific issues.

## Data isolation: mandatory acceptance

- New installation UUID, workspace, admin, DB credentials, signing/session/bootstrap secrets and endpoint credentials. No reused setup-complete flag or database binding.
- No copied `.env`, `.local-lab`, `.local-tools`, `node_modules`, build staging, private certificates, runtime JSON, dumps, SQLite databases, delivery queues, logs, previous task backups or downloaded MSI artifacts.
- Do not use NODE_ENV=test, demo fallback, prefilled admin passwords, sample fleet or test fixture data in deployment.
- Historical SQL contains sample devices 1/2/3, demo accounts and factory workspace/policy rows. Follow reviewed fresh-schema seed validation/removal, not an unconditional DELETE against an existing database. Schema migration history must remain verifiable.
- Before setup: zero business/device rows. After setup: only the newly created administrator/workspace and intentional configuration. Before agent enrollment: zero devices. After one enrollment: exactly one new device with a fresh credential. Save tenant-scoped counts and provenance without tokens.
- Existing containers, tasks, programs, databases and certificates on the new machine are not ours to delete. A collision must be reported or isolated with new names.

## Platform and endpoint architecture

- Core purpose: system/software/hardware health monitoring, proactive warnings/capacity forecasting, troubleshooting, measured recovery, software allowlisting and controlled remote install/uninstall.
- Current shipped agent is PowerShell/PS2EXE-based and uses PowerShell modules/child processes. EXE packaging does not remove that dependency. Process RemoteSigned does not override domain Group Policy. AppLocker/WDAC and Constrained Language Mode require explicit compatibility testing.
- Target requirement: signed native Windows service with PowerShell-independent core collection, enrollment, heartbeat, durable queue and constrained software/repair execution. PowerShell must be optional and subject to enterprise policy. Native binaries still require company application-control approval.
- Do not present the native service, unattended remote MSI broker or automatic repair executor as implemented. Existing software execution is operator-assisted with a local Administrator. Existing remediation API explicitly reports NOT_IMPLEMENTED. Do not replace these gates with arbitrary remote scripts, auto-elevation or policy bypass.
- Signed MSI install/upgrade/rollback/uninstall, failure recovery, application smoke tests and reboot persistence need a disposable Windows acceptance target. Unsigned diagnostic MSI is a local-lab artifact, not a release.

## Troubleshooting lessons that must become setup checks

| Previously encountered issue | Required behavior and acceptance |
|---|---|
| Broken legacy scheduled task pointed to missing x86 executable | Inspect action, account, binary existence and architecture before installation. Preserve and back up conflicting task; never silently replace an unrelated task. Verify installed x64 action and binary hash. |
| Endpoint/token registry override masked new config | Detect registry precedence and report it before enrollment; replacement requires explicit authorized migration. Never print tokens. |
| EXE returned zero without running a collection cycle | Verify actual startup path and module locations; capture redacted startup errors. Exit zero/task Ready alone is not successful monitoring. |
| Scripts disabled under service account | Preflight effective policy for the real account and imports; report domain restrictions. Do not globally weaken policy or treat process policy as a domain-policy override. |
| SQLite JSON was corrupted by command-line quoting | Preserve stdin-based SQLite execution, durable snapshots/event queue and exact batch ACK validation. Exercise JSON with spaces/quotes and interrupted delivery. |
| Battery/missed-start/72-hour scheduled-task settings stopped continuity | If current task-based lab agent is used, verify battery allowance, missed-run handling, delayed boot trigger and worker duration. Native service startup/recovery is the target; actual reboot test remains required. |
| OS detection was incorrect | Use measured endpoint OS/architecture; preserve corrected collector and test actual target OS. |
| Historical samples looked like fresh health | Require active device credentials and fresh agent-reported evidence. Inactive/imported/stale/unknown records must be labelled and excluded from fresh fleet totals. |
| Local backend/proxy stopped | Verify persistent DB plus HTTP/HTTPS health and startup ownership. Existing Start-Local-Lab.ps1 is manual local-lab startup, not production service management. |
| Invalid JSON/oversized payloads caused wrong errors | Retain explicit 400/413/415 input handling and CSP; do not disable protections for UI tests. |
| Local AI timeout | Bounded local-model requests, explicit evidence-only fallback, measured facts separated from unverified advice. One answer is not model quality/load acceptance. |

## Software lifecycle invariants

- Immutable package identity, product code, MSI digest and signer digest; trusted signed self-contained per-machine MSI only. Verify staged copy. No arbitrary UninstallString or shell command execution.
- One device/current credential per job; admin approval, expiry, cancellation, retirement, tenant scope, revisions and one-time online execution claim must remain enforced. Lost claim response never authorizes another execution.
- Check product state, installer presence and pending reboot before staging/claim and again after claim. Unknown/untyped observations block execution. These checks do not lock Windows Installer.
- Durable receipt survives transport failure. Retry transmits receipt only, never reruns MSI. ACK must match job/receipt hashes, typed duplicate flag and outcome-derived status. Reviewed statuses require duplicate=true.
- Exit 3010 requires REBOOT_REQUIRED; 1641 requires INDETERMINATE and a later observed boot before closure. Zero exit alone is not success. Timeout/unknown state stays uncertain.
- Failed jobs retain product hold and count toward the pending limit. UI exposes recovery post-check. Fresh known endpoint evidence and admin acknowledgement close review; original failure receipt/code remain intact. Closure never attests application success or re-executes the job.
- Recovery evidence expires after five minutes, cannot precede installer result and must be the latest matching observation/revision. Credential rotation fences claim, receipt, post-check and admin review. Duplicate submissions remain idempotent, including after review/timeline truncation.
- Read SOFTWARE-DEPLOYMENT-LOCAL-LAB.md and preserve the actual executor/route fixtures.

## Product and UI acceptance

- Device detail: measured CPU/RAM, disk volumes, software publisher/version, installed KB evidence and honest unknown states for SMART/pending-update gaps.
- Software inventory/search/allowlist and role boundaries; installed software must be linked to a reporting enrolled endpoint.
- Incidents: lifecycle, assignment, timeline, scoped roles and explicit repair-verification status. Historical command failures remain visible.
- Capacity: selectable host/metric/horizon, sample count/model fit, insufficient-data states; no fabricated disk-failure probability or network measurements.
- Infrastructure/connectors: registered versus enrolled distinctions; unconfigured network/database/cloud/Kubernetes/APM discovery must remain explicit.
- Reports: browser CSV/XLSX/PDF/JSON download and readback, formula injection protection, tenant scope, pagination/coverage disclosure, large/unicode layout checks.
- Desktop/mobile navigation, empty/error/loading states, keyboard/dialog behavior and role-specific mutations. A rendered button is not an accepted endpoint action.
- Alert transport: actual SMTP/webhook delivery and recipient policy, independent of UI configuration being saved.

## Required tests on the new installation

1. Source/dependency integrity and secrets/state exclusion; fresh database identity and zero-row evidence before setup.
2. Setup, admin sign-in, role isolation, TLS under real agent account, exact one-device enrollment and duplicate enrollment behavior.
3. Fresh telemetry/inventory/heartbeat, offline durable queue replay, process restart and host reboot recovery.
4. Software policy, signed MSI lifecycle, failed/timeout/reboot recovery, credential rotation, idempotency, no unauthorized commands and application smoke tests.
5. Controlled repair fault and independent before/after measurements with rollback. Leave unimplemented until an approved constrained executor exists.
6. UI workflow tests, report readback/render, actual notification transports, LAN/multi-host endurance, restore of an encrypted backup into an isolated recovery target and production-relevant load.

Prior-machine evidence only: full Vitest 4039 tests/158 files; historical Node workflows 669; latest focused software Node 86; isolated HTTP/MySQL 232; PowerShell MSI fixture/read-only 68. These were different scoped runs, not one simultaneous full-suite run. No physical signed MSI acceptance, native-agent acceptance or production-ready claim follows from those counts. Re-run appropriate checks on this checkout and the new host; never manufacture a green result.

## Agent completion report

Record branch/commit, host and domain policy, dependency versions, new installation/workspace identity (no secrets), count evidence, executed commands, passed/failed/not-run tests, retained artifact paths, service ownership/startup, recovery plan and concrete outstanding requirements. Do not state that everything is complete while native-agent, signed release, remote actions or independent repair verification are still absent.

## Go/PostgreSQL target: authentication preflight lesson

The G1 combined integration found that a disposable PostgreSQL image could retain loopback TCP trust rules even with POSTGRES_PASSWORD set. Future target preflight must inspect the effective authentication profile and prove that correct scoped credentials connect while wrong credentials fail. Never infer authentication from an environment variable or password-bearing URL. The tested fixture explicitly initializes host rules with SCRAM; production pg_hba, service-account custody and TLS/PKI policy still require review. No automatic edit to an existing host authentication policy is authorized by this note. [Combined rehearsal](../../backend/database/postgresql/PRIVATE-CONFIG-INTEGRATION.md) records the failed fixture, correction and zero-skipped Linux regression.

Native Windows test harnesses must set both TMP and TEMP to the approved disposable directory and restore their previous values. A missing symlink-creation privilege is a fixture limitation to record, not permission to enable Developer Mode, alter Group Policy or relax validation. A private localhost database port may support isolated host testing only after verifying its binding; remove only the verified fixture container/network afterward. Windows host restore requires matching PostgreSQL tools and separate acceptance.
