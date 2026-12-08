# Deploying GREENWAVE

A single small VPS runs the whole system: PostgreSQL, the API, the Next.js app,
Caddy for TLS, and a nightly backup container. Nothing here has been deployed to
a real server yet — this is the verified procedure for when one exists.

## Prerequisites

- A Linux VPS with Docker and the Compose plugin. 2 vCPU and 4 GB RAM is
  enough; the simulation runs in one Node process.
- Two DNS records pointing at the VPS: the marketing host and the console host.
  Caddy provisions TLS certificates automatically once they resolve.
- Ports 80 and 443 open.

## First boot

1. Clone the repository onto the server and create the environment file:

   ```sh
   cp .env.production.example .env.production
   ```

2. Fill in every blank. Generate the secrets rather than typing them:

   ```sh
   openssl rand -hex 32   # JWT_SECRET
   openssl rand -base64 24  # DB_PASSWORD
   openssl rand -base64 24  # ADMIN_PASSWORD
   ```

   The compose file refuses to start when a required variable is missing, so
   there is no development default to fall back to.

3. Start the stack:

   ```sh
   docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
   ```

4. Migrations run automatically on backend start. Watch them:

   ```sh
   docker compose -f docker-compose.prod.yml logs -f backend
   ```

5. Seed the junctions. This is a one-off and is safe to re-run:

   ```sh
   docker compose -f docker-compose.prod.yml exec backend \
     node dist/scripts/seedJunctions.js
   ```

6. Sign in at the console host with `admin` and the `ADMIN_PASSWORD` you set.
   Change the password immediately — the seeded one is a bootstrap credential.

## What the public can reach

Caddy serves the marketing site on `MARKETING_HOST` and refuses `/app` on it,
so the public site cannot lead to the console. The console, the API and the
socket are on `CONSOLE_HOST`. The login page has no demo-account panel in a
production build; the gate is `NODE_ENV`, not an environment variable, so it
cannot be switched on by accident.

## The AI layer

Leave `AI_API_KEY` empty to run without it: the layer stays off and the
adaptive controller runs unchanged. Setting it seeds the key on first boot and
enables the layer. The key is read at runtime, is never a build argument, and
never reaches the browser — the frontend talks only to the backend.

Rotating the key is deliberate: the boot seed will not overwrite a key that is
already stored. Change it through the AI control screen, or clear it in the
database and restart.

## Backups

The `backup` container dumps the database nightly into the `backups` volume and
removes dumps older than `BACKUP_KEEP_DAYS`. To restore:

```sh
docker compose -f docker-compose.prod.yml exec postgres \
  psql -U "$DB_USER" -d "$DB_NAME" -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'

gunzip -c /path/to/greenwave-<stamp>.sql.gz | \
  docker compose -f docker-compose.prod.yml exec -T postgres \
  psql -U "$DB_USER" -d "$DB_NAME"
```

Backups live on the same disk as the database. That protects against a bad
migration or an accidental delete, not against the disk failing. Copy them
off-site if that matters.

## Upgrades

```sh
git pull
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

Migrations are additive and run on start. Take a backup first if the change
touches the schema.

## Rollback

Revert to the previous commit and rebuild. Migrations are not reversed
automatically; if one added a column, the older build will ignore it. If one
dropped data, restore from a backup.

## Checking it is healthy

```sh
curl -s https://$CONSOLE_HOST/api/health
curl -s https://$CONSOLE_HOST/api/ready
docker compose -f docker-compose.prod.yml ps
```

`/api/health` answers while the process is up. `/api/ready` answers only when
the database is reachable, so a failing readiness check means the API is up but
cannot serve.
