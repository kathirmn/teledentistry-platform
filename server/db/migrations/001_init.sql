-- 001_init: Superadmin, Multi-Institution & Dynamic Platform Config schema for Neon PostgreSQL.

CREATE TABLE IF NOT EXISTS institutions (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  short_name   TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  departments  JSONB NOT NULL DEFAULT '[]'::jsonb,
  settings     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS institution_admins (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  TEXT NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  full_name       TEXT NOT NULL,
  email           TEXT NOT NULL,
  role_label      TEXT NOT NULL DEFAULT 'Admin',
  password_hash   TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  token_version   INTEGER NOT NULL DEFAULT 1,
  last_login_at   TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS institution_admins_inst_email_idx
  ON institution_admins (institution_id, lower(email));

CREATE TABLE IF NOT EXISTS platform_config (
  key         TEXT PRIMARY KEY,
  value       JSONB NOT NULL,
  updated_by  TEXT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS superadmin_audit_logs (
  id          BIGSERIAL PRIMARY KEY,
  actor_email TEXT NOT NULL,
  action      TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id   TEXT,
  metadata    JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_hash     TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS superadmin_audit_logs_created_idx
  ON superadmin_audit_logs (created_at DESC);

CREATE TABLE IF NOT EXISTS institution_session_logs (
  id                  BIGSERIAL PRIMARY KEY,
  room_id             TEXT NOT NULL,
  institution_id      TEXT NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  department_label    TEXT,
  started_at          TIMESTAMPTZ,
  ended_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  duration_sec        INTEGER NOT NULL DEFAULT 0,
  specialist_joined   BOOLEAN NOT NULL DEFAULT false,
  snapshot_count      INTEGER NOT NULL DEFAULT 0,
  worst_network_stage TEXT NOT NULL DEFAULT 'optimal',
  shed_count          INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS institution_session_logs_inst_ended_idx
  ON institution_session_logs (institution_id, ended_at DESC);
