package postgresql

import (
	"crypto/sha256"
	"fmt"
	"testing"
)

func TestMigrationChecksumPortable(t *testing.T) {
	if canonicalSQL("line1\r\nline2\r\n") != canonicalSQL("line1\nline2\n") {
		t.Fatal("checkout line endings alter SQL")
	}
	actual := fmt.Sprintf("%x", sha256.Sum256([]byte(FoundationSQL())))
	if actual != "d53e5a5780f6585917f918209e43f6359d82c2a946fe4b52590e8ed4aaa62f2a" {
		t.Fatal("version 1 SQL changed; preserve journal lineage and add a new migration")
	}
}
