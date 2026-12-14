-- 002_institution_staff_and_departments: Departments, Senior Staff, Multi-Department Mapping & Floor Policies.

CREATE TABLE IF NOT EXISTS institution_departments (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id TEXT NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  code           TEXT,
  chair_count    INTEGER NOT NULL DEFAULT 20,
  checkpoints    JSONB NOT NULL DEFAULT '["Caries Check","Access Opening","Prep Margin","Restoration","Final Sign-Off","Urgent"]'::jsonb,
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  sort_order     INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS institution_departments_inst_name_idx
  ON institution_departments (institution_id, lower(name));

CREATE TABLE IF NOT EXISTS institution_staff (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id            TEXT NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  full_name                 TEXT NOT NULL,
  email                     TEXT NOT NULL,
  designation               TEXT NOT NULL DEFAULT 'Senior Staff',
  password_hash             TEXT NOT NULL,
  status                    TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  token_version             INTEGER NOT NULL DEFAULT 1,
  can_view_all_departments  BOOLEAN,
  max_grid_chairs           INTEGER NOT NULL DEFAULT 20,
  last_login_at             TIMESTAMPTZ,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS institution_staff_inst_email_idx
  ON institution_staff (institution_id, lower(email));

CREATE TABLE IF NOT EXISTS institution_staff_departments (
  staff_id      UUID NOT NULL REFERENCES institution_staff(id) ON DELETE CASCADE,
  department_id UUID NOT NULL REFERENCES institution_departments(id) ON DELETE CASCADE,
  is_primary    BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (staff_id, department_id)
);

-- Idempotent backfill of existing institutions.departments JSONB arrays into institution_departments
INSERT INTO institution_departments (institution_id, name, sort_order)
SELECT
  i.id,
  trim(d.val),
  (d.ord - 1)::int
FROM institutions i
CROSS JOIN LATERAL jsonb_array_elements_text(
  CASE WHEN jsonb_typeof(i.departments) = 'array' THEN i.departments ELSE '[]'::jsonb END
) WITH ORDINALITY AS d(val, ord)
WHERE trim(d.val) <> ''
ON CONFLICT (institution_id, lower(name)) DO NOTHING;
