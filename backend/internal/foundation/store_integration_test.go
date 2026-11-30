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
		store, e := Open(ctx, Config{DatabaseURL: u.String(), InstallationID: testID})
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
		if s.Ready(ctx) == nil {
			t.Fatal("uninitialized database ready")
		}
		if e := s.Initialize(ctx); e != nil {
			t.Fatal(e)
		}
		if e := s.Ready(ctx); e != nil {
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
		if e := s.Ready(ctx); e != nil {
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
		if s.Ready(ctx) == nil || s.Initialize(ctx) == nil {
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
		if e := s.Ready(ctx); e != nil {
			t.Fatal(e)
		}
	})
}
