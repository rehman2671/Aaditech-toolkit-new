package foundation

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestPostgreSQLTLS(t *testing.T) {
	raw := os.Getenv("AADITECH_TLS_TEST_DATABASE_URL")
	dir := os.Getenv("AADITECH_TLS_TEST_CA_DIR")
	if raw == "" || dir == "" {
		t.Skip("disposable TLS PostgreSQL fixture not supplied")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	config := func(name string) Config {
		path := filepath.Join(dir, name)
		data, e := os.ReadFile(path)
		if e != nil {
			t.Fatal(e)
		}
		sum := sha256.Sum256(data)
		return Config{DatabaseURL: raw, InstallationID: testID, DatabaseCAFile: path, DatabaseCASHA256: hex.EncodeToString(sum[:])}
	}
	t.Run("trusted CA and matching IP SAN", func(t *testing.T) {
		s, e := Open(ctx, config("ca.crt"))
		if e != nil {
			t.Fatal(e)
		}
		defer s.Close()
		if e = s.pool.Ping(ctx); e != nil {
			t.Fatal("verified TLS connection failed")
		}
		var ssl bool
		var protocol string
		if e = s.pool.QueryRow(ctx, "SELECT ssl,version FROM pg_stat_ssl WHERE pid=pg_backend_pid()").Scan(&ssl, &protocol); e != nil || !ssl || !strings.HasPrefix(protocol, "TLSv1.") {
			t.Fatal("connection not TLS")
		}
		pc := s.pool.Config().ConnConfig
		if pc.TLSConfig == nil || pc.TLSConfig.InsecureSkipVerify || pc.TLSConfig.MinVersion < tls.VersionTLS12 || len(pc.Fallbacks) != 0 {
			t.Fatal("TLS configuration can downgrade")
		}
	})
	t.Run("wrong hostname rejected", func(t *testing.T) {
		c := config("ca.crt")
		u, _ := url.Parse(raw)
		u.Host = "localhost:" + u.Port()
		c.DatabaseURL = u.String()
		s, e := Open(ctx, c)
		if e != nil {
			t.Fatal(e)
		}
		defer s.Close()
		e = s.pool.Ping(ctx)
		var mismatch x509.HostnameError
		if e == nil || !errors.As(e, &mismatch) {
			t.Fatal("hostname rejection not verified")
		}
	})
	t.Run("untrusted CA rejected", func(t *testing.T) {
		s, e := Open(ctx, config("other-ca.crt"))
		if e != nil {
			t.Fatal(e)
		}
		defer s.Close()
		e = s.pool.Ping(ctx)
		var unknown x509.UnknownAuthorityError
		if e == nil || !errors.As(e, &unknown) {
			t.Fatal("untrusted chain rejection not verified")
		}
	})
	t.Run("expired CA chain rejected", func(t *testing.T) {
		s, e := Open(ctx, config("expired-ca.crt"))
		if e != nil {
			t.Fatal(e)
		}
		defer s.Close()
		e = s.pool.Ping(ctx)
		var invalid x509.CertificateInvalidError
		if e == nil || !errors.As(e, &invalid) || invalid.Reason != x509.Expired {
			t.Fatal("expired chain rejection not verified")
		}
	})
	t.Run("CA pin mismatch fails before connecting", func(t *testing.T) {
		c := config("ca.crt")
		c.DatabaseCASHA256 = strings.Repeat("a", 64)
		if _, e := Open(ctx, c); e == nil {
			t.Fatal("changed trust bundle accepted")
		}
	})
	t.Run("leaf certificate not accepted as CA", func(t *testing.T) {
		if _, e := Open(ctx, config("server.crt")); e == nil {
			t.Fatal("leaf used as root")
		}
	})
	t.Run("symlink bundle rejected", func(t *testing.T) {
		c := config("ca.crt")
		link := filepath.Join(t.TempDir(), "ca-link")
		if e := os.Symlink(c.DatabaseCAFile, link); e != nil {
			// ERROR_PRIVILEGE_NOT_HELD is a fixture prerequisite, not permission to change policy.
			if runtime.GOOS == "windows" && errors.Is(e, syscall.Errno(1314)) {
				t.Skip("Windows symlink fixture privilege unavailable; no policy change")
			}
			t.Fatal(e)
		}
		c.DatabaseCAFile = link
		if _, e := Open(ctx, c); e == nil {
			t.Fatal("symlink root accepted")
		}
	})
}

func TestOpenEnforcesConfig(t *testing.T) {
	ctx := context.Background()
	c := Config{DatabaseURL: "postgresql://app:private-password@127.0.0.1/foundation?sslmode=disable", InstallationID: testID}
	if _, e := Open(ctx, c); e == nil || strings.Contains(e.Error(), "private-password") {
		t.Fatal("direct Open bypassed TLS policy or leaked credentials")
	}
}
