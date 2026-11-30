CREATE TABLE IF NOT EXISTS operations_software_packages (
 id CHAR(36) NOT NULL, tenant_id VARCHAR(36) NOT NULL, name VARCHAR(256) NOT NULL,
 publisher VARCHAR(256) NOT NULL, version VARCHAR(32) NOT NULL, product_code CHAR(38) NOT NULL,
 msi_sha256 CHAR(64) NOT NULL, signer_sha256 CHAR(64) NOT NULL, source_url VARCHAR(1024) NOT NULL,
 status VARCHAR(16) NOT NULL DEFAULT 'draft', revision INT NOT NULL DEFAULT 1,
 created_by VARCHAR(64) NOT NULL, approved_by VARCHAR(64) NULL, approval_note VARCHAR(500) NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), approved_at DATETIME(3) NULL,
 PRIMARY KEY (id), KEY idx_ops_package_scope (tenant_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS operations_software_package_events (
 id BIGINT NOT NULL AUTO_INCREMENT, tenant_id VARCHAR(36) NOT NULL, package_id CHAR(36) NOT NULL,
 actor_id VARCHAR(64) NOT NULL, event_type VARCHAR(32) NOT NULL, detail VARCHAR(500) NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), PRIMARY KEY (id),
 KEY idx_ops_package_events (tenant_id,package_id),
 FOREIGN KEY (package_id) REFERENCES operations_software_packages(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS operations_software_jobs (
 id CHAR(36) NOT NULL, tenant_id VARCHAR(36) NOT NULL, package_id CHAR(36) NOT NULL,
 device_id VARCHAR(64) NOT NULL, hostname VARCHAR(128) NOT NULL, credential_fence CHAR(64) NOT NULL,
 action VARCHAR(16) NOT NULL, status VARCHAR(32) NOT NULL DEFAULT 'requested', revision INT NOT NULL DEFAULT 1,
 requested_by VARCHAR(64) NOT NULL, request_note VARCHAR(500) NOT NULL, approved_by VARCHAR(64) NULL,
 envelope LONGTEXT NULL, envelope_sha256 CHAR(64) NULL, claim_id CHAR(36) NULL, claimed_at DATETIME(3) NULL, receipt JSON NULL, receipt_sha256 CHAR(64) NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), approved_at DATETIME(3) NULL, reported_at DATETIME(3) NULL,
 PRIMARY KEY (id), KEY idx_ops_software_jobs (tenant_id,created_at),
 FOREIGN KEY (package_id) REFERENCES operations_software_packages(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS operations_software_job_events (
 id BIGINT NOT NULL AUTO_INCREMENT, tenant_id VARCHAR(36) NOT NULL, job_id CHAR(36) NOT NULL,
 actor_id VARCHAR(64) NOT NULL, event_type VARCHAR(32) NOT NULL, detail VARCHAR(600) NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), PRIMARY KEY (id),
 KEY idx_ops_software_job_events (tenant_id,job_id),
 FOREIGN KEY (job_id) REFERENCES operations_software_jobs(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
