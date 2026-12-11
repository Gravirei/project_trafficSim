/**
 * Fills `daily_summary` for every finished day the data covers.
 *
 *   npm run ai:backfill-summary --workspace=backend
 *   npm run ai:backfill-summary --workspace=backend -- 2026-12-01 2026-12-10
 */
import pool from '../config/db';
import { backfill } from '../lib/ai/summary';

async function main(): Promise<void> {
  const [from, to] = process.argv.slice(2);
  const started = Date.now();
  const result = await backfill(from, to);
  const seconds = Math.round((Date.now() - started) / 1000);
  process.stdout.write(
    `daily_summary: ${result.days} day(s) × ${result.junctions} junction(s) in ${seconds}s\n`
  );
  await pool.end();
}

void main().catch((err) => {
  console.error('backfill failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
