CREATE TABLE whatsapp_admin_sessions (
    token_digest TEXT CONSTRAINT whatsapp_admin_sessions_pkey PRIMARY KEY,
    expires_at TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX whatsapp_admin_sessions_expiry_idx ON whatsapp_admin_sessions (expires_at);

CREATE TABLE whatsapp_admin_throttle (
    id INTEGER CONSTRAINT whatsapp_admin_throttle_pkey PRIMARY KEY CONSTRAINT admin_singleton_id CHECK (id = 1),
    started_at TIMESTAMPTZ(3) NOT NULL,
    attempts INTEGER NOT NULL CONSTRAINT admin_throttle_attempts CHECK (attempts BETWEEN 1 AND 12)
);

CREATE TABLE whatsapp_support_sessions (
    id UUID CONSTRAINT whatsapp_support_sessions_pkey PRIMARY KEY,
    business_phone_id TEXT NOT NULL,
    scope_key TEXT NOT NULL,
    glpi_user_id BIGINT,
    phone_last_four TEXT,
    started_at TIMESTAMPTZ(3) NOT NULL,
    last_at TIMESTAMPTZ(3) NOT NULL,
    phase TEXT NOT NULL
);
CREATE INDEX whatsapp_support_sessions_started_idx ON whatsapp_support_sessions (business_phone_id, started_at);
CREATE INDEX whatsapp_support_sessions_recent_idx ON whatsapp_support_sessions (business_phone_id, last_at, id);
CREATE INDEX whatsapp_support_sessions_scope_idx ON whatsapp_support_sessions (scope_key, last_at);

CREATE TABLE whatsapp_operational_settings (
    id INTEGER CONSTRAINT whatsapp_operational_settings_pkey PRIMARY KEY CONSTRAINT admin_singleton_id CHECK (id = 1),
    support_contact TEXT,
    budget DECIMAL(14, 6) CONSTRAINT admin_budget_positive CHECK (budget > 0),
    currency TEXT NOT NULL DEFAULT 'BRL',
    intake_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    guidance_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    revision INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE whatsapp_pricing_rates (
    id UUID CONSTRAINT whatsapp_pricing_rates_pkey PRIMARY KEY,
    market TEXT NOT NULL,
    currency TEXT NOT NULL,
    category TEXT NOT NULL,
    unit_amount DECIMAL(14, 6) NOT NULL CONSTRAINT admin_rate_positive CHECK (unit_amount > 0),
    effective_from TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT whatsapp_pricing_rates_version_key UNIQUE (market, currency, category, effective_from)
);

CREATE TABLE whatsapp_admin_audit (
    id UUID CONSTRAINT whatsapp_admin_audit_pkey PRIMARY KEY,
    action TEXT NOT NULL,
    actor UUID NOT NULL,
    target TEXT NOT NULL,
    occurred_at TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX whatsapp_admin_audit_time_idx ON whatsapp_admin_audit (occurred_at);

ALTER TABLE whatsapp_inbound_messages ADD COLUMN support_session_id UUID, ADD COLUMN support_step TEXT;
ALTER TABLE whatsapp_outbound_messages ADD COLUMN support_session_id UUID, ADD COLUMN delivered_at TIMESTAMPTZ(3), ADD COLUMN pricing JSONB;
ALTER TABLE whatsapp_ticket_submissions ADD COLUMN support_session_id UUID, ADD COLUMN opened_at TIMESTAMPTZ(3);

CREATE INDEX whatsapp_inbound_messages_session_idx ON whatsapp_inbound_messages (support_session_id, received_at);
CREATE INDEX whatsapp_inbound_messages_received_idx ON whatsapp_inbound_messages (business_phone_id, received_at);
CREATE INDEX whatsapp_outbound_messages_session_idx ON whatsapp_outbound_messages (support_session_id, created_at);
CREATE INDEX whatsapp_outbound_messages_created_idx ON whatsapp_outbound_messages (business_phone_id, created_at);
CREATE INDEX whatsapp_outbound_messages_delivered_idx ON whatsapp_outbound_messages (business_phone_id, delivered_at);
CREATE INDEX whatsapp_ticket_submissions_session_idx ON whatsapp_ticket_submissions (support_session_id);
CREATE INDEX whatsapp_ticket_submissions_opened_idx ON whatsapp_ticket_submissions (business_phone_id, opened_at);
