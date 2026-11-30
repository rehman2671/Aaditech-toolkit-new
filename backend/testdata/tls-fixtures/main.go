// Generate disposable test-only certificates. Never use this as enterprise PKI.
package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"time"
)

func main() {
	if len(os.Args) != 2 {
		panic("fixture_output_directory_required")
	}
	dir := os.Args[1]
	must(os.MkdirAll(dir, 0700))
	now := time.Now()
	key, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	must(e)
	root := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "AADITECH DISPOSABLE TEST CA"}, NotBefore: now.Add(-time.Hour), NotAfter: now.Add(24 * time.Hour), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageCRLSign}
	der, e := x509.CreateCertificate(rand.Reader, root, root, &key.PublicKey, key)
	must(e)
	write(dir, "ca.crt", der, "CERTIFICATE", 0644)
	expired := *root
	expired.SerialNumber = big.NewInt(2)
	expired.NotBefore = now.Add(-48 * time.Hour)
	expired.NotAfter = now.Add(-24 * time.Hour)
	der, e = x509.CreateCertificate(rand.Reader, &expired, &expired, &key.PublicKey, key)
	must(e)
	write(dir, "expired-ca.crt", der, "CERTIFICATE", 0644)
	otherKey, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	must(e)
	other := *root
	other.SerialNumber = big.NewInt(3)
	other.Subject = pkix.Name{CommonName: "UNTRUSTED DISPOSABLE TEST CA"}
	der, e = x509.CreateCertificate(rand.Reader, &other, &other, &otherKey.PublicKey, otherKey)
	must(e)
	write(dir, "other-ca.crt", der, "CERTIFICATE", 0644)
	leafKey, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	must(e)
	leaf := &x509.Certificate{SerialNumber: big.NewInt(4), Subject: pkix.Name{CommonName: "disposable-postgresql"}, NotBefore: now.Add(-time.Hour), NotAfter: now.Add(12 * time.Hour), IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, e = x509.CreateCertificate(rand.Reader, leaf, root, &leafKey.PublicKey, key)
	must(e)
	write(dir, "server.crt", der, "CERTIFICATE", 0644)
	der, e = x509.MarshalPKCS8PrivateKey(leafKey)
	must(e)
	write(dir, "server.key", der, "PRIVATE KEY", 0600)
	// CA signing keys intentionally remain only in memory.
}
func must(e error) {
	if e != nil {
		panic("test_fixture_generation_failed")
	}
}
func write(dir, name string, der []byte, kind string, mode os.FileMode) {
	must(os.WriteFile(filepath.Join(dir, name), pem.EncodeToMemory(&pem.Block{Type: kind, Bytes: der}), mode))
}
