# Decision register

30 November 2026. All entries below remain pending unless a linked signed owner decision explicitly resolves them. Planning permission is not architecture or production approval. Preserve DEC-001–005 in the [existing owner packet](../product/OWNER-DECISION-REVIEW-PACKET.md); new SOT IDs supplement them.

| ID | Decision required | Recommendation / consequence | Gate |
|---|---|---|---|
| DEC-001 | Original Go/PostgreSQL lock versus implemented Node/MySQL | Choose explicitly using existing stack dossier; keep working source and contract tests while planning. No blind rewrite or live migration | R0 architecture-dependent implementation |
| DEC-002–005 | Existing OS/MSI/service/deployment decisions | Reconcile original owner packet; do not replace their identifiers or infer approval | R0 affected contracts |
| SOT-D01 | Native agent language/service model, signing and supported Windows/Linux/macOS builds | Native core with no PowerShell dependency; Go is a candidate. Define application-control signing/allowlisting and least-privilege helper | R1 |
| SOT-D02 | Data engines, queue, search and federation stack | Start with measured modular boundaries; approve migrations and operating cost before adopting VictoriaMetrics/OpenSearch/NATS/Keycloak | R0/R8 |
| SOT-D03 | Release OS sequence and scale tier | Windows pilot first proposed; preserve Linux/macOS parity. Approve 1k versus 10k release target and hardware | R0/R8 |
| SOT-D04 | Automation authority | D0 observe; D1 explicit organization policy; D2 owner/admin approval, maintenance and rollback; D3 human-only. Autonomous production repair is not implied | R4 |
| SOT-D05 | Privacy, DEX, retention and evidence budgets | Opt-in DEX; exclude personal content. Approve 90d metrics/logs, 365d audit and ring/job budgets | R2/R5 |
| SOT-D06 | PKI custody, signing keys, MFA/AD federation and distribution | Separate signing/enrollment/admin trust; revoke/rotate and offline update recovery | R1/R8 |
| SOT-D07 | Forecast and diagnostic success thresholds | Set per use case after labelled pilot data; chronological holdout, lead time, false-alert budget, calibration | R5 |
| SOT-D08 | Local AI model/hardware/licensing and verified memory review | Offline optional, scoped retrieval, deterministic fallback; no direct execution | R7 |
| SOT-D09 | Notifications/ITSM and business ownership | Choose supported transports, engineering/manager recipients, ACK/escalation and delivery SLO | R3/R6 |
| SOT-D10 | Availability, backup/restore, regional federation | Approve RPO/RTO, topology, key recovery, retention/cost; regional federation later | R8 |

Decision record template: ID; owner/date; chosen option; rejected alternatives and rationale; affected requirements; security/privacy/cost; compatibility/migration/rollback; acceptance evidence; superseded decision. A pending decision blocks only dependent work; inventory, source mapping, contracts and isolated tests can continue.
