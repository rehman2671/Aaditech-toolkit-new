//go:build linux || windows

package foundation

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

// Test-generated credentials and role grants are confined to exclusive random
// databases/roles in the disposable fixture. This is not a production provisioner.
func TestPrivateConfigurationPostgreSQL(t *testing.T) {
	raw := os.Getenv("AADITECH_TEST_DATABASE_URL")
	tlsURL := os.Getenv("AADITECH_TLS_TEST_DATABASE_URL")
	dir := os.Getenv("AADITECH_TLS_TEST_CA_DIR")
	if raw == "" || tlsURL == "" || dir == "" {
		t.Skip("disposable private-config PostgreSQL TLS fixture not supplied")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	admin, e := pgx.Connect(ctx, raw)
	if e != nil {
		t.Fatal("private integration fixture unavailable")
	}
	t.Cleanup(func() { _ = admin.Close(context.Background()) })
	b := make([]byte, 16)
	if _, e := rand.Read(b); e != nil {
		t.Fatal(e)
	}
	suffix := hex.EncodeToString(b)
	role := "aaditech_private_" + suffix
	database := "aaditech_private_" + suffix
	passwordBytes := make([]byte, 32)
	if _, e := rand.Read(passwordBytes); e != nil {
		t.Fatal(e)
	}
	password := hex.EncodeToString(passwordBytes)
	qr := pgx.Identifier{role}.Sanitize()
	qd := pgx.Identifier{database}.Sanitize()
	if _, e := admin.Exec(ctx, "CREATE ROLE "+qr+" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '"+password+"'"); e != nil {
		t.Fatal("private test role setup failed")
	}
	t.Cleanup(func() {
		c, end := context.WithTimeout(context.Background(), 5*time.Second)
		defer end()
		if _, e := admin.Exec(c, "DROP ROLE "+qr); e != nil {
			t.Error("private test role cleanup failed")
		}
	})
	if _, e := admin.Exec(ctx, "CREATE DATABASE "+qd); e != nil {
		t.Fatal("private test DB setup failed")
	}
	t.Cleanup(func() {
		c, end := context.WithTimeout(context.Background(), 5*time.Second)
		defer end()
		if _, e := admin.Exec(c, "DROP DATABASE "+qd+" WITH (FORCE)"); e != nil {
			t.Error("private test DB cleanup failed")
		}
	})
	u, e := url.Parse(tlsURL)
	if e != nil {
		t.Fatal("invalid TLS fixture URL")
	}
	u.Path = "/" + database
	caPath := filepath.Join(dir, "ca.crt")
	ca, e := os.ReadFile(caPath)
	if e != nil {
		t.Fatal("private fixture CA missing")
	}
	pin := sha256.Sum256(ca)
	load := func(databaseURL, id, caPin string) Config {
		body, e := json.Marshal(map[string]any{"version": 1, "database_url": databaseURL, "installation_id": id, "database_ca_file": caPath, "database_ca_sha256": caPin})
		if e != nil {
			t.Fatal(e)
		}
		path := integrationPrivateFile(t, body)
		clear(body)
		config, e := LoadConfig(func(key string) string {
			if key == "AADITECH_GO_CONFIG_FILE" {
				return path
			}
			return ""
		})
		if e != nil {
			t.Fatal("private file rejected", e)
		}
		return config
	}
	operatorConfig := load(u.String(), testID, hex.EncodeToString(pin[:]))
	t.Run("CLI_empty_initialization", func(t *testing.T) { cliInitialize(t, operatorConfig) })
	operator, e := Open(ctx, operatorConfig)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(operator.Close)
	if e := operator.Initialize(ctx); e != nil {
		t.Fatal(e)
	}
	if e := operator.Verify(ctx); e != nil {
		t.Fatal(e)
	}
	if operator.Ready(ctx) == nil {
		t.Fatal("initialization owner treated as restricted runtime")
	}
	for _, sql := range []string{"REVOKE ALL ON DATABASE " + qd + " FROM PUBLIC", "REVOKE CREATE ON SCHEMA public FROM PUBLIC", "GRANT CONNECT ON DATABASE " + qd + " TO " + qr, "GRANT USAGE ON SCHEMA aaditech TO " + qr, "GRANT SELECT ON aaditech.schema_migrations,aaditech.installation_identity TO " + qr} {
		if _, e := operator.pool.Exec(ctx, sql); e != nil {
			t.Fatal("private runtime grants failed")
		}
	}
	u.User = url.UserPassword(role, password)
	runtimeConfig := load(u.String(), testID, hex.EncodeToString(pin[:]))
	runtimeStore, e := Open(ctx, runtimeConfig)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(runtimeStore.Close)
	if e := runtimeStore.Ready(ctx); e != nil {
		t.Fatal(e)
	}
	var ssl bool
	if e := runtimeStore.pool.QueryRow(ctx, "SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()").Scan(&ssl); e != nil || !ssl {
		t.Fatal("private runtime did not use TLS")
	}
	if runtimeStore.Initialize(ctx) == nil {
		t.Fatal("runtime initialized database")
	}
	response := httptest.NewRecorder()
	Handler(runtimeStore).ServeHTTP(response, httptest.NewRequest("GET", "/health/ready", nil))
	if response.Code != 200 {
		t.Fatal("file-backed runtime not ready")
	}
	wrong := load(u.String(), "22345678-1234-4234-8234-123456789abc", hex.EncodeToString(pin[:]))
	wrongStore, e := Open(ctx, wrong)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(wrongStore.Close)
	if wrongStore.Verify(ctx) == nil {
		t.Fatal("wrong private installation identity accepted")
	}
	badPin := load(u.String(), testID, strings.Repeat("a", 64))
	if s, e := Open(ctx, badPin); e == nil {
		s.Close()
		t.Fatal("wrong private CA pin accepted")
	}
	bad := *u
	bad.User = url.UserPassword(role, "wrong-private-password")
	badStore, e := Open(ctx, load(bad.String(), testID, hex.EncodeToString(pin[:])))
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(badStore.Close)
	if e := badStore.Verify(ctx); e == nil || strings.Contains(e.Error(), "wrong-private-password") {
		t.Fatal("wrong credentials accepted or leaked")
	}
	if _, e := operator.pool.Exec(ctx, "REVOKE SELECT ON aaditech.installation_identity FROM "+qr); e != nil {
		t.Fatal(e)
	}
	response = httptest.NewRecorder()
	Handler(runtimeStore).ServeHTTP(response, httptest.NewRequest("GET", "/health/ready", nil))
	if response.Code != 503 || strings.Contains(response.Body.String(), password) {
		t.Fatal("privilege loss not safely reflected in readiness")
	}
	if _, e := operator.pool.Exec(ctx, "GRANT SELECT ON aaditech.installation_identity TO "+qr); e != nil {
		t.Fatal(e)
	}
	if e := runtimeStore.Ready(ctx); e != nil {
		t.Fatal(fmt.Errorf("readiness did not recover: %w", e))
	}
	t.Run("CLI_process_lifecycle", func(t *testing.T) { cliLifecycle(t, operatorConfig, runtimeConfig) })
}
