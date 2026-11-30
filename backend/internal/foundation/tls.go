package foundation

import (
	"bytes"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"io"
	"net/url"
	"os"
)

func databaseTLS(c Config) (*tls.Config, error) {
	u, e := url.Parse(c.DatabaseURL)
	if e != nil {
		return nil, errors.New("database_configuration_rejected")
	}
	if u.Query().Get("sslmode") == "disable" {
		return nil, nil
	} // validateConfig already fences explicit loopback lab mode.
	var roots *x509.CertPool
	if c.DatabaseCAFile != "" {
		roots, e = pinnedCARoots(c.DatabaseCAFile, c.DatabaseCASHA256)
	} else {
		roots, e = x509.SystemCertPool()
	}
	if e != nil {
		return nil, errors.New("database_ca_unavailable")
	}
	return &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: roots, ServerName: u.Hostname()}, nil
}

// A public CA bundle is not a private key, but its integrity anchors DB trust.
// No symlink, bounded regular file, independent digest and CA-only PEM blocks.
func pinnedCARoots(path, expected string) (*x509.CertPool, error) {
	fail := func() (*x509.CertPool, error) { return nil, errors.New("database_ca_rejected") }
	before, e := os.Lstat(path)
	if e != nil || !before.Mode().IsRegular() || before.Size() < 1 || before.Size() > 65536 {
		return fail()
	}
	file, e := os.Open(path)
	if e != nil {
		return fail()
	}
	defer file.Close()
	held, e := file.Stat()
	if e != nil || !os.SameFile(before, held) {
		return fail()
	}
	data, e := io.ReadAll(io.LimitReader(file, 65537))
	if e != nil || len(data) > 65536 {
		return fail()
	}
	after, e := os.Lstat(path)
	if e != nil || !after.Mode().IsRegular() || !os.SameFile(before, after) || before.Size() != after.Size() || !before.ModTime().Equal(after.ModTime()) {
		return fail()
	}
	digest := sha256.Sum256(data)
	if hex.EncodeToString(digest[:]) != expected {
		return fail()
	}
	roots := x509.NewCertPool()
	count := 0
	for rest := bytes.TrimSpace(data); len(rest) > 0; {
		if !bytes.HasPrefix(rest, []byte("-----BEGIN CERTIFICATE-----")) {
			return fail()
		}
		block, next := pem.Decode(rest)
		if block == nil || block.Type != "CERTIFICATE" || len(block.Headers) != 0 {
			return fail()
		}
		cert, e := x509.ParseCertificate(block.Bytes)
		if e != nil || !cert.IsCA || cert.KeyUsage&x509.KeyUsageCertSign == 0 {
			return fail()
		}
		count++
		if count > 32 {
			return fail()
		}
		roots.AddCert(cert)
		rest = bytes.TrimSpace(next)
	}
	if count == 0 {
		return fail()
	}
	return roots, nil
}
