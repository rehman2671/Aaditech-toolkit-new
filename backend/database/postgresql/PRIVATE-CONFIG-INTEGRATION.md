# Private configuration → PostgreSQL integration

1 December 2026; engineering evidence, IMPLEMENTED_UNACCEPTED. Parents: NFR-01, NFR-03, PR-006, PR-007. This validates existing foundation boundaries together; it introduces no product API or production role provisioner.

## Tested flow

`TestPrivateConfigurationPostgreSQL` creates exclusively new random test roles/databases in the disposable fixture. Credentials are independently random. OS-specific helpers create private file inputs; the common loader, real TLS client, initializer and readiness handler are then exercised.

- Operator file → CA-pinned verified TLS → empty initialization and metadata verification. Owner/admin readiness is refused.
- A separate restricted role/file → verified TLS confirmed by pg_stat_ssl → readiness 200. Runtime initialization remains forbidden.
- Wrong expected identity, CA pin and password are refused. Error/health output is checked against credential disclosure.
- Revoke SELECT on foundation identity → readiness 503. Restore the grant → readiness succeeds again.

The HTTP handler is exercised in-process; this is not a live listener, portal, Windows service or signed release acceptance. The files contain plaintext credentials under tested access controls. Encryption/rotation and production provisioning remain pending.

## Authentication fixture correction

The first run correctly failed its wrong-password assertion. Inspection of that disposable container showed initdb's loopback TCP trust rules preceded the appended catch-all SCRAM rule. Providing POSTGRES_PASSWORD alone had not made the negative-password test effective. That failed run was retained separately, not counted as a pass.

The replacement fixture explicitly used `POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256` with new temporary storage, random credentials, no network and no published ports. Inspection confirmed IPv4/IPv6 loopback host rules use SCRAM. The unchanged wrong-password assertion then passed, as did all foundation cases. Unix socket trust remained inside this exclusive disposable fixture; it is not an approved production pg_hba profile.

Every future combined fixture must supply all PostgreSQL/TLS/restore inputs and report zero skips, with a real wrong-password negative case. Do not weaken assertions, enable trust, remove TLS verification or accept zero-skipped claims from a run without the database fixtures. Database user/password presence in configuration is not proof of server authentication enforcement.

## Reproduction contract and coverage

Use the pinned Go/PostgreSQL image identities in G1-FOUNDATION-RESULTS.json, fresh TLS fixtures from testdata/tls-fixtures and exclusive temporary data. Compile the foundation test binary with `go test -race -c ./internal/foundation`. Run it in the isolated PostgreSQL-tools fixture, where pg_dump/pg_restore are available; mount the repository's health contract read-only and use the foundation package working directory so its relative contract path resolves. Never supply production credentials.

Required test environment: `AADITECH_TEST_DATABASE_URL` for disposable administrative create/drop operations; `AADITECH_TLS_TEST_DATABASE_URL` and `AADITECH_TLS_TEST_CA_DIR` for server-authenticated TLS; `AADITECH_RESTORE_TEST_DATABASE_URL` for the foundation-only restore rehearsal. The administration/restore test URLs use explicit fixture loopback mode. The private operator/runtime files use verify-full with the independently computed test CA pin and lab false. This is not a production launcher recipe.

The latest Linux combined foundation run passed 73 overlapping parent/subtest events, zero failures, zero skips, with race detection enabled. It reran migration rollback/contention/checksum/role drift, TLS negative cases, private-file input, and actual foundation restore. The separate SQL package checksum test also passed. Native Windows unit/ACL regression passed with four database-dependent suites explicitly skipped; no Windows private-file-to-DB integration or production service-account acceptance is claimed. OS/event counts are not additive completed features.
