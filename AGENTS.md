# Deployment agent instructions

Planning and implementation: read `docs/SOURCE_OF_TRUTH.md`, `docs/roadmap/IMPLEMENTATION-ROADMAP.md`, `docs/roadmap/REQUIREMENTS.csv` and `docs/roadmap/DECISIONS.md` first. Preserve original source requirements; record atomic child contracts and acceptance evidence before marking any slice complete. Pending architecture decisions are not approvals.

For fresh installation work, read `FRESH-SERVER-START-HERE.md` and `docs/deployment/FRESH-SERVER-REQUIREMENTS.md` before changing the host. They are owner requirements and supplement the original product specification.

Never copy a previous installation's environment, certificates, database/volumes, endpoint identity/token, queues or setup flag. Prove zero devices before enrollment, then exactly one new authorized device. SQL factory seeds are test/demo history, not acceptable fresh fleet data. Do not use an unconditional wipe to clean an existing database.

Current endpoint software is PowerShell-dependent. Native signed Windows service, unattended remote software execution and automatic repair are pending requirements, not completed features. Do not bypass domain policy or fake implementation status. Keep fixture results separate from actual endpoint acceptance.

Legacy local-lab/startup helpers are references to the previous PC and are not a fresh-server installer. Inspect paths, domain policy, ports, TLS, runtime and database identity; use the fresh setup adapters only within their documented prerequisites. Preserve existing unrelated host services and state.
