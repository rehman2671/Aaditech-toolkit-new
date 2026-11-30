# Fresh server deployment: AI agent entry point

Target architecture update, 1 December 2026: owner selected [staged Go/PostgreSQL migration](docs/architecture/ADR-DEC-001-GO-POSTGRESQL.md). The Node/MySQL sequence below is the preserved transitional reference, not an implemented Go/PostgreSQL installer. New target installation must have zero old data; do not run PostgreSQL with these MySQL adapters.

Canonical planning baseline: [Source of Truth](docs/SOURCE_OF_TRUTH.md) and [priority roadmap](docs/roadmap/IMPLEMENTATION-ROADMAP.md). This deployment checklist remains mandatory; planning does not approve production release or a stack migration.

Owner requirement, 30 November 2026: deploy on a different server as a completely new installation. Preserve source fixes, never restore the previous installation or its three old device records. Read this file before any deployment action.

## Mandatory sequence

1. Read `docs/product/PRODUCT-REQUIREMENTS.md`, its original-requirements crosswalk and `docs/deployment/FRESH-SERVER-REQUIREMENTS.md`. Treat historical claims as evidence with limits, not acceptance on this machine.
2. Inventory the new host, OS, domain policies, ports, Docker/runtime availability and existing services read-only. Record unknowns. Do not stop unrelated services or delete old volumes/tasks to obtain a clean result.
3. Provision a distinct installation identity, database/schema, database user, storage directories and container/volume/project names. Generate new random secrets and a new setup/admin credential. Never copy an old `.env`, database dump, Docker volume, cert/private key, device identity, token, queue or task XML.
4. Use Node 24 and the checked-in dependency lock for the current Node/MySQL implementation; MySQL 8 is the tested database. Resolve the existing Go/PostgreSQL architecture deviation explicitly before claiming target-architecture completion. Record exact versions and source commit.
5. Review the fresh initialization adapters under `scripts/initialize-fresh-*`, installation identity/binding and runtime storage guards. These are constrained reference adapters, not a turnkey Windows installer. Do not invent CLI parameters or bypass their custody/signature requirements. Preserve migration checksums. Raw migration/schema imports contain demo rows and are not a clean accepted deployment.
6. Before opening setup to users, prove zero devices, software inventory, telemetry, tickets, incidents, jobs, audit history from another installation, old users and sample tenant data. Remove only verified factory seeds within a newly provisioned exclusive database using the reviewed fresh initialization flow. If any unexpected rows exist, stop and investigate; never wipe a reused database.
7. Run first-use setup with a new administrator and workspace. Verify zero devices again. No default/demo passwords or test-profile datastore are permitted. Database failure must fail closed, never display sample data.
8. Configure a stable reachable HTTPS hostname and certificate trusted by the endpoint service account/machine. Loopback is appropriate only for same-machine lab testing. Preserve normal TLS validation. SMTP and external connectors require their own credentials and delivery tests.
9. Enroll exactly one authorized new endpoint with new bootstrap/device credentials. Verify server identity, credential ownership, heartbeat and measured telemetry. Before enrollment: zero devices; afterward: exactly one new device. Imported/revoked/stale records cannot count as fresh agents.
10. Run the acceptance matrix below and retain redacted evidence. Do not call the deployment production ready while unresolved requirements remain. Update this handoff with actual commands, results, remaining gaps and rollback instructions.

## Instructions to paste into the new AI-agent chat

Deploy this checked-out branch as a new independent installation. Read FRESH-SERVER-START-HERE.md and docs/deployment/FRESH-SERVER-REQUIREMENTS.md first. Carry forward all source fixes; do not restore any old runtime state or sample devices. Inspect the host before changes, follow documented adapters without bypassing guards, and verify zero devices before setup/enrollment. Record exact commands and evidence. The existing agent depends on PowerShell even though packaged as EXE; do not claim compatibility with a PowerShell-blocked domain. Native signed service migration and production acceptance remain explicit requirements. Complete authorized work autonomously; ask only for missing host-specific credentials, policy approval or genuinely destructive actions. Never print secrets. Report observed functionality, unknowns and unimplemented capabilities separately.
