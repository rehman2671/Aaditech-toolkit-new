-- Append-only local helpdesk notes. No external integration or repair authority.
CREATE TABLE IF NOT EXISTS ticket_notes (
  note_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  tenant_id VARCHAR(36) NOT NULL,
  ticket_id VARCHAR(64) NOT NULL,
  actor_user_id INT NOT NULL,
  body TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (tenant_id,ticket_id,note_id),
  KEY idx_ticket_notes_scope (tenant_id,ticket_id,created_at,note_id),
  CONSTRAINT fk_ticket_notes_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
