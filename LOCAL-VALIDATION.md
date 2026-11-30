# Local validation commands

Windows portal and cross-platform tests:

    npm run lint
    node test-contract-validation.js
    npm test

The repository also includes Linux deployment policy tests with literal POSIX paths and Linux filesystem custody expectations. Run those on Linux; a Windows failure is not evidence of an unsafe deployment adapter. Do not disable guards or alter fixture confirmations to force acceptance.

The local portal binds to 127.0.0.1:3000. SERVER_HOST currently serves both bind-address and agent-origin configuration; remote agent deployment requires separating those concerns, trusted HTTPS, an approved signed installer and actual endpoint acceptance. The readiness page deliberately does not generate insecure agent installation commands.

Verified final run: Linux Node 24 isolated container, 156 suites and 4035 tests passed, coverage gates passed (statements 71.13%, functions 80.40%, lines 77.01%). Ephemeral secrets supplied by ../regression-evidence/linux-test-runner.cjs. Native Windows test result still includes Linux-path fixture failures; use Linux for the complete platform suite.
