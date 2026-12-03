# AadiTech — Source of Truth

Version 1.14 · 1 December 2026 · Reconciled planning baseline; production acceptance pending.

## 1. Purpose and authority

Build an intranet-first platform that monitors system, software and hardware health, detects actionable precursors, explains problems using evidence, and performs policy-authorized troubleshooting and repairs with independent verification. Administrators must manage software allowlists and remotely install/uninstall approved software. A successful command is an attempt; a healthy post-check is evidence of recovery.

This is the canonical entry point for implementation planning. The [implementation roadmap](roadmap/IMPLEMENTATION-ROADMAP.md) supplies ordering and exit gates; the [requirement register](roadmap/REQUIREMENTS.csv) supplies traceability. Neither a roadmap row nor a test fixture grants production acceptance.

The [reconciliation audit](roadmap/RECONCILIATION-AUDIT.md) records conflicts and corrections. The [legacy crosswalk](roadmap/LEGACY-CROSSWALK.json) maps all 50 parent tracker entries, 158 troubleshooting tasks, 268 original source lines and five directive anchors without promoting historical states. These are separate coverage levels, not additive completed-feature counts. REQUIREMENTS.csv contains 97 high-level rows, not 97 atomic accepted requirements.

First-slice decomposition and new targeted test results: [R0 foundation handoff](roadmap/R0-FOUNDATION-HANDOFF.md), including 38 atomic foundation contracts and three Windows/Linux-reference validation defects fixed with targeted Windows and Linux tests. New observations supplement the historical test counts below; they do not replace them with a green claim.

Preserve the original [product requirements](product/PRODUCT-REQUIREMENTS.md), [34-section crosswalk](product/ORIGINAL-REQUIREMENTS-TRACEABILITY.md), [lossless source register](product/ORIGINAL-REQUIREMENTS-LINE-REGISTER.json), [26-case troubleshooting catalog](product/TROUBLESHOOTING-AUTOHEALING.md), and [fresh-server requirements](deployment/FRESH-SERVER-REQUIREMENTS.md). Existing FE/PR/TR trackers remain detailed historical evidence; their old completion labels must be reassessed against this baseline before release. No requirement is waived by a new phase name.

Inputs: owner requests in this chat; `Enterprise_Platform_Source_of_Truth_v0.3.docx` (EOP-SOT-001, proposed revision dated 29 November 2026); reviewed fresh-server source snapshot. The DOCX's separate Go heartbeat proof of concept is not evidence that this repository implements that architecture. Reference-product screenshots show desired workflows, not proof of their backend operation or permission to copy their code.

Precedence: explicit owner decisions > preserved approved requirements > this consolidated plan > implementation details. Conflicting proposals remain in the [decision register](roadmap/DECISIONS.md). Record an explicit decision before changing an architecture lock, deleting scope, weakening policy or migrating a live installation.

## 2. Current reality and evidence limits

| Area | Observed foundation | Remaining obligation |
|---|---|---|
| Server | Node 24, Express, MySQL 8; migrations and scoped APIs | Go/PostgreSQL staged migration selected by owner (DEC-001B); implementation/design acceptance pending |
| Endpoint | PowerShell worker, packaged EXE, scheduled NETWORK SERVICE lab task | Native signed service; blocked-PowerShell compatibility; full lifecycle and OS matrix |
| Identity/ingest | Enrollment, per-device credentials, queue and durable batch acknowledgment | Rotation/revocation/replay, resource bounds and physical outage/lifecycle acceptance |
| Inventory | Windows hardware/software, disks, KB and posture collectors | Field accuracy, provenance/freshness, rich telemetry, identity reconciliation and other OS parity |
| Operations UI | Fleet/incident/alert/report views and measured-data improvements | Coherent drilldowns, complete workflows, accessibility and fresh-host authenticated acceptance |
| Software | Inventory/allowlist and reviewed operator-assisted MSI job/recovery contracts | Signed package factory and unattended typed install/uninstall executor; physical lifecycle acceptance |
| Diagnostics | Existing alerts, incident records, bounded local AI summary/fallback | Boot/crash evidence model, deterministic RCA, structured dossiers, cohort/dependency correlation |
| Prevention | OLS trend advisory with minimum sample/freshness checks | Adaptive baselines, chronological validation, uncertainty and false-alert/lead-time acceptance |
| Repair | Command/job foundations; software post-check fixtures | General typed repair executor, approval/rollback and verified recovery; automatic repair not implemented |
| AI | Optional bounded local model call and evidence-summary fallback | Tenant-scoped retrieval, verified incident memory, evaluated factuality; no direct privileged model execution |
| Enterprise | Some RBAC, audit, outbox and isolated reliability tests | Federation/MFA, role granularity, external delivery, independent security, load/HA and restored backups |

Primary implementation anchors: `../operations-center.js`, `../Enterprise/portal/operations-center.js`, `../Enterprise/agent/Agent-Collect.ps1`, `../tests/software-deployment.node.test.mjs`, `../tests/software-deployment-recovery.node.test.mjs`. Paths identify source to inspect, not claims of complete behavior.

Historical separate runs included 4,039 Vitest checks, 669 Node checks, 232 isolated HTTP checks, 86 focused software checks, 68 Windows MSI fixtures and 14 SQLite checks. These are differently scoped snapshots, must not be summed as a current-branch acceptance run, and do not prove a signed physical installation or production readiness. The previous lab uploaded real telemetry after startup/module-policy/SQLite fixes; that does not accept a new server.

## 3. Product boundaries

Self-hosted LAN operation is the default. WAN loss must not disable enrollment, local telemetry, diagnostics, local reports or authorized local actions. Public/cloud synchronization and external integrations are opt-in. One primary persistent agent per endpoint; bounded helpers are allowed with documented privileges and custody. Windows first is a proposed delivery sequence; Linux and original macOS obligations remain tracked until an explicit scope decision.

The v0.3 proposal specifies no mandatory paid subscription for the self-hosted core; infrastructure, operations, signing, optional feeds and support may cost money. Distribution/licensing requires an owner decision. Software-license compliance is a separate feature: discover installation evidence, reconcile authorized entitlements and report unknowns; installed software alone proves neither entitlement nor violation. Optional site relays require store-and-forward, per-site quotas and authorized connectivity.

No full EDR/AV replacement, unauthorized discovery, unrestricted shell, silent privileged changes, or claims of universal vulnerability coverage. An initial release does not grant autonomous production remediation. Policy-authorized low-risk automation and approval-required actions are separate requirements, using the preserved D0–D3 model. Hardware damage and data-loss risks escalate to people.

## 4. Complete capability contract

Every capability below has a row in REQUIREMENTS.csv. Original PR-001–027 and OR-01–34 are also retained there, so the new document cannot hide older obligations.

| ID | Required outcome |
|---|---|
| FR-01 | Signed primary service package; install/start/restart/upgrade/rollback/uninstall; no domain-policy bypass |
| FR-02 | Installation/tenant/device identity; authenticated enrollment, heartbeat, sleep-aware offline state, credential lifecycle |
| FR-03 | Real OS/hardware/software, CPU/RAM/disk/network/service/process telemetry with configurable intervals/history and unknown states |
| FR-04 | Stable unified assets, external IDs, ownership/lifecycle, explicit identity conflict review; never merge by IP alone |
| FR-05 | Authorized bounded software discovery, component versions, provenance, SBOM and supported ecosystem matrix |
| FR-06 | Normalized advisory findings, feed freshness, CVSS/KEV/exposure/criticality reasoning, verified remediation lifecycle |
| FR-07 | Scoped usable NOC UI, alerts, ownership, maintenance, deduplication, incidents and audited drilldowns |
| FR-08 | Provider-aware reliability/security events, FIM and AD/DNS/IIS/database profiles with explicit coverage |
| FR-09 | Authorized SNMPv3/syslog/hypervisor/API site collectors; disconnected integrations clearly labelled |
| FR-10 | Deterministic explainable correlation first; evidence-assisted local AI and incident memory later |
| FR-11 | Typed least-privilege repair catalog, policy/approval/expiry, idempotency, rollback and independent post-check |
| FR-12 | Boot/crash/restart and change timelines; preserve time gaps, missing sources and contradictory evidence |
| FR-13 | Automatic diagnostic cases and evidence dossiers with ranked hypotheses, blast radius and safe verification |
| FR-14 | Adaptive baselines/anomalies and evaluated forecasts with horizon, uncertainty, freshness and actionable lead time |
| FR-15 | Driver/KB/software/config cohort regression, unaffected controls and dependency grouping; correlation distinguished from cause |
| FR-16 | Local AI with scoped retrieval, redaction, verified-resolution memory, evidence citations and deterministic fallback |
| FR-17 | Case lifecycle, ticket/email links, bounded read-only diagnostic jobs, recovery/reopen and evidence exports |
| FR-18 | Opt-in privacy-safe DEX: boot/login, crashes/hangs/responsiveness and supported OS coverage |
| FR-19 | Versioned diagnostic rules, evidence contracts, test fixtures, signed/integrity-controlled updates and rollback |
| FR-20 | Engineering and manager reports, actionable routing, acknowledgment, escalation and recovery notifications |
| NFR-01 | Tenant/site isolation, normal TLS, protected secrets, secure updates, audit and no arbitrary execution |
| NFR-02 | Bounded durable buffer, retry/jitter, quotas, crash recovery, backpressure and idempotent acknowledgment |
| NFR-03 | Offline core, controlled signed package/feed imports, stale/corrupt rejection and disclosed limitations |
| NFR-04 | Measured resource/scale/availability/backup/restore targets and platform observability |
| OWN-01 | Software allowlist/deny policy and approved remote install/uninstall with independent inventory verification |
| OWN-02 | Completely fresh deployment: new identities/secrets/storage; zero old/sample devices before enrollment, exactly one new authorized endpoint afterward |
| OWN-03 | Clear operations navigation and real-data drilldowns, replacing mixed/incomplete information presentation |
| OWN-04 | Preserve all original requirements, 26 support cases, health scoring, rich history, signed package factory and multi-OS scope |
| OWN-05 | Agent core remains functional when domain policy blocks PowerShell; distinguish execution policy from AppLocker/WDAC application control |

Software ecosystems require separately verified coverage: OS packages, Python, PHP/Composer, Node, JVM, .NET, Go, containers and WordPress. Compiled assets without trustworthy provenance remain unknown. Feed failure must never close findings. Finding states include discovered/validated/assigned/planned/fixed-pending-verification/closed, with reasoned expiring accepted-risk/false-positive exceptions.

## 5. Evidence and diagnosis contracts

Record installation/tenant/asset/device identity, event/batch ID, source provider and record ID, collection and receipt UTC times, boot/session ID, schema/rule version, freshness and capability limitations. Derive tenant from authenticated credentials. Acknowledge only durable committed input; preserve bounded partial errors and duplicate semantics. Version compatibility before changing existing `/api/v1/agent/*` routes to proposed `/agent/v1/*` contracts.

Maintain versioned OpenAPI and machine-readable agent schemas, a server/agent compatibility matrix, backward-compatible additions within a major version, migration/deprecation policy and contract tests. Handle clock skew and ordering explicitly; collection time is not receipt time. Legacy documentation proposing generic signed MSI and tenant-aware package factories must converge on a non-secret generic binary plus separately scoped short-lived enrollment/profile delivery, or an explicitly approved equivalent: never embed a permanent token or signing key.

Windows collection uses native event APIs/bookmarks, System/Application providers, WER metadata, bugcheck, WHEA, service/storage/thermal evidence and KB/driver/config changes. Linux uses boot IDs, journal, panic/OOM/systemd and package changes. Log-clear and collection gaps are facts. Event 41/6008 indicates an unclean restart, not a proven root cause. Match provider as well as event ID; distinguish planned restart, bugcheck, power-loss hypothesis and unknown. Never force a crash to collect evidence.

Each dossier contains identity, timing, impact/recurrence, linked source evidence, primary and alternative hypotheses, contrary evidence, confidence rationale, unknowns, affected scope, safe next steps, owner, recovery predicate, revision and rule/model provenance. Never turn an LLM score into a calibrated probability or present an unsupported definitive cause.

Lifecycle: signal → correlate/deduplicate → case → preliminary dossier → bounded enrichment → triage → authorized action → independent recovery observation → close or reopen. Proposed pre/post incident ring is 30 minutes before and 10 after, subject to privacy/storage approval. Raw memory dumps remain local by default and require a separate authorized workflow. Proposed read-only job defaults: one concurrent job/device, 30 seconds and 1 MiB metadata; record exceptions before implementation.

Initial rule backlog: REL-001 restart, REL-002 recurrent unplanned restart (proposed >=2/24h excluding maintenance), REL-003 crash/hang, REL-004 storage health, PRE-001 capacity, PRE-002 memory growth, FLEET-001 regression, DEP-001 dependency, DEX-001 boot/login, SEC-001 advisory exposure. Every rule specifies OS/build, required collectors, trigger/clear/hysteresis, minimum evidence, stale/missing behavior, alternatives, contraindications, severity/dedup, safe jobs, tests, reviewer and version rollback. Rules are data/contracts, never arbitrary code.

## 6. Architecture and security constraints

Current Node/MySQL and proposed Go/PostgreSQL are distinct states. Owner selected DEC-001B on 1 December 2026: staged Go/PostgreSQL migration, recorded in [the ADR](architecture/ADR-DEC-001-GO-POSTGRESQL.md). Proposed native Go agent, modular-monolith API/ingest workers, VictoriaMetrics, optional OpenSearch, NATS JetStream and Keycloak are decision candidates, not mandatory dependencies already adopted. Define contracts first and migrate incrementally only after the relevant decision. Keep ingest independent of model/queue/feed failures. Kubernetes is not a pilot prerequisite. Optional Zabbix/Wazuh/OpenTelemetry bridges need measured parity and declared deployment requirements.

Separate enrollment PKI, agent trust, admin authentication and update signing. Per-device protected keys, short-lived credentials/rotation/revocation, replay protection, rate/size limits, signed policy expiry/anti-rollback and protected update manifests are required. Outbound endpoint connections only by default. Tenant scope applies to DB, queues, caches, indexes, exports and AI retrieval. Isolate parsing/scanning workers; defend paths, symlinks and SSRF. No secrets in command lines, exports, logs or model context.

Privacy requires minimization, role access, retention, opt-in DEX and employee notice. Exclude keystrokes, screenshots, personal content and productivity surveillance. Validate prompt injection and cross-tenant retrieval; model output cannot authorize jobs. Maintain SBOM/license records and independent security review before production.

Proposed policy defaults, pending resource/privacy acceptance: heartbeat 30s/offline 90s plus sleep grace; metrics 60s; process metadata 5m without command arguments; software delta 6h; hardware/patch 24h; CVE daily and on inventory/feed change; bounded security events; signed policy refresh 5m. Add jitter, battery/I/O safeguards and an encrypted quota-bound spool. Idle agent RAM 20–50 MiB and average CPU <1% are evaluation targets, not measurements; heavy collectors need separate budgets.

## 7. Release and operational gates

Lab: reproducible isolated fresh install, no carried-over data, declared unsigned/policy limitations, real telemetry and retained redacted evidence. Pilot: signed service/packages, supported policy/OS matrix, durable identity/offline behavior, usable scoped UI, scanner coverage and recovery tests. Production: all release-scoped requirements accepted, physical install/upgrade/uninstall/rollback, independent security, delivery/privacy/license approval, load/soak and restored backups. Open mandatory scope prevents a claim of complete platform delivery even if a narrower pilot is accepted.

An **intelligent production** label additionally requires FR-12–20 and their diagnostic tests; deterministic fallback does not waive those capabilities. A single-enterprise pilot is distinct from separately certified multi-tenant production, even though isolation is designed and tested from day one. Operational runbooks must cover enrollment failures, offline agents, stale feeds, queue overload, gateway failover, restore, key compromise and emergency release rollback.

Proposed scale profiles are 100 lab, 1,000 first production, 10,000 enterprise; 100,000 is future research, not a launch promise. At 100 samples/device/minute, 10,000 devices generate about 16,667 samples/s. Size logs from measured bytes, indexing/replica overhead and retention. Proposed enterprise checks: p95 critical ingest <=10s, dashboard <=2s, 3x burst, 72h soak, RPO 15m/RTO 60m. Pilot case/dossier targets <60s/<2m apply only after evidence ingestion. Metrics/log retention 90d and audit 365d require owner/privacy approval.

Monitor ingest lag, queue depth, worker errors, feed freshness, certificate expiry, storage, DB and delivery failures. Test encrypted isolated backup and restore before release; migration failures need recovery plans. Canary signed releases, halt conditions and rollback are required. Do not reboot or change host policy as a documentation step.

## 8. Change control and definition of done

Before each slice: select requirement IDs, atomize multi-part source lines into independently testable child IDs, read linked legacy contracts, record dependencies/decisions, define observable acceptance and a rollback. Register child requirements before coding; preserve source-line IDs and do not count a heading as atomic coverage.

After each slice: record exact commit, environment/OS/policy, tests and commands, actual versus fixture evidence, failures/unknowns, acceptance reviewer/date and rollback. Update the register, roadmap and affected original trackers in the same change. Use statuses PLANNED, PARTIAL, IMPLEMENTED_UNACCEPTED, ACCEPTED, BLOCKED or DEFERRED_OWNER_DECISION. ACCEPTED requires retained evidence for the specified environment; a green unit suite is insufficient. Never silently mark an optional connector operational.

For every release, reconcile all rows including deferred ones, review negative/security cases and independent physical acceptance. Keep bug severity, owner, reproduction and verification linked to requirement IDs. No issue may disappear by renaming a milestone. Scope/architecture decisions need owner/date/rationale, affected IDs, compatibility and migration consequences. This baseline documents planned coverage; it does not claim every historical source sentence has already been atomized or every branch audited.

## 9. Selected migration direction

The [Go/PostgreSQL migration plan](architecture/GO-POSTGRESQL-MIGRATION-PLAN.md) defines G0–G6, compatibility and rollback. [Static route inventory](architecture/GO-MIGRATION-STATIC-ROUTES.csv) and [schema/source inventory](architecture/GO-MIGRATION-INVENTORY.json) are discovery aids, not complete contract coverage. Fresh target defaults to no old-data import. Native agent, topology, OS/phasing, ancillary engines and cutover acceptance are separate decisions.

G1 progress, 1 December 2026: [Go foundation](../backend/README.md) implements loopback health/config and explicit empty PostgreSQL identity/schema initialization. [Results](architecture/G1-FOUNDATION-RESULTS.json) record race-enabled real-PostgreSQL tests and cross-builds. This does not implement enrollment, telemetry parity, native agent or production deployment. Node/MySQL remains the active platform.

G1 runtime-role follow-up: readiness now additionally requires the [restricted foundation role](../backend/database/postgresql/RUNTIME-ROLE.md). Real PostgreSQL tests verify denied writes, initialization fencing and privilege drift; health response contract is tracked separately from legacy API parity. Production role provisioning, TLS/custody and service/deployment acceptance remain open.

### G1 TLS evidence update — 1 December 2026

The isolated Go foundation now verifies PostgreSQL TLS using system roots or an independently digest-pinned private CA bundle, with TLS 1.2 minimum and driver fallbacks removed. Real disposable PostgreSQL positive/negative tests passed; [G1 evidence](architecture/G1-FOUNDATION-RESULTS.json) records exact scope and source digests. This does not accept production PKI, secret/file custody, Windows service startup, G2 APIs or platform parity. Live Node/MySQL is unchanged.

### G1 bounded migration recovery — 1 December 2026

Initialization and verification now enforce internal deadlines; transaction-local lock/statement limits bound initialization waits, and cancelled operations use independently bounded rollback cleanup. Real PostgreSQL contention, mid-DDL failure/atomic rollback/retry and unknown-version refusal passed. [G1 evidence](architecture/G1-FOUNDATION-RESULTS.json) records this narrow recovery contract; protected secret storage, actual backup/restore, crash/disk/commit-uncertainty drills, future migrations and production acceptance remain pending.

### G1 foundation restore rehearsal — 1 December 2026

Actual PostgreSQL 16 dump/restore of only the version-1 foundation schema passed in isolated temporary databases, preserving same-install identity and journal metadata. Wrong identity, tampered journal and truncated archive were refused; the metadata-only CLI was tested separately. [Rehearsal scope](../backend/database/postgresql/RESTORE-REHEARSAL.md) and [G1 results](architecture/G1-FOUNDATION-RESULTS.json) preserve limits. Full-platform encrypted backup, role/ACL recovery, archive admission, RPO/RTO, protected secret custody and production acceptance remain pending. No old installation data is imported for fresh deployment.

### G1 private configuration — 1 December 2026

Linux private-file input now enforces strict configuration, service-UID/private-mode custody, no-symlink descriptor traversal, single-link regular files and bounded reads. Root/non-root isolated tests pass. [Contract and limitations](../backend/PRIVATE-CONFIGURATION.md) separate access-controlled plaintext from pending encryption, Windows ACL, rotation and service/launcher acceptance. Three DB integration suites were not rerun for this focused offline slice; prior results remain historical. No source requirement is accepted or removed.

### G1 native Windows configuration custody — 1 December 2026

Windows private-file input now uses native handles and protected-DACL/current-account ownership checks, with reparse/hardlink/public-grant/null-DACL rejection and concurrent-writer refusal/retry. Native Windows tests passed on disposable current-account fixtures; Linux regression/race and both platform vet/build pass. [Custody contract](../backend/PRIVATE-CONFIGURATION.md) records strict path/ACL limits and test context. This supersedes the earlier Windows-file-mode unsupported boundary, without claiming encryption, a production provisioner or service-account acceptance. DB suites were explicitly skipped in these focused runs.

### G1 combined private-file/database evidence — 1 December 2026

Private operator/runtime inputs are now tested together with real verified TLS, restricted readiness, incorrect credentials/identity/CA and privilege-loss recovery. An initial negative-password test exposed loopback trust in the fixture; a fresh explicit-SCRAM fixture passed the unchanged assertion and all 73 foundation parent/subtest events without skips, including migration and actual restore. [Scope and reproduction](../backend/database/postgresql/PRIVATE-CONFIG-INTEGRATION.md) separate latest Linux integration from Windows unit/ACL coverage and pending Windows DB/service acceptance. This is validation of existing boundaries, not new product API acceptance.

### G1 native Windows database integration — 1 December 2026

Windows private configuration → real SCRAM/TLS PostgreSQL → initialization/verification/restricted readiness and negative/recovery checks now pass, alongside native ACL and migration regression. Latest Windows run has 62 overlapping parent/subtest pass events, zero failures and two explicit fixture skips: absent host restore tools and unavailable CA-file symlink privilege. Linux TLS negatives remain fully exercised. [Evidence scope](../backend/database/postgresql/PRIVATE-CONFIG-INTEGRATION.md) records localhost-only isolation, both TMP/TEMP harness correction, skipped coverage and remaining service/encryption/release obligations. No policy bypass or production acceptance follows.

### CLI lifecycle follow-up — 1 December 2026

Fixed premature listening logs and dependency closure during HTTP drain. Focused Linux race/native Windows tests cover bind refusal, drain waiting and timeout closure. G1 remains partial and unaccepted; actual child-process/DB startup, OS signal delivery and service shutdown acceptance remain pending. See the backend README and machine-readable foundation results.

### Actual CLI process follow-up — 1 December 2026

A fresh isolated Linux PostgreSQL SCRAM/TLS fixture now exercises private-file CLI initialization, runtime HTTP readiness, permission-loss/recovery and actual SIGTERM clean exit/listener closure. Broader foundation run: 74 parent/subtest pass events, zero failures, one explicit restore-fixture skip. This supplements prior restore evidence; Windows process/service lifecycle and production acceptance remain pending.

### Native Windows CLI process follow-up — 1 December 2026

Actual Windows diagnostic CLI now passes private-ACL initialization, identity refusal, restricted runtime HTTP, occupied-port refusal, and permission-loss/recovery on an isolated PostgreSQL SCRAM/TLS fixture. Cleanup force-stops only its owned child and checks listener closure; this is not graceful Windows service shutdown. Linux real SIGTERM regression also passes. These are current interactive-account lab results, not installer, service-account or production acceptance.

### Active request drain — 4 December 2026

Linux actual CLI fault rehearsal passed: observed PostgreSQL lock wait, independent liveness, bounded readiness failure/recovery and SIGTERM drain of the in-flight request. Test-only expired TLS certificates were regenerated; live portal certificates unchanged. Windows fault runtime/service and production acceptance remain pending.
