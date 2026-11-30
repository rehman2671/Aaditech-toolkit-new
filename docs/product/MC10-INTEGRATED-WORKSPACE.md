# MC10 consolidated integration — 2026-11-27

**Local source milestone; not a release.** The complete source archive was available and integrated. No new product development requirements were closed; 50–100 target not achieved in this integration turn. No acceptance state was advanced. No Git commit, push, or CI trigger. The source archive is not a Git checkout.

## Provenance and decisions

- Expected commit `bca2b9d864d77edca5216d29928b5d6d6cb85272`; expected raw Git tree `f42e371fa291be8a393db934899be48e58d96390` (845 files / 73 subdirectories).
- Original archive raw tree `6df52b0c25c8df31abe2b9099821699eb9f56737`. Six batch/command files contained CRLF. Normalizing all six did not match. Testing the finite set of 64 subsets found the exact expected tree by normalizing only these five: `Setup-Wizard.bat`, `Toolkit-Menu.bat`, `Scripts/Run-QuickCheck.bat`, `Enterprise/agent/run-agent-once.cmd`, `Enterprise/agent/uninstall-agent.cmd`. `Enterprise/agent/install-agent.cmd` retained its original CRLF. The original uploaded archives remain unchanged.
- Unmodified MC10 applier `--archive --check`, then `--archive`, both verified the exact tree and all 14 pinned input files before applying 49 files. No gate was bypassed.
- Initial integrated Node run 541/542: a second occurrence of the patch-maintenance standalone portal fixture path was not transformed. Corrected the test to extract the actual integrated portal section with anchor validation. No application behavior changed by this correction.

## Fresh regression evidence

| Check | Result |
|---|---|
| Integrated native Node tests | 542/542 |
| Three completion test files with temporary Vitest import replaced by node:test (267 checks) | 267/267 |
| Combined Node run | 809/809 |
| Python/SQLite agent queue | 12/12 |
| Independent CSV/XLSX/PDF/ZIP reader | 4/4 |
| Full inline portal JavaScript syntax | PASS |
| Dependency install (`npm ci --offline --no-audit --no-fund`) | BLOCKED: uncached zod 4.6.7 and Node 22 vs required 24 |

Combined 825 fresh checks. Temporary test copies were deleted; committed-style Vitest test files remain unchanged. Tests use SQLite dialect adapters and VM portal rendering where documented, not live MySQL/browser. Original package regression logs are retained in the companion evidence directory; previous full CI and repository coverage are historical only. The generated `project-index.json`, `project-state.json` and `project-progress.json` are unchanged historical metadata, not refreshed against a fictitious Git HEAD.

## Next gate (not more isolated feature packages)

1. Transfer the consolidated patch onto the exact real Git checkout using `git apply --check` before applying; do not reset or overwrite other work. Use Node 24 and cached/network-accessible locked npm dependencies. Run `npm ci`, `npm run lint`, `npm test`, and the nine integrated native Node test files (`node --test tests/*.test.mjs`), then both Python tests.
2. Run real MySQL/Express integration, portal browser verification, PowerShell and signed Windows MSI install/upgrade/service acceptance; test multi-replica schedules, physical device telemetry and failure recovery. No production credentials, physical acceptance, or signing custody provided here.
3. Obtain DEC-001 through DEC-005 owner approvals; preserve Go/PostgreSQL original scope until formally amended. Remaining physical execution, asset lifecycle, full fleet reports, external delivery, and governance stay pending. Publish only a consolidated verified milestone after these checks, not this archive.
