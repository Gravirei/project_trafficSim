# Database Migrations

The backend uses a versioned PostgreSQL migration runner. SQL migration files
live in `backend/database/migrations/`; pending files are applied in filename
order at server startup or through the CLI.

## Current migration sequence

```text
V001__initial_schema.sql       Core tables and indexes
V002__seed_signals.sql         Initial intersection and admin user
V003__junction_definitions.sql Junction definitions
V004__phase_durations.sql      Persisted phase timings
V005__event_preempt_ped_log.sql Event and request log tables
V006__seed_junctions.sql       Five junction definitions
V007__seed_admin_password.sql  One-time seeded admin password update
```

## Naming and tracking

New files follow `V###__short_snake_case_description.sql`. Use a number higher
than the current latest migration. The runner records applied filenames and
timestamps in the `migrations` table; it skips files already recorded. Each
migration is run in a database transaction.

Migration filenames containing `seed` (case-insensitive) trigger seeded-admin
password processing after their SQL is applied. The runner requires
`ADMIN_PASSWORD`, hashes it with bcrypt, and updates the seeded `admin` account.
There is no built-in default password. A migration is only processed once, so
changing `ADMIN_PASSWORD` after the relevant seed migrations have run does not
rotate the existing account password.

## Run migrations

The server applies pending migrations during startup. To run them directly from
the repository root:

```bash
npm run db:migrate --workspace=backend
```

Set the database connection values, `JWT_SECRET`, and `ADMIN_PASSWORD` in
`backend/.env` before the initial migration. For an existing database, V007
updates the admin password only if V007 has not already been recorded in the
`migrations` table. After that, use the application's password-management flow
or an intentional database administration procedure to change it.

## Add a migration

1. Add the next `V###__description.sql` file under
   `backend/database/migrations/`.
2. Write forward-only SQL and choose safe DDL/conflict behavior for the change.
   The runner applies each migration once and rolls back a failed migration.
3. If introducing or changing seeded admin data, account for the runner's
   `ADMIN_PASSWORD` handling on seed filenames.
4. Apply the migration against a development database and document its effect.
5. Commit the migration with the feature that needs it.
