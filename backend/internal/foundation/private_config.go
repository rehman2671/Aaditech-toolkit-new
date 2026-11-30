package foundation

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"unicode/utf8"
)

var configVariables = []string{"AADITECH_GO_LISTEN", "AADITECH_GO_DATABASE_URL", "AADITECH_GO_INSTALLATION_ID", "AADITECH_GO_DATABASE_CA_FILE", "AADITECH_GO_DATABASE_CA_SHA256", "AADITECH_GO_LAB"}

// File input is exclusive: no ambient variable may silently override its identity,
// credentials or trust inputs. It is access-controlled plaintext, not encryption.
func loadPrivateConfig(path string, get func(string) string) (Config, error) {
	fail := func() (Config, error) { return Config{}, errors.New("private_configuration_rejected") }
	for _, key := range configVariables {
		if get(key) != "" {
			return fail()
		}
	}
	data, e := readPrivateConfig(path)
	if e != nil {
		return fail()
	}
	defer clear(data)
	if !utf8.Valid(data) {
		return fail()
	}
	// Detect duplicate top-level keys before strict typed decoding.
	d := json.NewDecoder(bytes.NewReader(data))
	token, e := d.Token()
	if e != nil || token != json.Delim('{') {
		return fail()
	}
	seen := map[string]bool{}
	for d.More() {
		token, e = d.Token()
		if e != nil {
			return fail()
		}
		key, ok := token.(string)
		if !ok || seen[key] {
			return fail()
		}
		seen[key] = true
		var value json.RawMessage
		if e = d.Decode(&value); e != nil || bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
			return fail()
		}
	}
	if _, e = d.Token(); e != nil {
		return fail()
	}
	if _, e = d.Token(); e != io.EOF {
		return fail()
	}
	var doc struct {
		Version        int    `json:"version"`
		Address        string `json:"listen"`
		DatabaseURL    string `json:"database_url"`
		InstallationID string `json:"installation_id"`
		CAFile         string `json:"database_ca_file"`
		CAPin          string `json:"database_ca_sha256"`
		Lab            bool   `json:"lab"`
	}
	// Reject case-insensitive aliases accepted by encoding/json struct matching.
	allowed := map[string]bool{"version": true, "listen": true, "database_url": true, "installation_id": true, "database_ca_file": true, "database_ca_sha256": true, "lab": true}
	for key := range seen {
		if !allowed[key] {
			return fail()
		}
	}
	d = json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if e = d.Decode(&doc); e != nil || doc.Version != 1 {
		return fail()
	}
	c, e := validateConfig(Config{Address: doc.Address, DatabaseURL: doc.DatabaseURL, InstallationID: doc.InstallationID, DatabaseCAFile: doc.CAFile, DatabaseCASHA256: doc.CAPin, Lab: doc.Lab})
	if e != nil {
		return fail()
	}
	return c, nil
}
