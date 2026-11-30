package foundation

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rehman2671/Aaditech-toolkit-new/backend/database/postgresql"
)

// A separate PostgreSQL migration lineage: never execute MySQL migration files.
var migration = postgresql.FoundationSQL()

func digest() string { s := sha256.Sum256([]byte(migration)); return hex.EncodeToString(s[:]) }

type Store struct {
	pool     *pgxpool.Pool
	identity string
}

func Open(ctx context.Context, c Config) (*Store, error) {
	validated, e := validateConfig(c)
	if e != nil {
		return nil, e
	}
	c = validated
	pc, e := pgxpool.ParseConfig(c.DatabaseURL)
	if e != nil {
		return nil, errors.New("database_configuration_rejected")
	}
	tlsConfig, e := databaseTLS(c)
	if e != nil {
		return nil, e
	}
	pc.ConnConfig.TLSConfig = tlsConfig
	pc.ConnConfig.Fallbacks = nil
	pc.MaxConns = 4
	pc.MinConns = 0
	// Ambient PG* options must not select a schema or role for this connection.
	pc.ConnConfig.RuntimeParams = map[string]string{"application_name": "aaditech-go-foundation", "search_path": "pg_catalog"}
	pc.ConnConfig.ConnectTimeout = 3 * 1e9
	p, e := pgxpool.NewWithConfig(ctx, pc)
	if e != nil {
		return nil, errors.New("database_unavailable")
	}
	return &Store{pool: p, identity: c.InstallationID}, nil
}
func (s *Store) Close() { s.pool.Close() }

func serverVersion(ctx context.Context, tx pgx.Tx) error {
	var v int
	if e := tx.QueryRow(ctx, "SELECT current_setting('server_version_num')::integer").Scan(&v); e != nil || v < 160000 || v >= 170000 {
		return errors.New("unsupported_postgresql_version")
	}
	return nil
}

// Initialize is an explicit operator action, never invoked by HTTP or serve.
// All checks and DDL are in one transaction protected by a transaction lock.
func (s *Store) Initialize(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	tx, e := s.pool.BeginTx(ctx, pgx.TxOptions{})
	if e != nil {
		return errors.New("database_unavailable")
	}
	defer rollback(tx)
	// Transaction-local limits cannot leak into pooled runtime connections.
	if _, e = tx.Exec(ctx, "SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='5s'"); e != nil {
		return errors.New("initialization_limits_failed")
	}
	if e = serverVersion(ctx, tx); e != nil {
		return e
	}
	var mayInitialize bool
	if e = tx.QueryRow(ctx, "SELECT has_database_privilege(current_database(), 'CREATE')").Scan(&mayInitialize); e != nil || !mayInitialize {
		return errors.New("initialization_role_required")
	}
	if _, e = tx.Exec(ctx, "SELECT pg_advisory_xact_lock(1647329011)"); e != nil {
		return errors.New("migration_lock_unavailable")
	}
	var exists bool
	if e = tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='aaditech')").Scan(&exists); e != nil {
		return errors.New("database_inspection_failed")
	}
	if exists {
		if e = s.verify(ctx, tx); e != nil {
			return e
		}
		if e = tx.Commit(ctx); e != nil {
			return errors.New("initialization_commit_unconfirmed")
		}
		return nil
	}
	var occupied bool
	const query = `SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname NOT IN ('public','information_schema') AND nspname !~ '^pg_') OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public') OR EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public') OR EXISTS(SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public') OR EXISTS(SELECT 1 FROM pg_extension WHERE extname<>'plpgsql')`
	if e = tx.QueryRow(ctx, query).Scan(&occupied); e != nil {
		return errors.New("database_inspection_failed")
	}
	if occupied {
		return errors.New("database_not_empty")
	}
	if _, e = tx.Exec(ctx, migration); e != nil {
		return errors.New("migration_failed")
	}
	if _, e = tx.Exec(ctx, "INSERT INTO aaditech.schema_migrations(version,checksum) VALUES(1,$1)", digest()); e != nil {
		return errors.New("migration_failed")
	}
	if _, e = tx.Exec(ctx, "INSERT INTO aaditech.installation_identity(installation_id) VALUES($1::uuid)", s.identity); e != nil {
		return errors.New("identity_initialization_failed")
	}
	if e = s.verify(ctx, tx); e != nil {
		return e
	}
	if e = tx.Commit(ctx); e != nil {
		return errors.New("initialization_commit_unconfirmed")
	}
	return nil
}

func (s *Store) verify(ctx context.Context, tx pgx.Tx) error {
	var count int
	var checksum string
	if e := tx.QueryRow(ctx, "SELECT count(*), min(checksum) FROM aaditech.schema_migrations WHERE version=1").Scan(&count, &checksum); e != nil || count != 1 || checksum != digest() {
		return errors.New("migration_identity_mismatch")
	}
	if e := tx.QueryRow(ctx, "SELECT count(*) FROM aaditech.schema_migrations").Scan(&count); e != nil || count != 1 {
		return errors.New("migration_version_mismatch")
	}
	var id string
	if e := tx.QueryRow(ctx, "SELECT installation_id::text FROM aaditech.installation_identity WHERE singleton=true").Scan(&id); e != nil || id != s.identity {
		return errors.New("installation_identity_mismatch")
	}
	return nil
}

// Verify checks foundation metadata for operator tooling, not runtime permissions.
func (s *Store) Verify(ctx context.Context) error {
	return s.check(ctx, false)
}

// Ready additionally enforces the read-only, non-owner foundation runtime role.
func (s *Store) Ready(ctx context.Context) error { return s.check(ctx, true) }

func (s *Store) check(ctx context.Context, runtime bool) error {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	tx, e := s.pool.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly, IsoLevel: pgx.RepeatableRead})
	if e != nil {
		return errors.New("database_unavailable")
	}
	defer rollback(tx)
	if e = serverVersion(ctx, tx); e != nil {
		return e
	}
	if e = s.verify(ctx, tx); e != nil {
		return e
	}
	if runtime {
		if e = verifyRuntimeRole(ctx, tx); e != nil {
			return e
		}
	}
	if e = tx.Commit(ctx); e != nil {
		return fmt.Errorf("database_read_unconfirmed")
	}
	return nil
}

// Runtime has only CONNECT, schema USAGE and SELECT on foundation tables.
// This deliberately conservative first-slice policy rejects role memberships.
func verifyRuntimeRole(ctx context.Context, tx pgx.Tx) error {
	var unsafe bool
	const roleQuery = `SELECT r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid) OR has_database_privilege(current_database(),'CREATE,TEMPORARY') OR has_schema_privilege('public','CREATE') OR has_schema_privilege('aaditech','CREATE') FROM pg_roles r WHERE r.rolname=current_user`
	if e := tx.QueryRow(ctx, roleQuery).Scan(&unsafe); e != nil || unsafe {
		return errors.New("runtime_role_not_restricted")
	}
	for _, table := range []string{"aaditech.schema_migrations", "aaditech.installation_identity"} {
		const privileges = `SELECT has_table_privilege($1,'SELECT'), has_table_privilege($1,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege($1,'INSERT,UPDATE,REFERENCES')`
		var readable, writable bool
		if e := tx.QueryRow(ctx, privileges, table).Scan(&readable, &writable); e != nil || !readable || writable {
			return errors.New("runtime_role_not_restricted")
		}
	}
	return nil
}

// Cleanup must still run after the request context expires. A bounded rollback
// returns a clean connection or causes pgx to discard it; never reuse an open tx.
func rollback(tx pgx.Tx) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = tx.Rollback(ctx)
}
