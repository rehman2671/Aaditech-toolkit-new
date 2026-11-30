package foundation

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func privateFixture(t *testing.T) (string, []byte) {
	t.Helper()
	dir := t.TempDir()
	if e := os.Chmod(dir, 0700); e != nil {
		t.Fatal(e)
	}
	data, e := json.Marshal(map[string]any{"version": 1, "database_url": env()["AADITECH_GO_DATABASE_URL"], "installation_id": testID})
	if e != nil {
		t.Fatal(e)
	}
	path := filepath.Join(dir, "config.json")
	if e = os.WriteFile(path, data, 0600); e != nil {
		t.Fatal(e)
	}
	return path, data
}
func privateLoad(path string, extras map[string]string) (Config, error) {
	return LoadConfig(func(k string) string {
		if k == "AADITECH_GO_CONFIG_FILE" {
			return path
		}
		return extras[k]
	})
}
func TestPrivateConfiguration(t *testing.T) {
	t.Run("private file loads", func(t *testing.T) {
		p, _ := privateFixture(t)
		c, e := privateLoad(p, nil)
		if e != nil || c.InstallationID != testID || c.DatabaseURL != env()["AADITECH_GO_DATABASE_URL"] {
			t.Fatal("private file not loaded")
		}
	})
	for _, key := range configVariables {
		t.Run("conflicting "+key, func(t *testing.T) {
			p, _ := privateFixture(t)
			if _, e := privateLoad(p, map[string]string{key: "conflict"}); e == nil {
				t.Fatal("mixed configuration accepted")
			}
		})
	}
	for _, tc := range []struct{ name, body string }{
		{"null option", `{"version":1,"lab":null}`},
		{"duplicate", `{"version":1,"version":1}`}, {"unknown", `{"version":1,"password":"private-password"}`},
		{"case alias", `{"Version":1}`}, {"trailing", `{} {}`}, {"wrong type", `{"version":"1"}`},
		{"wrong version", `{"version":2}`}, {"missing identity", `{"version":1}`}, {"invalid JSON", `private-password`},
		{"oversized", strings.Repeat("x", 65537)}, {"empty", ""}, {"invalid UTF8", string([]byte{255})},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, _ := privateFixture(t)
			if e := os.WriteFile(p, []byte(tc.body), 0600); e != nil {
				t.Fatal(e)
			}
			_, e := privateLoad(p, nil)
			if e == nil || strings.Contains(e.Error(), "private-password") {
				t.Fatal("invalid file accepted or credentials leaked")
			}
		})
	}
	t.Run("file permissions", func(t *testing.T) {
		p, _ := privateFixture(t)
		os.Chmod(p, 0644)
		if _, e := privateLoad(p, nil); e == nil {
			t.Fatal("readable file accepted")
		}
	})
	t.Run("parent permissions", func(t *testing.T) {
		p, _ := privateFixture(t)
		os.Chmod(filepath.Dir(p), 0755)
		if _, e := privateLoad(p, nil); e == nil {
			t.Fatal("shared parent accepted")
		}
	})
	t.Run("symlink file", func(t *testing.T) {
		p, _ := privateFixture(t)
		link := filepath.Join(filepath.Dir(p), "link")
		if e := os.Symlink(p, link); e != nil {
			t.Fatal(e)
		}
		if _, e := privateLoad(link, nil); e == nil {
			t.Fatal("symlink accepted")
		}
	})
	t.Run("symlink ancestor", func(t *testing.T) {
		p, _ := privateFixture(t)
		link := filepath.Join(t.TempDir(), "link")
		if e := os.Symlink(filepath.Dir(p), link); e != nil {
			t.Fatal(e)
		}
		if _, e := privateLoad(filepath.Join(link, "config.json"), nil); e == nil {
			t.Fatal("ancestor symlink accepted")
		}
	})
	t.Run("hardlink", func(t *testing.T) {
		p, _ := privateFixture(t)
		if e := os.Link(p, p+".link"); e != nil {
			t.Fatal(e)
		}
		if _, e := privateLoad(p, nil); e == nil {
			t.Fatal("hardlinked file accepted")
		}
	})
	t.Run("relative path", func(t *testing.T) {
		if _, e := privateLoad("config.json", nil); e == nil {
			t.Fatal("relative path accepted")
		}
	})
}

func TestPrivateConfigFIFO(t *testing.T) {
	p, _ := privateFixture(t)
	if e := os.Remove(p); e != nil {
		t.Fatal(e)
	}
	if e := syscall.Mkfifo(p, 0600); e != nil {
		t.Fatal(e)
	}
	if _, e := privateLoad(p, nil); e == nil {
		t.Fatal("FIFO accepted")
	}
}

func integrationPrivateFile(t *testing.T, body []byte) string {
	t.Helper()
	p, _ := privateFixture(t)
	if e := os.WriteFile(p, body, 0600); e != nil {
		t.Fatal(e)
	}
	return p
}
