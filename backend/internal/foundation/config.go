package foundation

import (
	"errors"
	"net"
	"net/url"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

var identityPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

type Config struct {
	Address, DatabaseURL, InstallationID string
	DatabaseCAFile, DatabaseCASHA256     string
	Lab                                  bool
}

// Errors are categorical: database credentials never appear in diagnostics.
func LoadConfig(get func(string) string) (Config, error) {
	if path := get("AADITECH_GO_CONFIG_FILE"); path != "" {
		return loadPrivateConfig(path, get)
	}
	c := Config{Address: get("AADITECH_GO_LISTEN"), DatabaseURL: get("AADITECH_GO_DATABASE_URL"), InstallationID: get("AADITECH_GO_INSTALLATION_ID"), DatabaseCAFile: get("AADITECH_GO_DATABASE_CA_FILE"), DatabaseCASHA256: get("AADITECH_GO_DATABASE_CA_SHA256")}
	lab := get("AADITECH_GO_LAB")
	if lab != "" && lab != "true" {
		return Config{}, errors.New("invalid_lab_mode")
	}
	c.Lab = lab == "true"
	return validateConfig(c)
}

func validateConfig(c Config) (Config, error) {
	if c.Address == "" {
		c.Address = "127.0.0.1:8081"
	}
	host, port, e := net.SplitHostPort(c.Address)
	if e != nil || net.ParseIP(host) == nil || !net.ParseIP(host).IsLoopback() || port == "0" || !regexp.MustCompile(`^[0-9]{1,5}$`).MatchString(port) {
		return Config{}, errors.New("invalid_loopback_listener")
	}
	portNumber, portError := strconv.Atoi(port)
	if portError != nil || portNumber < 1 || portNumber > 65535 {
		return Config{}, errors.New("invalid_listener_port")
	}
	if !identityPattern.MatchString(c.InstallationID) {
		return Config{}, errors.New("invalid_installation_identity")
	}
	u, e := url.Parse(c.DatabaseURL)
	if e != nil || u.Scheme != "postgresql" || u.Hostname() == "" || u.User == nil || u.User.Username() == "" || u.Fragment != "" || u.Path == "" || u.Path == "/" {
		return Config{}, errors.New("invalid_database_configuration")
	}
	database := strings.TrimPrefix(u.Path, "/")
	if !regexp.MustCompile(`^[a-z][a-z0-9_]{0,62}$`).MatchString(database) || database == "postgres" || database == "template0" || database == "template1" {
		return Config{}, errors.New("dedicated_database_required")
	}
	password, ok := u.User.Password()
	if !ok || password == "" {
		return Config{}, errors.New("database_password_required")
	}
	q, e := url.ParseQuery(u.RawQuery)
	if e != nil {
		return Config{}, errors.New("invalid_database_configuration")
	}
	for key, values := range q {
		if key != "sslmode" || len(values) != 1 {
			return Config{}, errors.New("unsupported_database_option")
		}
	}
	if q.Get("sslmode") != "verify-full" {
		if !c.Lab || q.Get("sslmode") != "disable" || !isLoopback(u.Hostname()) {
			return Config{}, errors.New("database_tls_required")
		}
	}
	if c.DatabaseCAFile != "" || c.DatabaseCASHA256 != "" {
		if q.Get("sslmode") != "verify-full" || !filepath.IsAbs(c.DatabaseCAFile) || !regexp.MustCompile(`^[a-f0-9]{64}$`).MatchString(c.DatabaseCASHA256) || c.DatabaseCASHA256 == strings.Repeat("0", 64) {
			return Config{}, errors.New("invalid_database_ca_configuration")
		}
	}
	return c, nil
}

func isLoopback(host string) bool { ip := net.ParseIP(host); return ip != nil && ip.IsLoopback() }
