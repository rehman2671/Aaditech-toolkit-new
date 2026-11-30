# Implementation roadmap

Baseline 1.2 · 1 December 2026. Read [Source of Truth](../SOURCE_OF_TRUTH.md) first. Phase IDs R0–R8 replace no legacy M/FE/PR/TR obligation. Dates and estimates require the chosen architecture, staffing and measured pilot throughput; no unsupported production-ready date is promised.

`source_priority` preserves the v0.3 priority; `priority` is the consolidated proposed delivery urgency. In particular FR-11 and FR-16 are source P3, NFR-03/04 are source P2. Moving controlled software work earlier reflects owner goals and remains a proposed sequence, not a source amendment. Phase order is a dependency plan; P0 release gates run continuously and are not nine sequential priority levels. Source T-01–T-18 and roadmap T01–T18 are aliases for the same tests, not duplicate suites. G-D gate IDs are unchanged.

## Ordered delivery slices

| Phase | Priority / dependencies | Concrete deliverables | Exit gate |
|---|---|---|---|
| R0 — Baseline and fresh foundation | P0; first | Reconcile original + v0.3 + owner scope; atomize requirements per slice; resolve stack/OS decisions; fresh installer/preflight contracts, unique identities, zero-seed bootstrap, TLS, rollback and UI truth labels | New isolated server starts with zero old/sample rows; one new authorized endpoint; normal TLS; setup/backup/restore failures visible. Architecture decisions recorded before dependent migration |
| R1 — Native secure agent | P0; R0 contracts, SOT-D01/D06 | Native signed Windows service; no PowerShell core; identity/enroll/heartbeat; service restart, upgrade/uninstall/rollback; protected credentials; durable bounded queue; policy versioning; package factory trust/enrollment profiles | Physical supported OS and PowerShell-blocked domain tests; signed package trust; normal application-control allowlisting; offline/crash/replay/revocation and update recovery pass. No policy bypass |
| R2 — Trustworthy observation | P1; R1 | Accurate inventory/asset reconciliation, rich metrics/history, health score, provider-aware boot/crash/change evidence, privacy-safe process data, software components/SBOM and capability/freshness schema | Collector values cross-checked against OS; gaps/unsupported fields explicit; duplicate/out-of-order events safe; asset conflict review; privacy/resource budgets accepted |
| R3 — Deterministic diagnosis and usable operations | P1; R2 | Versioned rule registry; restart/crash/storage rules; correlated case/dossier; incident ownership; coherent fleet→device→evidence→case UI; engineer/manager reports; local routing and recovery lifecycle | Restart fixtures distinguish symptom from cause; alternatives/unknowns visible; each claim links evidence; real authenticated UI workflows and notification acknowledgment tested |
| R4 — Controlled software and repair | P1; R1–R3, SOT-D04 | Allowlist enforcement; signed package factory completion; typed install/uninstall/update; 26 support cases mapped to observe/policy/approval/human-only; least-privilege action broker; independent post-check, rollback, reboot hold, reopen | Actual approved signed software lifecycle on disposable physical endpoint; duplicate/retry/expiry/rotation negative cases; no ACK-as-success; failed/uncertain jobs held; no arbitrary shell |
| R5 — Prevention and fleet intelligence | P2; R2–R3; privacy/evaluation decisions | DEX opt-in; adaptive baselines, maintenance/cold-start/hysteresis; driver/KB/config cohort comparisons, unaffected controls, dependency grouping; validated capacity forecasts | Chronological labelled evaluation versus static baseline, per-case precision/recall/lead time/false alerts; uncertainty/calibration and missing-data behavior accepted; no fabricated prediction confidence |
| R6 — Vulnerability and ecosystem reach | P1 vulnerability slice starts after R2; P2 integrations after R3 | Component/advisory normalization; coverage by ecosystem; CVSS/KEV/exposure/criticality; rescan closure; feed offline/freshness; AD/DNS/IIS/DB/FIM profiles; SNMPv3/syslog/hypervisor connectors; ITSM and scheduled reports | Known-vulnerable/fixed/unknown fixtures by supported ecosystem; feed outage cannot close findings; authorized discovery only; configured delivery tested; disconnected states honest |
| R7 — Evidence-assisted local AI | P2; R3 verified evidence, R5 evaluation, SOT-D08 | Scoped retrieval/vendor runbooks; reviewed verified-resolution memory; structured evidence-cited outputs; safe read-only copilot and deterministic fallback | Offline/model timeout doesn't block ingest/critical alerts; hallucination, injection, cross-scope/privacy tests pass; model cannot authorize or execute repairs |
| R8 — Production acceptance and parity | P0 release gate, work continuous; R0–R7 release scope | OS parity roadmap, signed release rings, federation/MFA/RBAC, tamper-evident audit, offline bundles, platform observability, HA/load/soak, encrypted restore, independent security/license/privacy review | Exact-commit supported-host install/upgrade/uninstall/rollback and end-to-end acceptance; approved scale/resources/RPO/RTO measured; no unresolved release blocker; owner accepts explicit remaining product scope |

R6 security work need not wait for R5 or R4 completion once its R2 contracts are accepted. Security, UI usability, migrations, observability and negative tests run throughout. Native agent and deterministic evidence come before an advanced chatbot. Production approval is separate from a narrower lab/pilot milestone.

## Mapping the v0.3 slices

The next paragraph maps **v0.3 M identifiers only**. Existing repository M0–M7 use different meanings. Their exact mapping, including M3 air-gapped multi-device acceptance and M4 troubleshooting, is in [LEGACY-CROSSWALK.json](LEGACY-CROSSWALK.json). Do not merge work by unqualified M number. New work uses R phase IDs and namespaced source references.

M0 → R0; M1 → R0/R1; M2 → R2/R3; M3 → R6 vulnerability; M4 → R5/R6/R8; M5 → R7 plus R4 governed remediation; M6 → R8. Diagnostic D0 → R2, D1 → R3, D2 → R5, D3 → R3/R4/R6, D4 → R7, D5 → R5/R8. These mappings preserve the document's content without creating competing phase numbering.

## Test and release trace

| Test ID | Required scenario | Phase |
|---|---|---|
| T01 | Install/enroll/service restart/upgrade/uninstall and certificate rejection | R1/R8 |
| T02 | Accurate inventory and stable/conflicting asset identity | R2 |
| T03 | Vulnerability/ecosystem positive, fixed and unknown coverage | R6 |
| T04 | RBAC, tenant/site isolation, alert dedup, ownership and audit | R0/R3/R8 |
| T05 | Security event/profile/agentless least privilege | R2/R6 |
| T06 | Typed repair, approval expiry/tamper, rollback; AI cannot execute | R4/R7 |
| T07 | TLS/revocation/replay/input/secret and independent security review | R1/R8 |
| T08 | Offline queue/quota/idempotency/backpressure/crash/power interruption | R1/R8 |
| T09 | Offline core, signed update/feed import and stale/corrupt handling | R0/R6/R8 |
| T10 | Load/burst/soak/HA/restore and agent resource budgets | R8 |
| T11 | Planned/unplanned restart, provider-aware bugcheck, missing/duplicate/out-of-order logs | R2/R3 |
| T12 | Dossier facts/alternatives/unknowns, bounded jobs, notifications and verified recovery | R3/R4 |
| T13 | Chronological holdout, no leakage, static baseline, forecast calibration and useful lead time | R5 |
| T14 | Affected/unaffected cohorts, confounders and dependency dedup | R5 |
| T15 | AI offline/fallback, hallucination/injection/cross-scope and reviewed memory | R7 |
| T16 | DEX consent, privacy and OS coverage | R5 |
| T17 | Rule version, negative/replay fixtures and rollback | R3 |
| T18 | Manager/engineer reports, routing, ACK/escalation/recovery | R3/R6 |
| G-D01 | Every diagnostic fact cited; zero unsupported definitive causes | R3/R7 |
| G-D02 | No cross-scope/injection/arbitrary job execution | R1/R4/R7 |
| G-D03 | Restart diagnosis scenario acceptance | R3 |
| G-D04 | Owner-accepted per-case predictive evaluation thresholds | R5 |
| G-D05 | Bounded agent/collector/job resource use | R1/R2/R8 |
| G-D06 | Delivery, acknowledgment, escalation and revision acceptance | R3/R6 |
| G-D07 | Model/queue failures cannot block critical ingest/alerting | R7/R8 |

Also run the preserved [acceptance matrix](../product/ACCEPTANCE-TEST-MATRIX.md), [feature matrix](../product/FEATURE-ACCEPTANCE-MATRIX.md), [fresh-server matrix](../deployment/FRESH-SERVER-REQUIREMENTS.md) and 26 support-case contracts. New tests supplement these; they do not substitute for them.

## First implementation batch

1. R0: DEC-001B owner direction is selected: staged Go/PostgreSQL migration. Follow G0–G6 in the [migration plan](../architecture/GO-POSTGRESQL-MIGRATION-PLAN.md); complete detailed design/security review and reconcile DEC-002–005. Select supported pilot hosts/scale and record decisions. Complete atomic child requirements for R1 before coding.
2. R0: build repeatable non-destructive fresh-deployment acceptance on isolated resources, including no old data and restore verification; do not reuse the previous lab identity.
3. R1: implement the approved native service's minimal signed install/enroll/heartbeat/queue/telemetry path, then test under PowerShell restrictions. Preserve protocol compatibility and current worker rollback until parity is accepted.
4. R2/R3: implement boot/crash evidence and deterministic restart dossier end to end; use this vertical slice to validate UI clarity, evidence fidelity and verified recovery before broadening rules.

Do not start a mass UI/AI/stack rewrite from this roadmap alone. Continue safe contract/source work while a dependent owner decision is pending.

## Slice completion record

For each requirement child: source anchor; scope; dependency; owner; implementation commit; capability/schema version; environment and policy; positive/negative tests; physical versus fixture evidence path; result; remaining limits; rollback; reviewer/date. Update REQUIREMENTS.csv and original trackers. Release checklist must list all unresolved required rows explicitly, with owner decisions for any narrower release boundary.
