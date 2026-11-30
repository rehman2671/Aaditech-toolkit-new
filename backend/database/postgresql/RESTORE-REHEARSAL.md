# Version-1 foundation restore rehearsal

Engineering evidence, 1 December 2026; IMPLEMENTED_UNACCEPTED. Parents: NFR-03, PR-007, R0-C005. This is same-install disaster-recovery groundwork, never a fresh-install seed or clone-new workflow.

## Contract and tested sequence

`TestFoundationRestore` runs only when an explicit disposable loopback test URL is supplied and matching `pg_dump`/`pg_restore` tools are present. It creates three exclusively new randomly named databases inside a no-network, no-published-port PostgreSQL fixture. It drops only those test databases during cleanup. Never provide live credentials.

1. Initialize version-1 foundation in the source. No business tables/users/devices are created.
2. Dump only `aaditech` schema using PostgreSQL 16 custom format, no owner/privilege transfer. This is not a complete platform/database backup.
3. Restore into a separate empty target with single-transaction, exit-on-error, no-owner and no-privileges options. Schema/data SQL executes only from the trusted archive generated in this test; this is not admission of arbitrary backup input.
4. Verify version/checksum/installation metadata and compare original identity, created/applied timestamps and journal checksum with the restored values. Same-install recovery preserves identity; clone-new must not reuse it.
5. Verify wrong expected identity is refused. Tamper the target journal and verify rejection. Source verification still passes.
6. Truncate the test archive and restore into a third empty target. The tool must fail and leave no `aaditech` schema. This does not prove every possible corruption location or mid-stream failure mode.

The archive exists only in a private temporary directory on fixture tmpfs and is removed with the test/fixture; no dump or secret is added to Git or the handoff ZIP. The dump is unencrypted disposable fixture data. Production encrypted backup custody is not implemented.

## CLI evidence

`verify-foundation` is a read-only metadata check, separate from restricted runtime readiness. Disposable executable tests exercised: empty DB refusal; init-empty then verification success; wrong identity refusal; original identity success after refusal. No output includes DB credentials. A successful result does not authorize restore, cutover, identity cloning or endpoint actions.

## Remaining acceptance

No business schema/API parity, full schema fingerprint verification, role/ACL reconstruction, extensions, production archive signature/provenance admission, encrypted storage/key recovery, backup scheduling/retention, PITR/WAL, cross-version restore, HA, RPO/RTO target or Windows service acceptance is established. Production restores require separately approved same-install recovery, independent backup provenance, isolated empty target, protected secrets and scoped verification. Fresh deployments continue to require new identities and zero old systems.
