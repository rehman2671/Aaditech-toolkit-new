package foundation

import (
	"context"
	"crypto/rand"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

// Run only inside the disposable PostgreSQL fixture with matching pg_dump/restore.
// Never give this test production credentials. No existing database is reused.
func TestFoundationRestore(t *testing.T) {
	raw := os.Getenv("AADITECH_RESTORE_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("disposable restore fixture not supplied")
	}
	for _, tool := range []string{"pg_dump", "pg_restore"} {
		if _, e := exec.LookPath(tool); e != nil {
			t.Fatal("PostgreSQL test tools required")
		}
	}
	u, e := url.Parse(raw)
	if e != nil || u.User == nil || !isLoopback(u.Hostname()) || u.Query().Get("sslmode") != "disable" {
		t.Fatal("isolated loopback lab fixture required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	admin, e := pgx.Connect(ctx, raw)
	if e != nil {
		t.Fatal("restore fixture unavailable")
	}
	t.Cleanup(func() { _ = admin.Close(context.Background()) })
	create := func() (*Store, string) {
		b := make([]byte, 8)
		if _, e := rand.Read(b); e != nil {
			t.Fatal(e)
		}
		name := fmt.Sprintf("aaditech_restore_%x", b)
		if _, e := admin.Exec(ctx, "CREATE DATABASE "+pgx.Identifier{name}.Sanitize()); e != nil {
			t.Fatal("create exclusive restore test DB failed")
		}
		v := *u
		v.Path = "/" + name
		s, e := Open(ctx, Config{DatabaseURL: v.String(), InstallationID: testID, Lab: true})
		if e != nil {
			t.Fatal(e)
		}
		t.Cleanup(func() {
			s.Close()
			c, end := context.WithTimeout(context.Background(), 5*time.Second)
			defer end()
			if _, e := admin.Exec(c, "DROP DATABASE "+pgx.Identifier{name}.Sanitize()+" WITH (FORCE)"); e != nil {
				t.Error("test database cleanup failed")
			}
		})
		return s, name
	}
	source, sourceName := create()
	target, targetName := create()
	broken, brokenName := create()
	if e := source.Initialize(ctx); e != nil {
		t.Fatal(e)
	}
	password, _ := u.User.Password()
	port := u.Port()
	if port == "" {
		port = "5432"
	}
	// Explicit fixture connection; ambient PG service/options cannot select a target.
	env := []string{"PATH=" + os.Getenv("PATH"), "PGHOST=" + u.Hostname(), "PGPORT=" + port, "PGUSER=" + u.User.Username(), "PGPASSWORD=" + password, "PGSSLMODE=disable", "PGCONNECT_TIMEOUT=3"}
	tool := func(name string, args ...string) bool {
		c := exec.CommandContext(ctx, name, args...)
		c.Env = env
		return c.Run() == nil
	}
	dump := filepath.Join(t.TempDir(), "foundation.dump")
	if !tool("pg_dump", "--format=custom", "--no-owner", "--no-privileges", "--schema=aaditech", "--file", dump, "--dbname", sourceName) {
		t.Fatal("foundation dump failed")
	}
	if !tool("pg_restore", "--single-transaction", "--exit-on-error", "--no-owner", "--no-privileges", "--dbname", targetName, dump) {
		t.Fatal("isolated restore failed")
	}
	if e := target.Verify(ctx); e != nil {
		t.Fatal("restored metadata invalid", e)
	}
	var equal bool
	// Preserve same-install identity and migration metadata; do not create business rows.
	var sourceStamp, targetStamp string
	const snapshot = `SELECT installation_id::text||'|'||created_at::text||'|'||(SELECT version::text||'|'||checksum||'|'||applied_at::text FROM aaditech.schema_migrations) FROM aaditech.installation_identity`
	if e := source.pool.QueryRow(ctx, snapshot).Scan(&sourceStamp); e != nil {
		t.Fatal(e)
	}
	if e := target.pool.QueryRow(ctx, snapshot).Scan(&targetStamp); e != nil || targetStamp != sourceStamp {
		t.Fatal("restored metadata differs")
	}
	target.identity = "22345678-1234-4234-8234-123456789abc"
	if e := target.Verify(ctx); e == nil || e.Error() != "installation_identity_mismatch" {
		t.Fatal("clone identity accepted")
	}
	target.identity = testID
	if _, e := target.pool.Exec(ctx, "UPDATE aaditech.schema_migrations SET checksum='tampered'"); e != nil {
		t.Fatal(e)
	}
	if e := target.Verify(ctx); e == nil || !strings.Contains(e.Error(), "migration_identity_mismatch") {
		t.Fatal("tampered restored journal accepted")
	}
	// Full archive header but truncated payload must fail atomically on a third DB.
	data, e := os.ReadFile(dump)
	if e != nil || len(data) < 256 {
		t.Fatal("dump unavailable")
	}
	corrupt := filepath.Join(t.TempDir(), "truncated.dump")
	if e := os.WriteFile(corrupt, data[:len(data)/2], 0600); e != nil {
		t.Fatal(e)
	}
	if tool("pg_restore", "--single-transaction", "--exit-on-error", "--no-owner", "--no-privileges", "--dbname", brokenName, corrupt) {
		t.Fatal("truncated dump accepted")
	}
	if e := broken.pool.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='aaditech')").Scan(&equal); e != nil || equal {
		t.Fatal("failed restore left partial schema")
	}
	if e := source.Verify(ctx); e != nil {
		t.Fatal("source changed during rehearsal")
	}
}
