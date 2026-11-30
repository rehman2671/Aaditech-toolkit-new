# DEC-001B — Go/PostgreSQL staged migration

Recorded 1 December 2026, Asia/Calcutta. **Owner stack direction selected; implementation, detailed design/security review and production cutover not accepted.**

## Decision and authorization

The product owner answered the architecture-selection question in this Codex chat: **“Original Go/PostgreSQL par staged migration karein.”** This selects DEC-001B and preserves the original Go backend/PostgreSQL mandate. It does not select DEC-001A, approve a data wipe, immediate live cutover, every proposed ancillary engine, or mark DEC-002–005 approved. No external signature, security review or issue approval is fabricated by this record.

The prior dossier and owner packet retain historical alternatives. This dated decision supersedes their statement that an owner option has not been selected. Go/PostgreSQL implementation parity remains outstanding; the current platform still runs Node/MySQL. Existing source-to-target deviation is now authorized transition work rather than an undecided stack direction.

## Scope and consequences

- Implement the backend core in Go and relational control data in PostgreSQL through reviewable vertical slices. Define schemas and API contracts before each slice. Native agent implementation remains a distinct workstream; exact language/service/signing/OS approval is tracked under DEC-003/SOT-D01.
- Preserve all original product, security, privacy, tenant isolation, fresh-install and software/repair invariants. Reuse the frontend where its API contracts remain compatible. Existing Node tests are reference behavior to port, not automatic proof of Go parity.
- Keep current Node/MySQL services and data intact until explicitly scheduled cutover passes acceptance. No silent reverse proxy switch, credential migration, destructive SQL translation or dual-writer introduction.
- Prefer a modular backend with explicit ingest/worker boundaries for design review. Approval of Go/PostgreSQL alone does not approve NATS, Keycloak, VictoriaMetrics, OpenSearch or a production topology. Versions, drivers, dependencies, support matrix and resource targets require documented review.
- The future fresh server defaults to a new Go/PostgreSQL installation with new identity, secrets and empty business tables. Current Node/MySQL handoff remains a clearly labelled transitional reference, not the newly selected target installer.
- Existing-instance transfer is a separate optional, authorized migration mode. It preserves same-install identity and validates data ownership; cloning to a new office creates new identity. Never use migration machinery to populate the owner's fresh server with old systems.

## Required evidence and remaining approval

The [staged migration plan](GO-POSTGRESQL-MIGRATION-PLAN.md) defines source inventory, API compatibility, data mapping, test gates and rollback. Architecture/security review must approve actual topology, auth/PKI, database transactions and migration implementation before production. DEC-002 endpoint delivery phasing, DEC-003 package/service custody, DEC-004 deferred parity and DEC-005 repair authority remain pending.

Decision completion has separate states: **OWNER_OPTION_SELECTED → DESIGN_REVIEWED → IMPLEMENTED → PARITY_ACCEPTED → CUTOVER_ACCEPTED**. Current state is OWNER_OPTION_SELECTED only. A successful Go build or empty PostgreSQL schema cannot promote the last three states.
