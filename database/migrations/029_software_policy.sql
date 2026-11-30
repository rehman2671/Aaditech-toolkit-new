CREATE TABLE IF NOT EXISTS operations_software_policies (
 tenant_id VARCHAR(36) NOT NULL, revision INT NOT NULL DEFAULT 0, rules JSON NOT NULL,
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), PRIMARY KEY (tenant_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS operations_software_policy_events (
 id CHAR(36) NOT NULL, tenant_id VARCHAR(36) NOT NULL, revision INT NOT NULL,
 actor_id VARCHAR(64) NOT NULL, rule_count INT NOT NULL, rules JSON NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), PRIMARY KEY (id),
 UNIQUE KEY uq_ops_software_revision (tenant_id,revision),
 CONSTRAINT fk_ops_software_policy FOREIGN KEY (tenant_id) REFERENCES operations_software_policies(tenant_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
