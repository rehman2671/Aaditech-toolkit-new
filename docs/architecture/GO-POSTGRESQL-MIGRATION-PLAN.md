# Go/PostgreSQL staged migration plan

1 December 2026. Authorized direction: [DEC-001B](ADR-DEC-001-GO-POSTGRESQL.md). Stage IDs G0–G6 are migration workstreams linked to R0–R8; they do not replace product phases or relax gates. No implementation date/effort is promised before a measured vertical slice.

## Stages and promotion gates

| Stage | Work | Observable exit gate | Product phase |
|---|---|---|---|
| G0 — Freeze contracts and inventory | Hash current source/migrations; enumerate static API surface, schemas, auth and DB semantics; define Go/PostgreSQL versions and topology | Reviewed contract fixtures for normal/negative responses, identity/tenancy and durable ACK; schema/type/transaction mapping; no live changes | R0 |
| G1 — Isolated foundation | Go module/API process, configuration validation, readiness/liveness, structured redacted logs; PostgreSQL versioned migrations and dedicated identity binding | Reproducible build/tests, wrong config/DB fail closed, migration lock/checksum behavior, zero business/sample rows, TLS and scoped setup acceptance | R0/R1 |
| G2 — First end-to-end vertical slice | Authenticated enrollment → heartbeat → durable telemetry batch → device read API → existing UI | Tenant/device credential fence, replay/duplicate/different-content conflict, commit-before-ACK, reconnect/crash and actual UI readback pass against disposable PostgreSQL | R1/R2 |
| G3 — Functional parity by domain | Users/workspaces/roles; inventory/history; alerts/outbox; incidents/tickets; policy/software jobs, receipts/recovery; reports/audit | Domain-specific positive/negative contract and real-PostgreSQL tests; unsupported actions remain disabled; frontend behavior/role parity verified | R2/R3/R4/R6 |
| G4 — Controlled comparison | Disposable fixture replay against Node/MySQL reference and Go/PostgreSQL; sampled read-only comparisons if separately authorized | Explain every response/count/state difference; no automatic write mirroring; quarantined legacy ownership preserved; baseline security/performance parity reviewed | R0/R8 |
| G5 — Fresh target acceptance | New Go/PostgreSQL server, new secrets/storage/workspace and one authorized new endpoint; supported signed agent | Zero old/sample systems before enrollment; exact one afterward; WAN-off, TLS, upgrade/offline queue, signed software/repair scope, backup and isolated restore evidence | R0/R1/R8 |
| G6 — Optional existing-install cutover | Separately authorized export/import rehearsal, write quiescence, final validated transfer, routing switch and monitored stabilization | Signed migration/reconciliation evidence; owner/security cutover approval; explicit rollback boundary; no double execution/delivery; retained immutable source backup | R8 |

Fresh deployment follows G0–G5 and **does not import previous MySQL business data**. G6 is unnecessary for the owner's new server unless separately requested. The current lab keeps working during G0–G4; do not reset it for an empty target test.

## Database translation contracts

| MySQL source behavior | PostgreSQL target work and required test |
|---|---|
| AUTO_INCREMENT and mixed numeric/string IDs | Explicit identity strategy and stable external IDs; preserve same-install IDs only in authorized transfer, reset/import sequences safely |
| DATETIME/NOW(3), local timestamps | UTC `timestamptz` policy and precision; distinguish collection/receipt time; sort/window/cutoff boundary tests |
| TINYINT/ENUM/JSON and nullable provenance | Explicit boolean/check constraints/JSONB decisions; preserve missing versus false/null and typed receipt states; canonical digest computed from protocol bytes/contracts, not changed DB JSON formatting |
| Collations and case-insensitive matching | Explicit normalization/collation per field; unique identity/email/software policy comparisons; no accidental tenant/name collisions |
| TO_DAYS partitions and composite keys | Native PostgreSQL range partitions with retention/job locking; unique-key limitations and cross-partition idempotency must be proven |
| GET_LOCK and startup migration journal | PostgreSQL advisory/transaction locking design, exactly-once version/checksum tracking and failed-migration recovery; don't reuse MySQL SQL files as PostgreSQL migrations |
| INSERT IGNORE / ON DUPLICATE KEY / winner nonce | Explicit ON CONFLICT target and transaction return semantics; duplicate same digest versus conflicting digest, unique scope and concurrency tests |
| Queue claims, outbox leases, receipts and product holds | Atomic lease/claim/expiry/revision state machine with appropriate row locks; crash/replay/rotation/review and at-least-once delivery preserved |
| User/tenant/device joins and NULL legacy ownership | Server-derived scope on every query/foreign key; unowned rows remain quarantined, never assigned by hostname/IP |
| Foreign-key deletion, archive and audit semantics | Explicit FK actions, transaction boundaries, immutable failure evidence, privacy retention and tenant-scoped exports |
| Factory seeds and migration hygiene | PostgreSQL fresh schema has no demo users/devices/history; isolated fixtures are separate; zero-count acceptance before browser setup |
| Backup, identity binding and credentials | PostgreSQL encrypted backup/restore rehearsal; protected key/config custody; same-install restore versus clone tested separately |

Inventory is a static discovery aid, not a full schema conversion. Review actual `db.js` SQL, dynamic statements, migration runner, isolation levels, deadlocks, affected-row expectations, ordering, pagination and query plans. Preserve migration checksums of the current MySQL source; create a separate PostgreSQL migration lineage. Do not mechanically rewrite SQL tokens and call it equivalent.

## API and security compatibility

Versioned Go APIs initially preserve reviewed `/api/v1/*` contracts or supply an explicit compatibility layer. Proposed `/agent/v1/*` naming is not a reason to break deployed agents. Compare success/error codes, schema/content-type/size bounds, auth/role/tenant/workspace/device checks, credential fencing, canonical signing/digests, CSRF/cookies/CSP, rate limits and stale/unknown states. New canonical OpenAPI and agent schemas must represent actual tested behavior; static route extraction cannot prove coverage or middleware enforcement.

No endpoint token or private key is printed into inventory. Preserve credential hashing/protected storage, rotation/revocation, admin authentication and package signing separation. Cross-tenant access, malicious payloads, clock skew, replay, oversized bodies and forged software outcomes are negative parity gates. Go endpoints do not gain arbitrary shell or privileged repair permission.

## Data transfer and rollback boundaries

Only for a separately approved existing installation: take encrypted backup, prove restore into an isolated target, classify tables/ownership/retention, export a consistent snapshot, transform with an auditable mapping and reconcile tenant-scoped counts, canonical digests, referential integrity and current queue/job states. Quiesce writers and drain/hold queues before final transfer. Do not allow two executors to claim the same device job or two outbox dispatchers to send from independently copied state.

Before Go writes: rollback can restore routing to untouched Node/MySQL after validating no new target-only writes/actions occurred. After Go accepts writes or endpoint actions: routing back alone loses data or repeats actions. Rollback then requires an explicitly designed/rehearsed reverse reconciliation, or a controlled stop and forward recovery. Do not promise lossless rollback without that evidence. Retain action/receipt IDs and immutable failure/reboot history; no re-execution from a lost response.

Fresh target rollback never restores the previous office's database or identities. Preserve/quarantine the failed fresh installation for analysis and follow the approved fresh recovery procedure.

## Current status and next concrete slice

Owner direction selected; **G1 partial foundation is implemented but not accepted for production**. See [backend scope and dependency baseline](../../backend/README.md) and [targeted results](G1-FOUNDATION-RESULTS.json). The Go toolchain runs in a pinned isolated container; Windows host installation and live routing are unchanged. Real disposable PostgreSQL tests, race checks, vet and Linux/Windows builds passed. Authenticated G2 enrollment/telemetry, full G1 migration/restore/security/service custody and portal parity remain open.

G1 TLS follow-up: verified private-CA PostgreSQL TLS is implemented and tested in an isolated real database, including hostname, unknown/expired chain and trust-bundle negative cases. Production PKI issuance/rotation, independent trust configuration custody and supported-host acceptance remain open. No G2 API or live routing change is implied.

G1 recovery follow-up: internal deadlines and transaction-local migration limits implemented; held-lock timeout/retry, injected mid-DDL rollback/retry and future-journal refusal tested. This does not close protected identity/secret custody, backup/restore, process-crash/disk-failure/commit-uncertainty recovery or multi-version upgrade acceptance.

G1 same-install restore follow-up: actual version-1 foundation schema dump/restore and metadata-only verification CLI tested in disposable PostgreSQL. See [scope/limits](../../backend/database/postgresql/RESTORE-REHEARSAL.md). Encrypted full-platform backup, archive admission, role reconstruction, key custody and RPO/RTO acceptance remain open; this flow is prohibited as a fresh deployment data source.

G1 private-input follow-up: Linux owner/mode-protected file reader implemented and tested as root/non-root; see [input contract](../../backend/PRIVATE-CONFIGURATION.md). Encrypted secrets, Windows ACL custody, protected launcher/service, rotation and installer remain pending. This is an optional input path; no active environment or deployment was modified.

G1 Windows private-input follow-up: native held-handle and protected-DACL reader implemented and exercised on the current Windows host. See [custody contract](../../backend/PRIVATE-CONFIGURATION.md). Encryption, production ACL provisioning/rotation, accepted service-account launcher, signed installer and G2 APIs remain pending; no live configuration changed.

G1 combined validation: Linux private-file credentials → verified TLS → initialize/verify/restricted readiness and negative recovery checks now pass in the same race-enabled run as migration, TLS and foundation restore, with zero skips. [Fixture authentication lesson](../../backend/database/postgresql/PRIVATE-CONFIG-INTEGRATION.md) is part of fresh target preflight; Windows DB/service integration, encryption and production provisioning remain pending.

G1 Windows DB follow-up supersedes the earlier unexecuted-private-file/DB gap: native private-file/TLS/runtime and migration tests pass against a localhost-only SCRAM fixture. Windows host restore and TLS CA-file symlink fixture remain explicit skips; no policy elevation or production service-account acceptance. [Limits](../../backend/database/postgresql/PRIVATE-CONFIG-INTEGRATION.md) remain release gates.
