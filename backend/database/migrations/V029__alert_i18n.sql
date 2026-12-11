-- V029: what the console renders for an alert, next to what it already says.
--
-- An alert keeps its English title and detail — the audit log, the CSV and the
-- model all read those — and gains the message key and the parameters the
-- console renders in the reader's language.

ALTER TABLE alerts
  ADD COLUMN IF NOT EXISTS title_key TEXT,
  ADD COLUMN IF NOT EXISTS detail_key TEXT,
  ADD COLUMN IF NOT EXISTS params JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Existing alerts are keyed by rule, so the console has a key to render. Their
-- parameters are left empty on purpose: a placeholder with no parameter falls
-- back to the English the row already holds, and the engine fills the
-- parameters in the next time the rule is evaluated.
UPDATE alerts SET title_key = 'server.alerts.queueOverflow.title',
                  detail_key = 'server.alerts.queueOverflow.detail'
 WHERE rule = 'queue_overflow' AND state <> 'resolved';

UPDATE alerts SET title_key = 'server.alerts.longWait.title',
                  detail_key = 'server.alerts.longWait.detail'
 WHERE rule = 'long_wait' AND state <> 'resolved';

UPDATE alerts SET title_key = 'server.alerts.detectorFault.title',
                  detail_key = 'server.alerts.detectorFault.detail'
 WHERE rule = 'detector_fault' AND state <> 'resolved';

-- The comms detail names the cabinet's state, so the key follows the state the
-- cabinet reports now; the engine rewrites it on the next evaluation.
UPDATE alerts a
   SET title_key = 'server.alerts.commsLoss.title',
       detail_key = CASE d.comms_state
                      WHEN 'online'   THEN 'server.alerts.commsLoss.detailOnline'
                      WHEN 'degraded' THEN 'server.alerts.commsLoss.detailDegraded'
                      WHEN 'offline'  THEN 'server.alerts.commsLoss.detailOffline'
                      ELSE 'server.alerts.commsLoss.detailUnknown'
                    END
  FROM devices d
 WHERE a.rule = 'comms_loss' AND a.state <> 'resolved' AND d.junction_id = a.junction_id;

UPDATE alerts SET title_key = 'server.alerts.batteryPower.title',
                  detail_key = 'server.alerts.batteryPower.detail'
 WHERE rule = 'battery_power' AND state <> 'resolved';

UPDATE alerts SET title_key = 'server.alerts.phaseDrift.title',
                  detail_key = 'server.alerts.phaseDrift.detail'
 WHERE rule = 'phase_drift' AND state <> 'resolved';

-- An AI fallback alert only exists once a review has failed to apply.
UPDATE alerts SET title_key = 'server.alerts.aiFallback.title',
                  detail_key = 'server.alerts.aiFallback.detailKept'
 WHERE rule = 'ai_fallback' AND state <> 'resolved';
