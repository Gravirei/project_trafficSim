-- V025: maintainers as people — zones, roles, permissions, shifts, leave, invites.
--
-- Zones are the existing `subsystems` tables, renamed in the UI only. The five
-- V009 placeholders meant nothing geographically (the seed assigned junctions
-- round-robin), so they are replaced by five real zones and every junction is
-- reassigned by its code.

ALTER TABLE subsystems
  ADD COLUMN IF NOT EXISTS color TEXT,
  ADD COLUMN IF NOT EXISTS sort  INT;

-- The new zones --------------------------------------------------------------

INSERT INTO subsystems (slug, name, description, color, sort)
VALUES
  ('west',    'West',    'Greater Road, Medical College, Ghosh Para',              '#7d8cff', 1),
  ('north',   'North',   'Upashahar, Station Road, Airport Road, Shahmukhdum',     '#3fcfb6', 2),
  ('central', 'Central', 'New Market, Natore Road, Sagarpara, Ghoramara',          '#f2c14b', 3),
  ('east',    'East',    'Eastern ring junctions T22, T25–T27',                    '#e88ac6', 4),
  ('highway', 'Highway', 'Dhaka–Rajshahi Highway, Fultola Ghat',                    '#ff8a5b', 5)
ON CONFLICT (slug) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description,
  color = EXCLUDED.color,
  sort = EXCLUDED.sort;

-- Every junction into exactly one zone, by code ------------------------------

WITH zone_junction (slug, code) AS (
  VALUES
    ('west',    'T01'), ('west',    'T02'), ('west',    'T09'), ('west',    'T15'),
    ('west',    'T23'), ('west',    'T24'),
    ('north',   'T06'), ('north',   'T08'), ('north',   'T10'), ('north',   'T14'),
    ('north',   'T16'), ('north',   'T17'), ('north',   'T20'),
    ('central', 'T04'), ('central', 'T05'), ('central', 'T07'), ('central', 'T18'),
    ('central', 'T19'), ('central', 'T21'),
    ('east',    'T22'), ('east',    'T25'), ('east',    'T26'), ('east',    'T27'),
    ('highway', 'T03'), ('highway', 'T11'), ('highway', 'T12'), ('highway', 'T13'),
    ('highway', 'T28')
)
INSERT INTO junction_subsystem (junction_id, subsystem_id)
SELECT j.id, s.id
  FROM zone_junction zj
  JOIN junction_def j ON j.code = zj.code
  JOIN subsystems s ON s.slug = zj.slug
ON CONFLICT (junction_id) DO UPDATE SET subsystem_id = EXCLUDED.subsystem_id;

-- The placeholders only go once every junction has a real zone ---------------

DELETE FROM subsystems
 WHERE slug IN ('downtown-core', 'ring-district', 'meridian', 'harbor-side', 'five-points')
   AND NOT EXISTS (SELECT 1 FROM junction_subsystem js WHERE js.subsystem_id = subsystems.id);

-- Primary or backup in a zone ------------------------------------------------

ALTER TABLE maintainer_subsystem
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'primary'
    CHECK (role IN ('primary', 'backup'));

-- The person -----------------------------------------------------------------

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS full_name      TEXT,
  ADD COLUMN IF NOT EXISTS phone          TEXT,
  ADD COLUMN IF NOT EXISTS title          TEXT,
  ADD COLUMN IF NOT EXISTS status         TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'suspended')),
  ADD COLUMN IF NOT EXISTS suspended_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS suspended_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS token_version  INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_login_at  TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_users_status ON users (status);

-- What a maintainer may do ---------------------------------------------------

CREATE TABLE IF NOT EXISTS maintainer_permission (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  perm    TEXT NOT NULL CHECK (perm IN ('control', 'mode', 'manual', 'preempt')),
  PRIMARY KEY (user_id, perm)
);

-- Everyone who already exists gets the technician set: control, mode, preempt.
INSERT INTO maintainer_permission (user_id, perm)
SELECT u.id, p.perm
  FROM users u
  CROSS JOIN (VALUES ('control'), ('mode'), ('preempt')) AS p(perm)
 WHERE u.role = 'MAINTAINER'
ON CONFLICT DO NOTHING;

-- Shifts, leave and invites --------------------------------------------------

CREATE TABLE IF NOT EXISTS shift (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day     DATE NOT NULL,
  kind    TEXT NOT NULL CHECK (kind IN ('M', 'E', 'N')),
  PRIMARY KEY (user_id, day)
);

CREATE INDEX IF NOT EXISTS idx_shift_day ON shift (day);

CREATE TABLE IF NOT EXISTS leave (
  id         BIGSERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_day   DATE NOT NULL,
  to_day     DATE NOT NULL,
  note       TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (to_day >= from_day)
);

CREATE INDEX IF NOT EXISTS idx_leave_user ON leave (user_id, from_day, to_day);

-- Only a SHA-256 of the token is ever stored; the token itself is shown once.
CREATE TABLE IF NOT EXISTS invite (
  id         BIGSERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_invite_user ON invite (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_invite_token ON invite (token_hash);
