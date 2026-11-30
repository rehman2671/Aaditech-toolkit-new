# Decision register

30 November 2026. DEC-001B owner direction was selected on 1 December 2026; detailed design and cutover acceptance remain pending. Other entries remain pending unless an explicit owner decision resolves them. Planning permission is not architecture or production approval. Preserve DEC-001–005 in the [existing owner packet](../product/OWNER-DECISION-REVIEW-PACKET.md); new SOT IDs supplement them.

| ID | Decision required | Recommendation / consequence | Gate |
|---|---|---|---|
| DEC-001 | **DEC-001B OWNER_OPTION_SELECTED: Go/PostgreSQL staged migration** | [Dated owner decision](../architecture/ADR-DEC-001-GO-POSTGRESQL.md); retain Node/MySQL until parity and cutover acceptance. Detailed review still pending | G0–G6 / R0–R8 |
| DEC-002 | Endpoint OS delivery sequencing | Windows first versus all three endpoint OS for initial release; server host OS separate | R0/R1; SOT-D03 supplements |
| DEC-003 | Signed tenant/group/policy package factory and Windows service versus task | Native service direction must resolve original package/profile and signing custody obligations | R1/R4; SOT-D01/D06 supplement |
| DEC-004 | Original rich telemetry, reporting and HA delivery sequencing | Preserve full scope; record any narrower release boundary and parity plan | R0/R2/R8; SOT-D03/D10 supplement |
| DEC-005 | 26-case D0–D3 remediation policy and verified outcomes | Consent, approval and risk classification; SOT-D04 refines this same decision, not a second approval | R3/R4 |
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

## v0.3 ADR aliases and missing decision detail

These are source proposals, not approved repository ADRs. Preserve their namespace when quoting them.

| v0.3 source ID | Existing decision / extension |
|---|---|
| ADR-001 native Go agent | DEC-003 + SOT-D01; formal approval still pending |
| ADR-002 modular monolith/workers | DEC-001 + SOT-D02 |
| ADR-003 data engines/queue | DEC-001 + SOT-D02/D10 |
| ADR-004 Keycloak/AD/PKI | SOT-D02/D06 |
| ADR-005 Trivy/advisory feeds | SOT-D11 below |
| ADR-006 Windows/Linux OS matrix | DEC-002 + SOT-D03; original macOS obligation is not waived |
| ADR-007 tenant-aware, single-enterprise first | SOT-D12 below; distinct multi-tenant certification |
| ADR-008 deterministic diagnostics then AI | SOT-D07/D08; intelligent production gate retains FR-12–20 |
| ADR-009 one service/bounded native collectors | SOT-D01/D05 |
| ADR-010 versioned diagnostic rule packs | SOT-D07/D06; review/signing/rollback |
| ADR-011 opt-in privacy-safe DEX | SOT-D05 |

SOT-D11: approve scanner/feed choices, validated ecosystems, offline licensing/update rights and freshness policy before R6 implementation. SOT-D12: approve single-enterprise versus multi-tenant release boundary and independent certification before R8. SOT-D13: approve product name/distribution model and core subscription policy before packaging/licensing release; no requirement for a paid core subscription is inferred. These details supplement rather than replace DEC-001–005.
