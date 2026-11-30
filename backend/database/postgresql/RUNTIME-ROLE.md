# Foundation runtime role contract

G1 engineering policy `foundation_readonly_v1`, 1 December 2026. This is not a complete production role installer. Apply only to a newly provisioned, exclusively controlled dedicated target database; never change privileges on an unrelated/live database from this reference.

Initialization and runtime use **different credentials**. `init-empty` requires CREATE on the dedicated database and explicit operator invocation. `serve` should use a role with only CONNECT, USAGE on `aaditech`, and SELECT on the two foundation tables. HTTP readiness rejects database owners/admin capabilities, role memberships, CREATE/TEMPORARY on the database, CREATE in public/aaditech and foundation table/column mutation privileges. Metadata `Verify` is for operator tooling; runtime readiness uses `Ready`, which additionally enforces this role policy.

An administrator must provision a distinct role under controlled credential custody. The required actions, with correctly quoted installation-specific identifiers, are:

1. Create a new LOGIN role without SUPERUSER, CREATEDB, CREATEROLE, REPLICATION or BYPASSRLS. Do not adopt an existing role or put a password in a shell command, SQL history or log.
2. On the new dedicated database, remove PUBLIC database grants including TEMPORARY, and PUBLIC CREATE on public schema. Do not grant the runtime role membership in broader roles. Keep the initialization role's credentials outside the service environment.
3. Grant CONNECT on this dedicated database, USAGE on schema `aaditech`, SELECT on `aaditech.schema_migrations` and `aaditech.installation_identity`. Grant no writes, schema ownership or grant options.
4. Configure the runtime connection with that role, ordinary verified TLS outside explicit loopback-only lab mode, and the independently protected installation identity. Verify readiness and denied writes. A wrong/overprivileged runtime role must remain not ready, rather than be automatically downgraded or granted permissions.

No CLI auto-grants privileges or creates production roles in this slice. The fixture creates random roles/databases only inside disposable PostgreSQL. Future business-table writers need an explicit versioned role policy with bounded table rights and new tests; do not bypass this gate to add G2 functionality.

This check is deliberately conservative, not a full PostgreSQL security audit. It targets the foundation role's declared capabilities/tables; external DBA changes, dangerous extension/functions, credentials, network access and platform isolation still require deployment/security review. Privilege observation is not a lock against a concurrent DBA changing grants. PostgreSQL permissions enforce the actual write denials; readiness only observes policy conformity.

Function semantics were checked against [PostgreSQL 16 access-privilege inquiry functions](https://www.postgresql.org/docs/16/functions-info.html#FUNCTIONS-INFO-ACCESS-TABLE).
