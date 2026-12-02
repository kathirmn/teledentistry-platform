-- 001_init: metadata-only persistence. NO media, snapshots, chat text or patient data are ever stored here.

CREATE TABLE IF NOT EXISTS clinics (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id   UUID REFERENCES clinics(id) ON DELETE SET NULL,
  email       TEXT UNIQUE,
  role        TEXT NOT NULL CHECK (role IN ('junior_clinician', 'senior_specialist', 'clinic_admin')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS consultation_rooms (
  id            TEXT PRIMARY KEY CHECK (id ~ '^CASE-[A-Z0-9]{6}$'),
  clinic_id     UUID REFERENCES clinics(id) ON DELETE SET NULL,
  host_id       TEXT,
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('scheduled', 'open', 'ended')),
  scheduled_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at      TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS room_participants (
  id              BIGSERIAL PRIMARY KEY,
  room_id         TEXT NOT NULL REFERENCES consultation_rooms(id) ON DELETE CASCADE,
  participant_id  TEXT NOT NULL,
  role            TEXT NOT NULL CHECK (role IN ('junior-dentist', 'senior-doctor', 'mobile-cam')),
  joined_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  left_at         TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS room_participants_room_idx ON room_participants (room_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  id        BIGSERIAL PRIMARY KEY,
  ts        TIMESTAMPTZ NOT NULL DEFAULT now(),
  event     TEXT NOT NULL,
  room_id   TEXT,
  actor_id  TEXT,
  role      TEXT,
  ip_hash   TEXT,
  meta      JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS audit_logs_room_ts_idx ON audit_logs (room_id, ts);
CREATE INDEX IF NOT EXISTS audit_logs_event_ts_idx ON audit_logs (event, ts);

-- Audit log is append-only.
CREATE OR REPLACE FUNCTION audit_logs_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_logs_no_update ON audit_logs;
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable();
