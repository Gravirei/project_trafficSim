-- V030: what the console renders for a suggestion or an incident, next to what
-- they already say.
--
-- The English title, why and analysis stay: the audit log, the work order and
-- the model read them, and so does a row written before the keys existed. The
-- keyed text travels beside them in the shape the analysers write — an object
-- of { key, params, text } — and `analysis_language` says which language the
-- prose was written in when a model, rather than a template, wrote it.

ALTER TABLE suggestion
  ADD COLUMN IF NOT EXISTS title_i18n JSONB,
  ADD COLUMN IF NOT EXISTS why_i18n JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS analysis_i18n JSONB,
  ADD COLUMN IF NOT EXISTS analysis_language TEXT;

ALTER TABLE incident
  ADD COLUMN IF NOT EXISTS title_i18n JSONB,
  ADD COLUMN IF NOT EXISTS why_i18n JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS analysis_i18n JSONB,
  ADD COLUMN IF NOT EXISTS analysis_language TEXT;
