CREATE TABLE IF NOT EXISTS api_tokens (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	name TEXT NOT NULL,
	prefix TEXT NOT NULL,
	token_hash TEXT NOT NULL UNIQUE,
	status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
	expires_at TEXT,
	created_at TEXT NOT NULL,
	last_used_at TEXT,
	revoked_at TEXT,
	revoked_by TEXT REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS api_token_domains (
	token_id TEXT NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,
	domain TEXT NOT NULL,
	PRIMARY KEY (token_id, domain)
);

CREATE TABLE IF NOT EXISTS api_send_audit (
	id TEXT PRIMARY KEY,
	token_id TEXT NOT NULL REFERENCES api_tokens(id),
	user_id TEXT NOT NULL REFERENCES users(id),
	mailbox_id TEXT NOT NULL,
	sender TEXT NOT NULL,
	recipients TEXT NOT NULL,
	subject TEXT NOT NULL,
	message_id TEXT,
	status TEXT NOT NULL CHECK (status IN ('accepted', 'rejected')),
	error TEXT,
	created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id, status);
CREATE INDEX IF NOT EXISTS idx_api_token_domains_domain ON api_token_domains(domain);
CREATE INDEX IF NOT EXISTS idx_api_send_audit_token ON api_send_audit(token_id, created_at);
