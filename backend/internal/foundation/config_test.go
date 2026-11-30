package foundation

import (
	"strings"
	"testing"
)

const testID = "12345678-1234-4234-8234-123456789abc"

func env() map[string]string {
	return map[string]string{"AADITECH_GO_INSTALLATION_ID": testID, "AADITECH_GO_DATABASE_URL": "postgresql://app:private-password@127.0.0.1:5432/foundation?sslmode=verify-full"}
}
func TestConfig(t *testing.T) {
	valid := env()
	if _, e := LoadConfig(func(k string) string { return valid[k] }); e != nil {
		t.Fatal(e)
	}
	for _, tc := range []struct{ key, value string }{
		{"AADITECH_GO_INSTALLATION_ID", "bad"}, {"AADITECH_GO_INSTALLATION_ID", testID + "\n"}, {"AADITECH_GO_LISTEN", "0.0.0.0:8081"}, {"AADITECH_GO_LISTEN", "127.0.0.1:0"}, {"AADITECH_GO_LISTEN", "127.0.0.1:00000"}, {"AADITECH_GO_LISTEN", "127.0.0.1:99999"}, {"AADITECH_GO_LAB", "yes"},
		{"AADITECH_GO_DATABASE_URL", "postgresql://app:private-password@127.0.0.1/db?sslmode=disable"}, {"AADITECH_GO_DATABASE_URL", "postgresql://app@127.0.0.1/db?sslmode=verify-full"}, {"AADITECH_GO_DATABASE_URL", "postgresql://app:pw@127.0.0.1/postgres?sslmode=verify-full"}, {"AADITECH_GO_DATABASE_URL", "postgresql://app:private-password@127.0.0.1/db?sslmode=verify-full&options=x"}, {"AADITECH_GO_DATABASE_URL", "postgresql://app:private-password@127.0.0.1/db?sslmode=verify-full&sslmode=disable"},
	} {
		t.Run(tc.key+tc.value, func(t *testing.T) {
			v := env()
			v[tc.key] = tc.value
			_, e := LoadConfig(func(k string) string { return v[k] })
			if e == nil {
				t.Fatal("accepted invalid config")
			}
			if strings.Contains(e.Error(), "private-password") {
				t.Fatal("secret in diagnostic")
			}
		})
	}
}
func TestLabTLSBoundary(t *testing.T) {
	v := env()
	v["AADITECH_GO_LAB"] = "true"
	v["AADITECH_GO_DATABASE_URL"] = "postgresql://app:pw@127.0.0.1/db?sslmode=disable"
	if _, e := LoadConfig(func(k string) string { return v[k] }); e != nil {
		t.Fatal(e)
	}
	v["AADITECH_GO_DATABASE_URL"] = "postgresql://app:pw@remote.example/db?sslmode=disable"
	if _, e := LoadConfig(func(k string) string { return v[k] }); e == nil {
		t.Fatal("remote insecure lab database accepted")
	}
}

func TestCAConfiguration(t *testing.T) {
	for _, tc := range []struct{ name, path, pin string }{
		{"missing pin", "/ca.crt", ""}, {"missing file", "", strings.Repeat("a", 64)},
		{"relative file", "ca.crt", strings.Repeat("a", 64)}, {"bad digest", "/ca.crt", "xyz"},
		{"zero digest", "/ca.crt", strings.Repeat("0", 64)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			v := env()
			v["AADITECH_GO_DATABASE_CA_FILE"] = tc.path
			v["AADITECH_GO_DATABASE_CA_SHA256"] = tc.pin
			if _, e := LoadConfig(func(k string) string { return v[k] }); e == nil {
				t.Fatal("invalid CA configuration accepted")
			}
		})
	}
}
