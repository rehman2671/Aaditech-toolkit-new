CREATE SCHEMA aaditech;
CREATE TABLE aaditech.schema_migrations(version integer PRIMARY KEY CHECK(version > 0), checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE aaditech.installation_identity(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), installation_id uuid NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT clock_timestamp());
