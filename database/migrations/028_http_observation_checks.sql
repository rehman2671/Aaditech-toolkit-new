ALTER TABLE operations_incidents ADD COLUMN source_monitor_id CHAR(36) NULL,
 ADD UNIQUE KEY uq_ops_monitor (tenant_id,source_monitor_id);
CREATE TABLE IF NOT EXISTS operations_http_monitors (
 id CHAR(36) NOT NULL, tenant_id VARCHAR(36) NOT NULL, name VARCHAR(128) NOT NULL,
 target_url VARCHAR(512) NOT NULL, expected_status INT NOT NULL DEFAULT 200,
 interval_sec INT NOT NULL DEFAULT 300, enabled BOOLEAN NOT NULL DEFAULT TRUE,
 revision INT NOT NULL DEFAULT 1, next_run_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 lease_until DATETIME(3) NULL, last_checked_at DATETIME(3) NULL,
 last_status VARCHAR(16) NULL, last_latency_ms DOUBLE NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY (id), KEY idx_ops_http_due (enabled,next_run_at,lease_until),
 KEY idx_ops_http_scope (tenant_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS operations_http_checks (
 id BIGINT NOT NULL AUTO_INCREMENT, monitor_id CHAR(36) NOT NULL, tenant_id VARCHAR(36) NOT NULL,
 status VARCHAR(16) NOT NULL, http_status INT NULL, latency_ms DOUBLE NOT NULL,
 error_code VARCHAR(32) NULL, checked_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY (id), KEY idx_ops_checks_scope (tenant_id,monitor_id,checked_at),
 CONSTRAINT fk_ops_http_monitor FOREIGN KEY (monitor_id) REFERENCES operations_http_monitors(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
