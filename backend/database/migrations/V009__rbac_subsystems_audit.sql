-- Stage 2 — RBAC, subsystems and the audit trail.
--
-- Roles move from ADMIN|VIEWER to ADMIN|MAINTAINER. Control rights are derived
-- from subsystem assignment rather than stored per junction, so an
-- administrator can reassign a maintainer without touching junction rows.

-- 1. Roles -------------------------------------------------------------
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
UPDATE users SET role = 'MAINTAINER' WHERE role = 'VIEWER';
ALTER TABLE users
  ADD CONSTRAINT users_role_check CHECK (role IN ('ADMIN', 'MAINTAINER'));

-- 2. Forced password change on first login -----------------------------
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;

-- 3. Subsystems --------------------------------------------------------
CREATE TABLE IF NOT EXISTS subsystems (
    id          SERIAL PRIMARY KEY,
    slug        VARCHAR(50)  NOT NULL UNIQUE,
    name        VARCHAR(100) NOT NULL,
    description TEXT,
    created_at  TIMESTAMP    NOT NULL DEFAULT NOW()
);

-- 4. Junction belongs to exactly one subsystem -------------------------
CREATE TABLE IF NOT EXISTS junction_subsystem (
    junction_id  TEXT PRIMARY KEY REFERENCES junction_def(id) ON DELETE CASCADE,
    subsystem_id INTEGER NOT NULL REFERENCES subsystems(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_junction_subsystem_sub ON junction_subsystem(subsystem_id);

-- 5. Maintainer assigned to many subsystems ----------------------------
CREATE TABLE IF NOT EXISTS maintainer_subsystem (
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subsystem_id INTEGER NOT NULL REFERENCES subsystems(id) ON DELETE CASCADE,
    assigned_at  TIMESTAMP NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, subsystem_id)
);
CREATE INDEX IF NOT EXISTS idx_maintainer_subsystem_sub ON maintainer_subsystem(subsystem_id);

-- 6. Audit trail -------------------------------------------------------
-- Distinct from event_log: event_log records what a junction did, audit_log
-- records who did what to it.
CREATE TABLE IF NOT EXISTS audit_log (
    id          BIGSERIAL PRIMARY KEY,
    actor_id    INTEGER     REFERENCES users(id) ON DELETE SET NULL,
    actor_role  VARCHAR(20),
    junction_id TEXT        REFERENCES junction_def(id) ON DELETE SET NULL,
    action      VARCHAR(60) NOT NULL,
    before      JSONB,
    after       JSONB,
    created_at  TIMESTAMP   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_created  ON audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_junction ON audit_log(junction_id);
CREATE INDEX IF NOT EXISTS idx_audit_actor    ON audit_log(actor_id);

-- 7. Seed subsystems and place the existing junctions ------------------
INSERT INTO subsystems (slug, name, description) VALUES
    ('downtown-core', 'Downtown Core', 'Central business district approaches'),
    ('ring-district', 'Ring District', 'Inner ring road and plaza'),
    ('meridian',      'Meridian',      'Meridian corridor'),
    ('harbor-side',   'Harbor Side',   'Harbour and dock approaches'),
    ('five-points',   'Five Points',   'Five Points interchange')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO junction_subsystem (junction_id, subsystem_id)
SELECT j.id, s.id
FROM junction_def j
JOIN subsystems s ON s.slug = CASE j.id
    WHEN 'cross' THEN 'downtown-core'
    WHEN 'round' THEN 'ring-district'
    WHEN 'y'     THEN 'meridian'
    WHEN 't'     THEN 'harbor-side'
    WHEN 'penta' THEN 'five-points'
END
ON CONFLICT (junction_id) DO NOTHING;
