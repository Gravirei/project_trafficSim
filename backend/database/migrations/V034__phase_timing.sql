-- V034: a timing plan per phase.
--
-- Until now one through green and one left green served every phase of that
-- kind at a junction. Each phase now carries its own fixed-mode green and its
-- own adaptive range, so a plan can follow the traffic on one approach without
-- moving the others. Yellow, all-red and the truck share stay per junction in
-- phase_durations.
--
-- The rows are seeded from the values already in use, so nothing changes on
-- the day this lands: every phase of a kind starts at the green its junction
-- had, and every range starts at the controller's own bounds.
--
-- The per-kind green limit (through 7–120 s, left 5–60 s) depends on the
-- phase's kind in junction_def.phases, so it is enforced in code rather than
-- here; this constraint is the outer bound.

CREATE TABLE IF NOT EXISTS phase_timing (
  junction_id  TEXT        NOT NULL REFERENCES junction_def(id) ON DELETE CASCADE,
  phase_idx    INTEGER     NOT NULL,
  green        NUMERIC     NOT NULL CHECK (green BETWEEN 5 AND 120),
  min_green    NUMERIC     NOT NULL CHECK (min_green BETWEEN 5 AND 60),
  max_green    NUMERIC     NOT NULL CHECK (max_green BETWEEN 5 AND 60),
  ai_min_green NUMERIC,
  ai_max_green NUMERIC,
  ai_set_at    TIMESTAMPTZ,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (junction_id, phase_idx),
  CHECK (min_green < max_green),
  CHECK (ai_min_green IS NULL OR (ai_min_green >= min_green AND ai_min_green <= max_green)),
  CHECK (ai_max_green IS NULL OR (ai_max_green >= min_green AND ai_max_green <= max_green))
);

INSERT INTO phase_timing (junction_id, phase_idx, green, min_green, max_green)
SELECT j.id,
       (phase.ord - 1)::integer,
       CASE
         WHEN phase.value->>'dur' = 'left' THEN COALESCE(d.left_phase, 7)
         ELSE COALESCE(d.thru, 14)
       END,
       5,
       60
  FROM junction_def j
  CROSS JOIN LATERAL jsonb_array_elements(j.phases) WITH ORDINALITY AS phase(value, ord)
  LEFT JOIN phase_durations d ON d.junction_id = j.id
 ON CONFLICT (junction_id, phase_idx) DO NOTHING;
