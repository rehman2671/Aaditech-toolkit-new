# R0 foundation contract and targeted verification

30 November 2026. Foundation contracts, path-validation fixes and isolated tests. No host, live database, service, trust store or domain-policy changes.

## Deliverables

[FOUNDATION-ATOMIC-CONTRACTS.csv](FOUNDATION-ATOMIC-CONTRACTS.csv) decomposes the first foundation slices into 20 fresh-deployment contracts (R0-C001–020) and 18 native-agent contracts (R1-C001–018). Each has parent requirement IDs, one observable obligation, acceptance condition, phase, accountable function and source contract. All remain PLANNED, with no accepted environment. Named owners and implementation/test links must be attached when a slice is assigned; role names are not approvals. Later phases still require their own atomic decomposition.

These contracts preserve zero old data, independent identities, ordinary TLS, non-destructive resource isolation, migration custody, restore validation, native service, PowerShell-blocked compatibility, bounded durable queue and signed updates. Typed software/repair execution is an R4 dependent contract, not a prerequisite for the first minimal native heartbeat slice.

## Actual targeted run

Node v24.19.0, Windows, existing `AadiTech-source` dependency installation. Five initial test files plus six directly relevant implementation anchors were compared with fresh-server source using normalized-content hashes; all eleven matched. This does not establish equality of every transitive dependency or installed binary. The fresh worktree has no node_modules; dependencies were not installed or copied into its handoff archive.

Command executed from `AadiTech-source`:

```powershell
& .\node_modules\.bin\vitest.cmd run tests/unit/initialize-fresh-mysql-schema.test.js tests/unit/initialize-fresh-compose-environment.test.js tests/unit/installation-identity.test.js tests/unit/lan-host-preflight.test.js tests/unit/fresh-runtime-storage.test.js --reporter=json --outputFile=../regression-evidence/r0-foundation-vitest.json
```

Result: **197 total; 164 passed; 3 failed; 30 pending/skipped; exit 1**. This is not a green run. Full local raw report is retained under `regression-evidence/r0-foundation-vitest.json`; the portable redacted [result summary](R0-FOUNDATION-RESULTS.json) records suites, source matching and defects.

Passing suites: fresh MySQL schema validation, installation identity and LAN host preflight. This means their executed assertions passed; it does not mean every platform-specific assertion ran or an actual fresh installation passed.

Failures:

| Defect | Original failure | Correction / remaining work |
|---|---|---|
| R0-BUG-01 | Runtime storage policy rejects Linux `/private/...` fixture on Windows | Pure Linux-path contract currently uses host-native path validation. Define remote/reference validation versus actual host execution boundaries |
| R0-BUG-02 | Expected Linux Docker volume mountpoint differs from host-native Windows path construction | Use explicit target-platform path semantics only after ensuring mutation remains Linux/custody gated; test traversal/separator attacks |
| R0-BUG-03 | Compose environment policy rejects Linux path fixture on Windows | Same host/reference boundary issue; do not advertise native Windows installer support from Linux adapters |

Do not fix these by accepting arbitrary paths, weakening private-file checks or suppressing failing tests. A correct patch needs positive and negative target-platform path tests and must retain execution-host restrictions. The three Linux target validators now use explicit POSIX path operations and reject backslash paths. Existing Linux-only mutation guards remain; resource provisioning now also rejects non-Linux before lock/Docker access. Added positive/negative contract coverage and early host-rejection tests. Linux runtime semantics for canonical valid paths are preserved; filesystem custody checks are unchanged.

## Next implementation boundary

1. Validate the corrected Linux target path contracts under Linux CI and disposable filesystem/custody fixtures; the Windows contract run alone cannot accept Linux deployment.
2. Obtain DEC-001 architecture selection and DEC-002/003 scope/service design before architecture-dependent installer/native agent implementation. Existing options and impact are in the owner packet; no new approval is inferred.
3. Implement and verify the minimal native service slice, then expand collectors/dossiers. A new physical deployment remains unaccepted until its separate matrix passes.

No production date follows from this run. The initial three failures are fixed at targeted contract level; skipped platform coverage, architecture decisions and physical acceptance remain explicit open work.

## Corrected run

After the fixes, reran the original five suites plus `tests/unit/provision-fresh-compose-resources.test.js`. Report: `regression-evidence/r0-foundation-vitest-final.json`. **243 total; 213 passed; 0 failed; 30 pending/skipped; exit 0.** Thirteen directly relevant source/test anchors match the handoff source, with hashes retained in the result summary. No coverage threshold was changed. This is a focused suite, not full CI, physical installation or native Windows server support. Raw initial failure evidence is retained.
