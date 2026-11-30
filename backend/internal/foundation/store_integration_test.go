package foundation

import (
	"context"
	"crypto/rand"
	"fmt"
	"github.com/jackc/pgx/v5"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestPostgreSQLFoundation(t *testing.T) {
	raw := os.Getenv("AADITECH_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("disposable PostgreSQL integration URL not supplied")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	admin, e := pgx.Connect(ctx, raw)
	if e != nil {
		t.Fatal("test database unavailable")
	}
	defer admin.Close(ctx)
	fresh := func(t *testing.T) *Store {
		b := make([]byte, 8)
		if _, e := rand.Read(b); e != nil {
			t.Fatal(e)
		}
		name := fmt.Sprintf("aaditech_test_%x", b)
		quoted := pgx.Identifier{name}.Sanitize()
		if _, e := admin.Exec(ctx, "CREATE DATABASE "+quoted); e != nil {
			t.Fatal("create disposable database failed")
		}
		u, e := url.Parse(raw)
		if e != nil {
			t.Fatal(e)
		}
		u.Path = "/" + name
		store, e := Open(ctx, Config{DatabaseURL: u.String(), InstallationID: testID, Lab: true})
		if e != nil {
			t.Fatal(e)
		}
		t.Cleanup(func() {
			store.Close()
			clean, stop := context.WithTimeout(context.Background(), 5*time.Second)
			defer stop()
			if _, e := admin.Exec(clean, "DROP DATABASE "+quoted+" WITH (FORCE)"); e != nil {
				t.Error("disposable database cleanup failed")
			}
		})
		return store
	}
	t.Run("empty initialization and identity fencing", func(t *testing.T) {
		s := fresh(t)
		if s.Verify(ctx) == nil {
			t.Fatal("uninitialized database ready")
		}
		if e := s.Initialize(ctx); e != nil {
			t.Fatal(e)
		}
		if e := s.Verify(ctx); e != nil {
			t.Fatal(e)
		}
		if e := s.Initialize(ctx); e != nil {
			t.Fatal("same identity rerun failed", e)
		}
		s.identity = "22345678-1234-4234-8234-123456789abc"
		if e := s.Initialize(ctx); e == nil || !strings.Contains(e.Error(), "identity_mismatch") {
			t.Fatal("wrong identity accepted", e)
		}
		s.identity = testID
		if e := s.Verify(ctx); e != nil {
			t.Fatal("original identity changed", e)
		}
		var n int
		if e := s.pool.QueryRow(ctx, "SELECT count(*) FROM pg_tables WHERE schemaname='aaditech'").Scan(&n); e != nil || n != 2 {
			t.Fatal("unexpected business tables/seeds", n, e)
		}
	})
	t.Run("refuse occupied database without mutation", func(t *testing.T) {
		s := fresh(t)
		if _, e := s.pool.Exec(ctx, "CREATE TABLE public.keep_me(id integer); INSERT INTO public.keep_me VALUES(7)"); e != nil {
			t.Fatal(e)
		}
		if e := s.Initialize(ctx); e == nil || e.Error() != "database_not_empty" {
			t.Fatal(e)
		}
		var n int
		if e := s.pool.QueryRow(ctx, "SELECT id FROM public.keep_me").Scan(&n); e != nil || n != 7 {
			t.Fatal("foreign data changed")
		}
		var exists bool
		s.pool.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='aaditech')").Scan(&exists)
		if exists {
			t.Fatal("partial initialization")
		}
	})
	t.Run("refuse non-system pg-prefixed schema", func(t *testing.T) {
		s := fresh(t)
		if _, e := s.pool.Exec(ctx, "CREATE SCHEMA pgx_owned"); e != nil {
			t.Fatal(e)
		}
		if e := s.Initialize(ctx); e == nil || e.Error() != "database_not_empty" {
			t.Fatal("foreign namespace accepted", e)
		}
	})
	t.Run("checksum tamper refuses readiness and rerun", func(t *testing.T) {
		s := fresh(t)
		if e := s.Initialize(ctx); e != nil {
			t.Fatal(e)
		}
		if _, e := s.pool.Exec(ctx, "UPDATE aaditech.schema_migrations SET checksum='tampered'"); e != nil {
			t.Fatal(e)
		}
		if s.Verify(ctx) == nil || s.Initialize(ctx) == nil {
			t.Fatal("tampered journal accepted")
		}
	})
	t.Run("concurrent initialization creates one identity", func(t *testing.T) {
		s := fresh(t)
		var wg sync.WaitGroup
		errs := make(chan error, 2)
		for range 2 {
			wg.Add(1)
			go func() { defer wg.Done(); errs <- s.Initialize(ctx) }()
		}
		wg.Wait()
		close(errs)
		for e := range errs {
			if e != nil {
				t.Fatal(e)
			}
		}
		if e := s.Verify(ctx); e != nil {
			t.Fatal(e)
		}
	})

	t.Run("contended migration lock is bounded and retryable", func(t *testing.T) {
		s := fresh(t)
		holder, e := s.pool.Begin(ctx)
		if e != nil {
			t.Fatal(e)
		}
		defer holder.Rollback(context.Background())
		if _, e = holder.Exec(ctx, "SELECT pg_advisory_xact_lock(1647329011)"); e != nil {
			t.Fatal(e)
		}
		started := time.Now()
		e = s.Initialize(ctx)
		elapsed := time.Since(started)
		if e == nil || e.Error() != "migration_lock_unavailable" || elapsed > 4*time.Second {
			t.Fatal("lock deadline not enforced", e, elapsed)
		}
		if e = holder.Rollback(ctx); e != nil {
			t.Fatal(e)
		}
		var exists bool
		if e = s.pool.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='aaditech')").Scan(&exists); e != nil || exists {
			t.Fatal("lock failure left partial schema")
		}
		if e = s.Initialize(ctx); e != nil {
			t.Fatal("retry failed", e)
		}
	})
	t.Run("DDL failure rolls back whole migration then retry succeeds", func(t *testing.T) {
		s := fresh(t)
		// Fault injection is confined to this random disposable test DB. A catalog
		// function avoids making public occupied before the migration starts.
		_, e := s.pool.Exec(ctx, `CREATE FUNCTION pg_catalog.aaditech_test_fail_ddl() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN IF EXISTS(SELECT 1 FROM pg_event_trigger_ddl_commands() WHERE object_identity='aaditech.installation_identity') THEN RAISE EXCEPTION 'disposable injected DDL failure'; END IF; END $$; CREATE EVENT TRIGGER aaditech_test_fail_ddl ON ddl_command_end EXECUTE FUNCTION pg_catalog.aaditech_test_fail_ddl()`)
		if e != nil {
			t.Fatal("fault fixture failed", e)
		}
		if e = s.Initialize(ctx); e == nil || e.Error() != "migration_failed" {
			t.Fatal("fault not rejected", e)
		}
		var exists bool
		if e = s.pool.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='aaditech')").Scan(&exists); e != nil || exists {
			t.Fatal("failed DDL left partial migration")
		}
		if _, e = s.pool.Exec(ctx, "DROP EVENT TRIGGER aaditech_test_fail_ddl; DROP FUNCTION pg_catalog.aaditech_test_fail_ddl()"); e != nil {
			t.Fatal(e)
		}
		if e = s.Initialize(ctx); e != nil {
			t.Fatal("retry after rollback failed", e)
		}
		if e = s.Verify(ctx); e != nil {
			t.Fatal(e)
		}
	})
	t.Run("unknown migration version refused without repair", func(t *testing.T) {
		s := fresh(t)
		if e := s.Initialize(ctx); e != nil {
			t.Fatal(e)
		}
		if _, e := s.pool.Exec(ctx, "INSERT INTO aaditech.schema_migrations(version,checksum) VALUES(2,'unknown')"); e != nil {
			t.Fatal(e)
		}
		if s.Verify(ctx) == nil || s.Initialize(ctx) == nil {
			t.Fatal("future version accepted")
		}
		var n int
		if e := s.pool.QueryRow(ctx, "SELECT count(*) FROM aaditech.schema_migrations").Scan(&n); e != nil || n != 2 {
			t.Fatal("unknown history was modified")
		}
	})
	t.Run("restricted runtime role and privilege drift", func(t *testing.T) {
		b := make([]byte, 12)
		if _, e := rand.Read(b); e != nil {
			t.Fatal(e)
		}
		role := fmt.Sprintf("aaditech_runtime_%x", b)
		password := fmt.Sprintf("%x", b)
		quoted := pgx.Identifier{role}.Sanitize()
		if _, e := admin.Exec(ctx, "CREATE ROLE "+quoted+" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '"+password+"'"); e != nil {
			t.Fatal("test role setup failed")
		}
		t.Cleanup(func() {
			if _, e := admin.Exec(ctx, "DROP ROLE "+quoted); e != nil {
				t.Error("test role cleanup failed")
			}
		})
		s := fresh(t)
		if e := s.Initialize(ctx); e != nil {
			t.Fatal(e)
		}
		if e := s.Ready(ctx); e == nil || e.Error() != "runtime_role_not_restricted" {
			t.Fatal("owner considered runtime-ready", e)
		}
		database := pgx.Identifier{s.pool.Config().ConnConfig.Database}.Sanitize()
		for _, sql := range []string{"REVOKE ALL ON DATABASE " + database + " FROM PUBLIC", "REVOKE CREATE ON SCHEMA public FROM PUBLIC", "GRANT CONNECT ON DATABASE " + database + " TO " + quoted, "GRANT USAGE ON SCHEMA aaditech TO " + quoted, "GRANT SELECT ON aaditech.schema_migrations,aaditech.installation_identity TO " + quoted} {
			if _, e := s.pool.Exec(ctx, sql); e != nil {
				t.Fatal("runtime grant setup failed")
			}
		}
		u, _ := url.Parse(raw)
		u.Path = "/" + s.pool.Config().ConnConfig.Database
		u.User = url.UserPassword(role, password)
		runtime, e := Open(ctx, Config{DatabaseURL: u.String(), InstallationID: testID, Lab: true})
		if e != nil {
			t.Fatal(e)
		}
		defer runtime.Close()
		if e := runtime.Ready(ctx); e != nil {
			t.Fatal(e)
		}
		if e := runtime.Initialize(ctx); e == nil || e.Error() != "initialization_role_required" {
			t.Fatal("runtime initialization not fenced", e)
		}
		for _, sql := range []string{"CREATE TABLE public.forbidden(id integer)", "CREATE TABLE aaditech.forbidden(id integer)", "UPDATE aaditech.installation_identity SET installation_id=installation_id", "DELETE FROM aaditech.schema_migrations", "TRUNCATE aaditech.installation_identity", "CREATE TEMP TABLE forbidden(id integer)"} {
			if _, e := runtime.pool.Exec(ctx, sql); e == nil {
				t.Fatal("runtime mutation permitted")
			}
		}
		// A column-only UPDATE grant must also be detected, not only table grants.
		if _, e := s.pool.Exec(ctx, "GRANT UPDATE(installation_id) ON aaditech.installation_identity TO "+quoted); e != nil {
			t.Fatal(e)
		}
		if e := runtime.Ready(ctx); e == nil || e.Error() != "runtime_role_not_restricted" {
			t.Fatal("column write privilege not detected", e)
		}
		if _, e := s.pool.Exec(ctx, "REVOKE UPDATE(installation_id) ON aaditech.installation_identity FROM "+quoted); e != nil {
			t.Fatal(e)
		}
		if e := runtime.Ready(ctx); e != nil {
			t.Fatal(e)
		}
		if _, e := s.pool.Exec(ctx, "GRANT TEMPORARY ON DATABASE "+database+" TO "+quoted); e != nil {
			t.Fatal(e)
		}
		if e := runtime.Ready(ctx); e == nil {
			t.Fatal("temporary table permission not detected")
		}
		if _, e := s.pool.Exec(ctx, "REVOKE TEMPORARY ON DATABASE "+database+" FROM "+quoted); e != nil {
			t.Fatal(e)
		}
		if _, e := s.pool.Exec(ctx, "GRANT pg_read_all_data TO "+quoted); e != nil {
			t.Fatal(e)
		}
		if e := runtime.Ready(ctx); e == nil {
			t.Fatal("role membership escalation not detected")
		}
		if _, e := s.pool.Exec(ctx, "REVOKE pg_read_all_data FROM "+quoted); e != nil {
			t.Fatal(e)
		}
		if e := runtime.Ready(ctx); e != nil {
			t.Fatal(e)
		}

	})

}
