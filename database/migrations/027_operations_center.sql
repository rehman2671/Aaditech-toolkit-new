-- Operational incidents are distinct from endpoint repair verification.
CREATE TABLE IF NOT EXISTS operations_incidents (
 id CHAR(36) NOT NULL, tenant_id VARCHAR(36) NOT NULL, device_id VARCHAR(64) NULL,
 source_alert_id BIGINT NULL, title VARCHAR(255) NOT NULL,
 severity VARCHAR(16) NOT NULL DEFAULT 'warning', status VARCHAR(24) NOT NULL DEFAULT 'open',
 assignee_id INT NULL, cause TEXT NULL, resolution TEXT NULL,
 revision INT NOT NULL DEFAULT 1, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 acknowledged_at DATETIME(3) NULL, resolved_at DATETIME(3) NULL,
 PRIMARY KEY (id), UNIQUE KEY uq_ops_alert (tenant_id,source_alert_id),
 KEY idx_ops_scope (tenant_id,created_at), KEY idx_ops_state (tenant_id,status,severity)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS operations_incident_events (
 id BIGINT NOT NULL AUTO_INCREMENT, tenant_id VARCHAR(36) NOT NULL, incident_id CHAR(36) NOT NULL,
 actor_id INT NULL, event_type VARCHAR(32) NOT NULL, body TEXT NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY (id), KEY idx_ops_timeline (tenant_id,incident_id,id),
 CONSTRAINT fk_ops_event FOREIGN KEY (incident_id) REFERENCES operations_incidents(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS operations_resources (
 id VARCHAR(64) NOT NULL, tenant_id VARCHAR(36) NOT NULL, kind VARCHAR(32) NOT NULL,
 name VARCHAR(128) NOT NULL, address VARCHAR(255) NULL, parent_id VARCHAR(64) NULL,
 metrics JSON NOT NULL, evidence_source VARCHAR(32) NOT NULL,
 observed_at DATETIME(3) NOT NULL, received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY (tenant_id,id), KEY idx_ops_resource (tenant_id,kind,observed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
