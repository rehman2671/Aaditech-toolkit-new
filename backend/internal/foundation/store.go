package foundation

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"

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
	pc, e := pgxpool.ParseConfig(c.DatabaseURL)
	if e != nil {
		return nil, errors.New("database_configuration_rejected")
	}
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
	tx, e := s.pool.BeginTx(ctx, pgx.TxOptions{})
	if e != nil {
		return errors.New("database_unavailable")
	}
	defer tx.Rollback(ctx)
	if e = serverVersion(ctx, tx); e != nil {
		return e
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

func (s *Store) Ready(ctx context.Context) error {
	tx, e := s.pool.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
	if e != nil {
		return errors.New("database_unavailable")
	}
	defer tx.Rollback(ctx)
	if e = serverVersion(ctx, tx); e != nil {
		return e
	}
	if e = s.verify(ctx, tx); e != nil {
		return e
	}
	if e = tx.Commit(ctx); e != nil {
		return fmt.Errorf("database_read_unconfirmed")
	}
	return nil
}
