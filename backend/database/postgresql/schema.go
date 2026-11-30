package postgresql

import _ "embed"

//go:embed 001_foundation.sql
var foundationSQL string

// FoundationSQL is the single embedded source for the first PostgreSQL migration.
func FoundationSQL() string { return foundationSQL }
