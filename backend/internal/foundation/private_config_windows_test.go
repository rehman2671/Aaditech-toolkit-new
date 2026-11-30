package foundation

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"unsafe"
)

func fixtureWindowsACL(t *testing.T, path, extra string, protected bool) {
	t.Helper()
	sid, e := custodyUserSID()
	if e != nil {
		t.Fatal(e)
	}
	marker := "P"
	flags := uintptr(0x80000005)
	if !protected {
		marker = ""
		flags = 0x20000005
	}
	sddl := "O:" + sid + "D:" + marker + "(A;;FA;;;" + sid + ")(A;;FA;;;SY)(A;;FA;;;BA)" + extra
	text, e := syscall.UTF16PtrFromString(sddl)
	if e != nil {
		t.Fatal(e)
	}
	var descriptor unsafe.Pointer
	ok, _, e := custodyAdvapi.NewProc("ConvertStringSecurityDescriptorToSecurityDescriptorW").Call(uintptr(unsafe.Pointer(text)), 1, uintptr(unsafe.Pointer(&descriptor)), 0)
	if ok == 0 {
		t.Fatal("fixture descriptor failed", e)
	}
	defer syscall.LocalFree(syscall.Handle(descriptor))

	var owner *syscall.SID
	var dacl unsafe.Pointer
	var present, defaulted uint32
	ok, _, e = custodyAdvapi.NewProc("GetSecurityDescriptorOwner").Call(uintptr(descriptor), uintptr(unsafe.Pointer(&owner)), uintptr(unsafe.Pointer(&defaulted)))
	if ok == 0 {
		t.Fatal("fixture owner failed", e)
	}
	ok, _, e = custodyAdvapi.NewProc("GetSecurityDescriptorDacl").Call(uintptr(descriptor), uintptr(unsafe.Pointer(&present)), uintptr(unsafe.Pointer(&dacl)), uintptr(unsafe.Pointer(&defaulted)))
	if ok == 0 || present == 0 {
		t.Fatal("fixture DACL failed", e)
	}
	name, _ := syscall.UTF16PtrFromString(path)
	code, _, _ := custodyAdvapi.NewProc("SetNamedSecurityInfoW").Call(uintptr(unsafe.Pointer(name)), 1, flags, uintptr(unsafe.Pointer(owner)), 0, uintptr(dacl), 0)
	if code != 0 {
		t.Fatal("fixture ACL failed", code)
	}

}
func windowsPrivateFixture(t *testing.T) (string, []byte) {
	t.Helper()
	dir := t.TempDir()
	fixtureWindowsACL(t, dir, "", true)
	body, e := json.Marshal(map[string]any{"version": 1, "database_url": env()["AADITECH_GO_DATABASE_URL"], "installation_id": testID})
	if e != nil {
		t.Fatal(e)
	}
	path := filepath.Join(dir, "config.json")
	if e = os.WriteFile(path, body, 0600); e != nil {
		t.Fatal(e)
	}
	fixtureWindowsACL(t, path, "", true)
	return path, body
}
func windowsPrivateLoad(path string, extra map[string]string) (Config, error) {
	return LoadConfig(func(k string) string {
		if k == "AADITECH_GO_CONFIG_FILE" {
			return path
		}
		return extra[k]
	})
}
func TestWindowsPrivateConfiguration(t *testing.T) {
	t.Run("protected native ACL loads", func(t *testing.T) {
		p, _ := windowsPrivateFixture(t)
		c, e := windowsPrivateLoad(p, nil)
		if e != nil || c.InstallationID != testID {
			t.Fatal("private file refused", e)
		}
	})
	t.Run("public file read grant refused", func(t *testing.T) {
		p, _ := windowsPrivateFixture(t)
		fixtureWindowsACL(t, p, "(A;;FR;;;WD)", true)
		if _, e := windowsPrivateLoad(p, nil); e == nil {
			t.Fatal("public file accepted")
		}
	})
	t.Run("public directory read grant refused", func(t *testing.T) {
		p, _ := windowsPrivateFixture(t)
		fixtureWindowsACL(t, filepath.Dir(p), "(A;;FR;;;WD)", true)
		if _, e := windowsPrivateLoad(p, nil); e == nil {
			t.Fatal("public directory accepted")
		}
	})
	t.Run("unprotected DACL refused", func(t *testing.T) {
		p, _ := windowsPrivateFixture(t)
		fixtureWindowsACL(t, p, "", false)
		if _, e := windowsPrivateLoad(p, nil); e == nil {
			t.Fatal("unprotected DACL accepted")
		}
	})

	t.Run("null DACL refused", func(t *testing.T) {
		p, _ := windowsPrivateFixture(t)
		name, _ := syscall.UTF16PtrFromString(p)
		code, _, _ := custodyAdvapi.NewProc("SetNamedSecurityInfoW").Call(uintptr(unsafe.Pointer(name)), 1, 0x80000004, 0, 0, 0, 0)
		if code != 0 {
			t.Fatal("null ACL fixture failed", code)
		}
		if _, e := windowsPrivateLoad(p, nil); e == nil {
			t.Fatal("null DACL accepted")
		}
	})
	t.Run("concurrent writer refused then retry", func(t *testing.T) {
		p, _ := windowsPrivateFixture(t)
		writer, e := os.OpenFile(p, os.O_WRONLY, 0)
		if e != nil {
			t.Fatal(e)
		}
		defer writer.Close()
		if _, e := windowsPrivateLoad(p, nil); e == nil {
			t.Fatal("shared writer accepted")
		}
		if e = writer.Close(); e != nil {
			t.Fatal(e)
		}
		if _, e := windowsPrivateLoad(p, nil); e != nil {
			t.Fatal("retry after writer close failed", e)
		}
	})
	t.Run("hardlink refused", func(t *testing.T) {
		p, _ := windowsPrivateFixture(t)
		if e := os.Link(p, p+".link"); e != nil {
			t.Fatal(e)
		}
		if _, e := windowsPrivateLoad(p, nil); e == nil {
			t.Fatal("hardlink accepted")
		}
	})
	t.Run("junction ancestor refused", func(t *testing.T) {
		p, _ := windowsPrivateFixture(t)
		link := filepath.Join(t.TempDir(), "junction")
		c := exec.Command("cmd.exe", "/d", "/c", "mklink", "/J", link, filepath.Dir(p))
		if output, e := c.CombinedOutput(); e != nil {
			t.Fatal("fixture junction failed", e, string(output))
		}
		defer os.Remove(link)
		if _, e := windowsPrivateLoad(filepath.Join(link, "config.json"), nil); e == nil {
			t.Fatal("junction accepted")
		}
	})
	t.Run("ambiguous JSON refused without secret", func(t *testing.T) {
		p, _ := windowsPrivateFixture(t)
		if e := os.WriteFile(p, []byte(`{"version":1,"version":1,"database_url":"private-password"}`), 0600); e != nil {
			t.Fatal(e)
		}
		_, e := windowsPrivateLoad(p, nil)
		if e == nil || strings.Contains(e.Error(), "private-password") {
			t.Fatal("ambiguous input accepted or leaked")
		}
	})
	t.Run("environment conflict refused", func(t *testing.T) {
		p, _ := windowsPrivateFixture(t)
		if _, e := windowsPrivateLoad(p, map[string]string{"AADITECH_GO_DATABASE_URL": "private-password"}); e == nil {
			t.Fatal("conflict accepted")
		}
	})
	t.Run("oversized file refused", func(t *testing.T) {
		p, _ := windowsPrivateFixture(t)
		if e := os.WriteFile(p, make([]byte, 65537), 0600); e != nil {
			t.Fatal(e)
		}
		if _, e := windowsPrivateLoad(p, nil); e == nil {
			t.Fatal("oversized input accepted")
		}
	})
	for _, path := range []string{`config.json`, `\\server\share\config.json`, `C:\private\config.json:stream`, `C:\private\config.json.`, `C:\private\NUL`, `C:/private/config.json`} {
		t.Run("path refusal "+path, func(t *testing.T) {
			if _, e := windowsPrivateLoad(path, nil); e == nil {
				t.Fatal("ambiguous path accepted")
			}
		})
	}
}

func integrationPrivateFile(t *testing.T, body []byte) string {
	t.Helper()
	p, _ := windowsPrivateFixture(t)
	if e := os.WriteFile(p, body, 0600); e != nil {
		t.Fatal(e)
	}
	return p
}
