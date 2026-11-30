# AadiTech — cumulative local completion MC-LOCAL-01 through MC-LOCAL-09

**Status:** Source changeset pending integrated acceptance, pinned to commit `bca2b9d864d77edca5216d29928b5d6d6cb85272` (PR #124). Previous exact-head CI evidence in earlier validation reports remains unchanged: 3,759 tests / 152 files, 71.49% statement coverage, Windows MSI jobs skipped. That CI does not cover this changeset. No Git commit, push or CI trigger in this increment. This archive is not the complete repository, installer or production deployment artifact.

## MC-LOCAL-09 — on-demand enterprise report center (PR-021, PR-020, PR-018; SRC1-L195–L198)

- Thirteen report types: administrative asset inventory, alerts, advisory weighted health score with policy revision, hardware, disk, battery, Windows update observations, system health, device check-ins, software summary, installed software details, Windows/Office activation observations, and historical telemetry buckets. Existing tenant-scoped stores and collector normalizers are reused; no process-based software inference or external license attestation. Asset reports support site, department, group, tag, hostname and asset-tag filters; alerts support status, severity, device and search; software supports application/publisher filtering; history supports 1h/24h/7d/30d ranges for one current device identity. Other reports are paginated by device offset. Not all filters apply to all reports.
- JSON preview, formula-safe CSV, genuine XLSX (OOXML ZIP with inline strings, two sheets for scope and data, numeric measurements retained), and paginated text PDF. No additional npm dependencies; uses Node built-in CRC32 and the existing pinned CSV escaping helper. PDF renders ASCII with visible Unicode codepoint escapes instead of embedding a font. XLSX preserves ordinary Unicode text. Unknown values remain null/blank or explicitly unknown. Reports include requested page or history range, filters, next cursor, generation time and non-attestation flags. No hidden claim that a page covers the entire fleet; preview and download are separate queries, not an immutable snapshot. The bounded 2 MiB normalized response, 1,600 rows, 16 MiB XLSX and 100-page PDF limits fail rather than silently truncate; large detail reports may need a smaller device page or summary.
- Current-workspace RBAC: SUPER_ADMIN/OPERATOR formatted downloads; MONITORING JSON previews; activation evidence restricted to SUPER_ADMIN. JSON is readable data and cannot prevent a viewer copying or saving it. These permissions apply to the new report center only; existing dedicated endpoints retain their prior permissions. No new raw license keys, personal owner/assignee labels or alert free-text columns in report exports. Existing async audit records formatted export events but is not a transactionally durable export receipt. No saved report files, background jobs, recipients or external transmission.
- Portal Reports view includes type-specific filters, preview, pagination, authenticated downloads, and authenticated access to existing per-device event exports. Existing API aliases and other views remain available. No claims of complete network/application-usage/security report parity, offline-device lifecycle state, independently verified compliance or actual installed patch success.

## Local verification

- Previous cumulative source suite rerun: 712 Node checks + 12 Python/SQLite queue checks = 724 passed.
- New report-center suite: **54 Node checks passed**, including 13 actual SQLite source-query projection cases, filter/pagination, role denial, foreign device and stale credential rejection, policy revision, limits, formula protection, route adapter and VM portal checks. SQLite adapts MySQL-specific time, hash and JSON functions; no live MySQL execution claimed.
- Four independent generated file reader checks passed: Python ZIP CRC/XML verification, openpyxl XLSX readback and type checks, multi-page pdftotext extraction, Python CSV parser readback. CSV tests use the exact pinned `safe-csv-export.js` fixture (Git blob `d43a267b3958d18e907d9a6591a04cf6d67d2ad9`); transformed repo tests use the existing real helper. These checks validate generated file contents, not a visual or native Microsoft Office acceptance run.
- Final cumulative rerun: **766 Node checks + 12 queue checks + 4 file-reader checks = 782 passed, 0 failed** (58 new checks). See `mc09-report-test-results.txt`, `mc09-cumulative-node-results.txt`, `mc09-cumulative-queue-results.txt`, `mc09-format-readback-results.txt`. Source, portal and apply script syntax checked. Three source integration anchors verified against pinned repository; no full-repository transformation or Express integration executed.
- Previous 08 source modules and test files retained byte-for-byte; previous README preserved as `MC-LOCAL-08-README.md`. Five existing project tracking documents receive additive evidence entries through the cumulative transformer. No original requirements, dependency edges, acceptance gates or owner decisions changed. 50–100 independent development tasks target not achieved; regression checks are not product tasks.

## Remaining blockers and decisions

Scheduled report execution, durable job leases, authorized delivery recipients, privacy/retention policy and full coverage of network/application-usage/security and lifecycle reports are not implemented by this increment. PDF native Unicode rendering and Office/browser acceptance remain pending. Full persistent checkout is unavailable; the local workspace is an extracted cumulative changeset only. GitHub direct hostname resolution remains unavailable. Local Node 22 was used; repository-required Node 24, MySQL, Express, browser, PowerShell, Windows/MSI and LAN acceptance remain open. DEC-001–005 and signed privileged patch execution remain unresolved. Remote source and tracking files unchanged. Do not publish or claim production readiness without integrated validation and owner acceptance.

## Apply once to clean exact baseline (not over a previous package)

The cumulative transformer verifies exact HEAD and pinned source blob hashes before writing, checks unique source anchors and syntax, and attempts restoration on normal write failures (not crash-atomic). No network, commit or push operations. Do not reset existing work automatically. Use required Node 24.

```powershell
node .\aaditech-completion-code-09\apply.mjs "C:\Projects\AadiTech" --check
node .\aaditech-completion-code-09\apply.mjs "C:\Projects\AadiTech"
Set-Location "C:\Projects\AadiTech"
git diff --check
npm ci
npx vitest run --coverage
node --test tests/license-evidence-query.test.mjs tests/ticket-workflow-sql.test.mjs tests/fleet-evidence-local.test.mjs tests/patch-maintenance-local.test.mjs tests/health-policy-local.test.mjs tests/alert-operations-local.test.mjs tests/asset-registry-local.test.mjs tests/report-center-local.test.mjs
python tests/agent-queue-completion.test.py
python tests/report-center-format-readback.py
```

Independent format-reader checks require Python openpyxl and pdftotext. Run full integrated acceptance in the correct environments before publishing a consolidated milestone.
