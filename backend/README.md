# Go/PostgreSQL foundation — G1 partial

Engineering slice under DEC-001B, 1 December 2026. This is a **loopback-only foundation CLI**, not a replacement portal, production server, enrollment service or native endpoint agent. Node/MySQL remains the running platform. No automatic migration/cutover or old-data import is provided.

## Implemented boundary

- Standard Go HTTP service: GET `/health/live` reports process liveness; GET `/health/ready` verifies PostgreSQL 16, migration journal checksum/version and configured installation identity, plus the restricted read-only runtime role. Both explicitly report `foundation_only`. Unknown APIs return 404 `not_implemented`; other methods return 405. Readiness failures return categorical 503 without DB credentials.
- Explicit `init-empty` command takes a PostgreSQL transaction advisory lock, rejects pre-existing non-system schema/data objects, creates only a schema journal and singleton installation identity, and commits them atomically. No demo tenants/users/devices/secrets are seeded. Same-identity repeat verifies existing metadata under the initialization role; wrong identity/checksum fails. The runtime role cannot initialize, including a same-identity rerun. Serving never initializes a database. Initialization has an 8-second overall deadline, transaction-local 2-second lock and 5-second statement limits; callers may impose shorter deadlines. A timeout/failure returns a categorical error and never removes or steals another transaction’s lock.
- UUIDv4 `new-id` command uses cryptographic randomness. Configuration requires a dedicated database name, password-bearing PostgreSQL URL, strict installation UUID and loopback listener. Database TLS defaults to required `sslmode=verify-full`. An explicit `AADITECH_GO_LAB=true` permits `sslmode=disable` only for a numeric loopback DB host, solely for isolated lab tests.
- TLS uses normal certificate-chain and hostname/IP-SAN verification, minimum TLS 1.2 and no driver fallback connections. Explicit private CA bundles reject symlinks, non-CA certificates, malformed/trailing content and digest mismatch; no host trust-store modification or private key is needed. Protect the bundle directory and independently provisioned digest: this reader is not a complete cross-platform custody system.
- Connection pool bound to four connections, bounded readiness/connect/header/request timeouts and graceful shutdown. Logs are categorical and do not include the database URL or password. No endpoint action/repair executor or unrestricted shell exists.

The canonical first PostgreSQL SQL artifact is `database/postgresql/001_foundation.sql` within this Go module, embedded by its adjacent Go package; there is no duplicate SQL string to maintain. SQL CRLF is normalized to LF before execution/checksum so Windows/Linux checkout conventions do not change journal identity; a pinned version-1 digest regression test protects this lineage. Existing repository-root MySQL SQL files are untouched. This initial journal supports exactly version 1; future migration/version compatibility must be implemented before adding further target schemas.

Verification uses a consistent repeatable-read, read-only transaction with a 2-second deadline. Transaction rollback has its own bounded cleanup context so cancellation does not reuse an unfinished transaction. A commit error remains unconfirmed; retry with the same identity verifies metadata rather than promising the first attempt failed.

## Engineering dependency baseline

| Technology/version | Purpose / reason | Alternatives / operational and security impact |
|---|---|---|
| Go 1.27.4 build image, module language 1.27 | Owner-selected Go; current official release metadata checked 1 December | No Windows toolchain installation; isolated pinned build image. This is not an enterprise support-matrix approval |
| Go `net/http`, standard testing/slog | Small foundation HTTP/config/test surface | Frameworks deferred until demonstrated need; no ORM or hidden schema generation |
| pgx v5.13.0, exact go.mod/go.sum | PostgreSQL native protocol, explicit transactions and pool | `database/sql` wrappers/ORM considered unnecessary for this slice; dependency/license/vulnerability review still required before release |
| PostgreSQL 16 test image, recorded image ID | Existing cached real PostgreSQL for disposable integration tests | Production version/support/HA choice still subject to architecture review; version guard currently admits 16 only |
| Embedded explicit SQL + transaction advisory lock | Small first migration with reviewable checksum/identity and no fixture seeds | Full migration orchestration/tool choice deferred; this is not an accepted upgrade framework |

Version metadata sources: [official Go downloads](https://go.dev/dl/?mode=json), [official Go module proxy pgx metadata](https://proxy.golang.org/github.com/jackc/pgx/v5/@latest). No claim of completed dependency/security certification follows from successful builds.

## Local use contract

Use a separately provisioned **empty dedicated PostgreSQL 16 database** under operator custody; never the old lab database or PostgreSQL system database. Set secrets through the protected process environment or future protected launcher, never CLI flags/logs. This slice does not yet implement an encrypted secret store, guided installer, operator artifact custody or production role provisioning. The runtime role requirements and manual operator boundaries are in [RUNTIME-ROLE.md](database/postgresql/RUNTIME-ROLE.md).

Configuration environment (file mode is an alternative to the six value inputs):

| Variable | Contract |
|---|---|
| AADITECH_GO_CONFIG_FILE | Optional Linux/Windows private JSON configuration; exclusive of the six environment inputs below; other OS file mode fails closed. See [custody contract](PRIVATE-CONFIGURATION.md) |
| AADITECH_GO_DATABASE_URL | `postgresql://<user>:<password>@<host>:<port>/<dedicated_db>?sslmode=verify-full`; protect this value |
| AADITECH_GO_INSTALLATION_ID | Fresh lowercase UUIDv4; persist independently, reuse only for the same installation |
| AADITECH_GO_LISTEN | Optional numeric loopback address/port; default 127.0.0.1:8081; no direct LAN exposure |
| AADITECH_GO_DATABASE_CA_FILE | Optional absolute regular CA-only PEM bundle (1–65,536 bytes, at most 32 certificates); pair with independent digest below. Otherwise use system roots |
| AADITECH_GO_DATABASE_CA_SHA256 | Lowercase SHA-256 of exact bundle bytes, supplied through protected independent configuration; required with CA file |
| AADITECH_GO_LAB | Explicit `true` only for disposable loopback DB TLS-disabled tests; absent otherwise |

Commands from this module: `go run ./cmd/aaditech new-id`, `go run ./cmd/aaditech init-empty`, `go run ./cmd/aaditech serve`, `go run ./cmd/aaditech verify-foundation`. The last command performs read-only version/checksum/installation metadata verification and exits nonzero on mismatch or unavailability. It does not check runtime privileges, all schema definitions, backup provenance, business data or product readiness. Use initialization credentials only for init-empty, then replace the protected process connection with the restricted runtime credentials for serve; leaving an owner/admin connection makes readiness fail. Do not run against an existing environment merely because these commands are documented. This module supplies no production service installer, trusted gateway or publisher-signed binary.

## Verification and remaining work

Health responses have a separate checked-in contract at repository-root `contracts/openapi/go-foundation.json`; this supplements the preserved legacy OpenAPI file without claiming its API parity. Contract tests check implemented response bodies/headers/statuses, not generic full OpenAPI conformance. Run tests from the complete checkout so this contract is available (a container must mount repository contracts read-only).

Unit tests: `go test ./...`; integration tests require a protected `AADITECH_TEST_DATABASE_URL` for an isolated PostgreSQL administrator capable of creating/dropping **randomly named test databases**. Never provide production credentials. `go test -race -count=1 ./...` covers real DB fixture behavior when that variable is supplied; otherwise the DB suite explicitly skips. `go vet ./...` is an additional check. Test binaries/unsigned diagnostic builds stay outside the handoff source archive.

Disposable TLS integration tests additionally require `AADITECH_TLS_TEST_DATABASE_URL` (dedicated test DB, `sslmode=verify-full`) and `AADITECH_TLS_TEST_CA_DIR` containing test-only certificates generated by `go run ./testdata/tls-fixtures <private-test-directory>`. Configure the disposable PostgreSQL server with its generated server certificate/key; run tests from a container sharing only that fixture loopback. The generator is not enterprise PKI. It never persists CA signing keys. Delete the disposable server key after use. Tests prove trusted TLS, wrong hostname, unknown/expired CA chain, digest/leaf/symlink rejection; they do not cover production certificate issuance/rotation, expired leaf, all protocol versions, plaintext-only server or Windows file custody.

Remaining G1: production TLS/PKI and least-privilege production roles, protected identity/secret custody, full schema/migration/restore lifecycle, installer/OS matrix, OpenAPI contract validation, independent design/security review and real service startup acceptance. G2 will add authenticated enroll/heartbeat/durable telemetry before portal parity; health readiness alone is not product readiness.

Migration recovery regressions use real isolated PostgreSQL: a held advisory lock must fail within the lock budget and allow retry; a disposable DDL event trigger faults the second table creation, proving the first DDL/schema rolled back before successful retry; unknown journal versions are refused without automatic repair. These are not backup/restore, process-kill, disk-full, lost commit-response or full upgrade-framework acceptance.

The [foundation restore rehearsal](database/postgresql/RESTORE-REHEARSAL.md) documents a real PostgreSQL version-1 same-install dump/restore test, isolated CLI verification and their limits. `TestFoundationRestore` requires a protected disposable `AADITECH_RESTORE_TEST_DATABASE_URL` plus matching PostgreSQL tools; other runs explicitly skip it. Do not feed it live credentials. No production backup/restore command or archive-admission workflow is supplied.

Linux access-controlled private-file configuration uses strict JSON, descriptor-relative no-symlink traversal, service-UID ownership, private modes, hardlink refusal and bounded reads. Windows adds native held-handle/reparse checks and current-account ownership with protected private DACLs. [PRIVATE-CONFIGURATION.md](PRIVATE-CONFIGURATION.md) defines inputs and limits. This narrows the custody gap but does not provide encrypted secret storage, a production ACL provisioner, accepted service-account custody or a protected production launcher.

The [combined private-input/database rehearsal](database/postgresql/PRIVATE-CONFIG-INTEGRATION.md) now exercises private operator/runtime files, real verified TLS, restricted readiness, bad credentials/identity/CA and permission-loss recovery together. The latest Linux fixture enforces SCRAM on loopback TCP and reruns all foundation cases without skips. Native Windows database integration now also passes with two explicit fixture skips (host restore tools and CA-file symlink privilege); its scope is recorded separately from Linux zero-skipped coverage.

CLI HTTP lifecycle now binds before emitting `foundation_listening`, waits for active HTTP requests to drain before closing the database pool, and force-closes connections after the five-second shutdown budget with categorical `shutdown_drain_failed`. Focused loopback tests cover occupied-port refusal, active-request draining and bounded timeout on Linux (race-enabled) and native Windows. These tests call the CLI server helper; they do not prove actual CLI child-process signal delivery, combined PostgreSQL listener startup or Windows service shutdown.

Actual Linux CLI process rehearsal is opt-in: additionally set `AADITECH_FOUNDATION_TEST_BINARY` to the separately built diagnostic CLI when running `TestPrivateConfigurationPostgreSQL`. The test uses only its random fixture database/role, strict private JSON files and verified database TLS; it launches `init-empty` on the empty database, verifies identity refusal, runtime initialization denial, occupied-port refusal, real HTTP 200/404/405, live readiness 503/200 after SELECT revocation/restoration, and SIGTERM clean exit/listener closure. Child environments omit inherited AADITECH variables; credentials are not command arguments. Only owned child handles are terminated by bounded cleanup. Linux parent tests are race-enabled; the CLI child in this rehearsal is a normal build. Windows process signals/service behavior remain pending. The broader follow-up has one explicit restore skip because its runner does not supply that fixture; prior restore evidence is retained separately.
