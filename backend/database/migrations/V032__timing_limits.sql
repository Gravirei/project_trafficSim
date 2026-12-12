-- V032: bring every stored timing plan inside the controller's bounds.
--
-- thru 7–120 s, left 5–60 s, yellow 3–6 s, allred 1–4 s. A plan written before
-- these limits could hold a clearance interval shorter than a driver can react
-- to, so the rows are clamped here rather than left to be refused on the next
-- write. What changed is written to the audit log, where an operator can see
-- it, and echoed as a notice in the migration log.

DO $$
DECLARE
  row RECORD;
BEGIN
  FOR row IN
    SELECT junction_id, thru, left_phase, yellow, allred
      FROM phase_durations
     WHERE thru < 7 OR thru > 120
        OR left_phase < 5 OR left_phase > 60
        OR yellow < 3 OR yellow > 6
        OR allred < 1 OR allred > 4
     ORDER BY junction_id
  LOOP
    UPDATE phase_durations
       SET thru = LEAST(GREATEST(row.thru, 7), 120),
           left_phase = LEAST(GREATEST(row.left_phase, 5), 60),
           yellow = LEAST(GREATEST(row.yellow, 3), 6),
           allred = LEAST(GREATEST(row.allred, 1), 4),
           updated_at = NOW()
     WHERE junction_id = row.junction_id;

    RAISE NOTICE 'phase_durations % clamped from thru %, left %, yellow %, allred %',
      row.junction_id, row.thru, row.left_phase, row.yellow, row.allred;

    INSERT INTO audit_log (actor_id, actor_role, junction_id, action, before, after)
    VALUES (
      NULL,
      NULL,
      row.junction_id,
      'junction.durations_clamped',
      jsonb_build_object(
        'thru', row.thru, 'left', row.left_phase, 'yellow', row.yellow, 'allred', row.allred
      ),
      jsonb_build_object(
        'thru', LEAST(GREATEST(row.thru, 7), 120),
        'left', LEAST(GREATEST(row.left_phase, 5), 60),
        'yellow', LEAST(GREATEST(row.yellow, 3), 6),
        'allred', LEAST(GREATEST(row.allred, 1), 4),
        'via', 'system: timing limits'
      )
    );
  END LOOP;
END $$;

-- The same bounds, enforced by the database itself from here on, so a row
-- written by anything that skips the application still cannot be unsafe.
ALTER TABLE phase_durations
  DROP CONSTRAINT IF EXISTS phase_durations_timing_limits;

ALTER TABLE phase_durations
  ADD CONSTRAINT phase_durations_timing_limits CHECK (
    thru BETWEEN 7 AND 120
    AND left_phase BETWEEN 5 AND 60
    AND yellow BETWEEN 3 AND 6
    AND allred BETWEEN 1 AND 4
  );
