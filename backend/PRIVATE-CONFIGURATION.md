# Private foundation configuration — Linux and Windows engineering slices

1 December 2026; IMPLEMENTED_UNACCEPTED. Parents: NFR-01, PR-006, R0-C010. This is owner/service-access-controlled plaintext input, not an encrypted vault, provisioning tool or production service acceptance.

Set only `AADITECH_GO_CONFIG_FILE` to an absolute canonical path such as `/etc/aaditech/foundation/config.json` on Linux or `C:\ProgramData\AadiTech\foundation\config.json` on Windows. Remove all six legacy `AADITECH_GO_*` input variables listed in the README: mixing file and environment inputs fails, even if values match. No secret is accepted in command arguments. The existing environment-only mode remains available when no file path is selected.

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

This is a Linux-path placeholder schema example, not a runnable configuration; Windows CA paths must use canonical local-drive paths. Omit both CA fields to use system roots. Optional `lab` defaults false; true permits only the existing explicit numeric-loopback TLS-disabled test boundary. A private file does not weaken URL, identity, CA or listener validation. Unknown/duplicate/case-alias keys, null values, wrong types, unsupported versions, trailing JSON and invalid UTF-8 fail without printing content or parse details.

## Linux custody checks

The file must be a regular single-link file, owned by effective service UID, mode 0600, with 1–65,536 bytes. Its immediate directory must be owned by the same UID, mode 0700. Descriptor-relative traversal rejects symlinks in every component. Other ancestors must belong to root or this UID and cannot be group/world writable, except root-owned sticky directories such as `/tmp`. Special files/FIFOs are opened nonblocking then rejected. File metadata is checked before/after reading. The reader never changes permissions, creates directories, copies credentials or writes configuration.

Use a distinct least-privilege service UID and trusted local filesystem, with independently provisioned installation identity, DB credentials and CA digest. Root and that UID are trusted; this does not defend against their compromise or a malicious mount administrator. Credential rotation, atomic config publication, audit, environment/launcher custody and service restarts require a separate accepted operational procedure. Do not reuse an old installation config for a fresh deployment.

## Windows native custody profile

No PowerShell, external ACL command, extra Go module or policy override is used by the reader. It uses native held file handles and security descriptors. Both file and immediate parent must be owned by the current process account SID, with a protected non-null DACL containing at most 64 ordinary explicit allow ACEs. Only that SID, LocalSystem and BUILTIN Administrators may be trustees. Inherited ACEs, deny/object/callback ACE profiles and other trustees are rejected conservatively. Administrators and LocalSystem are trusted privileged principals; this is not protection from them.

Every path component is opened with open-reparse-point semantics and checked for disk type/reparse attributes; ancestors are held without delete sharing during traversal. The file is held without write/delete sharing. The reader rejects junctions/reparse points, multiple hardlinks, directories in the file position, shared writers, UNC/device/alternate-stream/ambiguous paths and unbounded/non-regular input. Size/identity/write-time/link count and ACL are checked around the read. Only canonical fixed-local-drive paths are admitted (mapped network/removable roots fail); even legitimate reparse-based deployment layouts are unsupported. The reader does not set any ACL or create configuration.

A separately reviewed provisioner must create the service account's private directory and protected file ACLs. Current interactive account tests do not prove NETWORK SERVICE, domain service-account or managed-host acceptance. A UID/SID ownership mismatch fails; never grant Everyone read or weaken enterprise application-control policy to make loading succeed. Windows fixture tests use a native security-descriptor provisioner and a disposable junction; their fixture-only cmd invocation is not a reader/runtime dependency.

Native API references: [GetSecurityInfo](https://learn.microsoft.com/en-us/windows/win32/api/aclapi/nf-aclapi-getsecurityinfo), [CreateFileW sharing/reparse flags](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createfilew), [security descriptor controls](https://learn.microsoft.com/en-us/windows/win32/api/securitybaseapi/nf-securitybaseapi-getsecuritydescriptorcontrol). These are implementation references, not certification.

## Platforms, tests and remaining work

Linux unit regression/race tests pass, and its prior non-root UID 10001 custody run remains recorded. Native Windows foundation tests pass on the current host, including valid protected input, public file/parent read grants, unprotected and null DACLs, concurrent writer/refusal/retry, hardlinks, junctions, input ambiguity and invalid paths. Linux and Windows vet/build pass. Windows tests were run in the normal host context because sandbox ACL virtualization introduced inherited trustees and blocked junction creation; the reader did not relax its policy. Only disposable fixture ACLs changed, and test cleanup removed those files.

The earlier focused offline runs skipped three PostgreSQL/TLS/restore suites; subsequent combined Linux and native Windows database results are recorded in the linked follow-up below. Windows runtime tests are not race-enabled; Linux race checks are separate. Parent/subtest events and overlapping OS checks are not additive accepted features.

Other OS file mode fails closed. Environment mode is unchanged. There is no encrypted at-rest storage, DPAPI/keyring, secret manager, memory-erasure guarantee (raw buffer clearing does not erase parsed strings), production ACL provisioner, installer, signed service, accepted rotation/rollback or production service-account acceptance in these slices.

The later [Windows database follow-up](database/postgresql/PRIVATE-CONFIG-INTEGRATION.md) now exercises this Windows private-file reader with actual TLS initialization and restricted runtime readiness. Two explicit fixture limitations remain: Windows restore tools and TLS CA-file symlink creation privilege. Set both TMP/TEMP for disposable native tests; no host policy change is part of this flow.
