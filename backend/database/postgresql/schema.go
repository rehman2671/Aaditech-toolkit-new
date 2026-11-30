package postgresql

import (
	_ "embed"
	"strings"
)

//go:embed 001_foundation.sql
var foundationSQL string

// FoundationSQL is the single embedded source for the first PostgreSQL migration.
func FoundationSQL() string { return canonicalSQL(foundationSQL) }

// Preserve one journal digest across Windows CRLF and Linux LF checkouts.
func canonicalSQL(sql string) string { return strings.ReplaceAll(sql, "\r\n", "\n") }
