# Private foundation configuration — Linux engineering slice

1 December 2026; IMPLEMENTED_UNACCEPTED. Parents: NFR-01, PR-006, R0-C010. This is owner/service-access-controlled plaintext input, not an encrypted vault, provisioning tool or production service acceptance.

Set only `AADITECH_GO_CONFIG_FILE` to an absolute canonical path such as `/etc/aaditech/foundation/config.json`. Remove all six legacy `AADITECH_GO_*` input variables listed in the README: mixing file and environment inputs fails, even if values match. No secret is accepted in command arguments. The existing environment-only mode remains available when no file path is selected.

The exact lowercase JSON keys are:

```json
{
  "version": 1,
  "database_url": "postgresql://ROLE:NEW_PASSWORD@DB_HOST:5432/NEW_DATABASE?sslmode=verify-full",
  "installation_id": "NEW_LOWERCASE_UUIDV4",
  "listen": "127.0.0.1:8081",
  "database_ca_file": "/etc/aaditech/database-ca.crt",
  "database_ca_sha256": "INDEPENDENT_SHA256_OF_EXACT_CA_BUNDLE"
}
```

This is a placeholder schema example, not a runnable configuration. Omit both CA fields to use system roots. Optional `lab` defaults false; true permits only the existing explicit numeric-loopback TLS-disabled test boundary. A private file does not weaken URL, identity, CA or listener validation. Unknown/duplicate/case-alias keys, null values, wrong types, unsupported versions, trailing JSON and invalid UTF-8 fail without printing content or parse details.

## Linux custody checks

The file must be a regular single-link file, owned by effective service UID, mode 0600, with 1–65,536 bytes. Its immediate directory must be owned by the same UID, mode 0700. Descriptor-relative traversal rejects symlinks in every component. Other ancestors must belong to root or this UID and cannot be group/world writable, except root-owned sticky directories such as `/tmp`. Special files/FIFOs are opened nonblocking then rejected. File metadata is checked before/after reading. The reader never changes permissions, creates directories, copies credentials or writes configuration.

Use a distinct least-privilege service UID and trusted local filesystem, with independently provisioned installation identity, DB credentials and CA digest. Root and that UID are trusted; this does not defend against their compromise or a malicious mount administrator. Credential rotation, atomic config publication, audit, environment/launcher custody and service restarts require a separate accepted operational procedure. Do not reuse an old installation config for a fresh deployment.

## Platforms, tests and remaining work

Linux reader tests pass both as root and non-root UID 10001 with capabilities dropped, no network and read-only container root. Cases cover private load, environment conflict, JSON bounds/ambiguity, file/directory permission refusal, symlink ancestors/files, hardlinks and FIFO refusal. Full unit regression, race checks, vet and Linux/Windows cross-build pass. The three PostgreSQL/TLS/restore integration suites are explicitly skipped in this targeted offline run; their previous isolated results remain historical evidence, not rerun results.

Other OS file mode fails closed; Windows ACL custody is not inferred from POSIX mode bits or a cross-build. Environment mode is unchanged. There is no encrypted at-rest storage, DPAPI/keyring, secret manager, memory-erasure guarantee (the raw read buffer is cleared but parsed strings remain in process memory), installer, signed service, rotation/rollback or Windows runtime acceptance in this slice.
