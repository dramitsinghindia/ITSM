/**
 * Versioned database migrations.
 *
 * Applies backend/db/migrations/NNNN_name.sql in order, each in its own
 * transaction, and records it in schema_migrations with a checksum. Runs as the
 * owner role (PG_MIGRATION_USER), never as the application role. A Postgres
 * advisory lock makes concurrent runs (several pods starting) safe.
 *
 * Existing databases created before migrations existed are baselined: if the
 * core schema is already present, 0001 is recorded without being re-run.
 *
 * After migrating it (optionally) sets the itsm_app login password from
 * APP_DB_PASSWORD and loads demo data when SEED_DEMO_DATA=true.
 *
 * Usage: node dist/db/migrate.js [--seed] [--status]
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

const LOCK_KEY = 72_465_001; // arbitrary, constant across releases
const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;

interface Migration {
  version: string;
  name: string;
  file: string;
  sql: string;
  checksum: string;
}

function dbDir(): string {
  // dist/db/migrate.js -> <root>/db ; src/db/migrate.ts -> <root>/db
  const candidates = [process.env.DB_DIR, join(__dirname, '..', '..', 'db'), join(process.cwd(), 'db')].filter(Boolean) as string[];
  const found = candidates.find((d) => existsSync(join(d, 'migrations')));
  if (!found) throw new Error(`Migrations directory not found (looked in ${candidates.join(', ')})`);
  return found;
}

function loadMigrations(dir: string): Migration[] {
  const migrations = readdirSync(join(dir, 'migrations'))
    .filter((f) => FILE_PATTERN.test(f))
    .sort()
    .map((file) => {
      const [, version, name] = FILE_PATTERN.exec(file)!;
      // Normalise line endings so a Windows checkout does not change the checksum.
      const sql = readFileSync(join(dir, 'migrations', file), 'utf8').replace(/\r\n/g, '\n');
      return { version, name, file, sql, checksum: createHash('sha256').update(sql).digest('hex') };
    });
  const versions = new Set<string>();
  for (const m of migrations) {
    if (versions.has(m.version)) throw new Error(`Duplicate migration version ${m.version}`);
    versions.add(m.version);
  }
  return migrations;
}

const log = (msg: string) => console.log(`[migrate] ${msg}`);

async function main() {
  const args = new Set(process.argv.slice(2));
  const dir = dbDir();
  const migrations = loadMigrations(dir);

  const client = new Client({
    host: process.env.PG_HOST || 'localhost',
    port: parseInt(process.env.PG_PORT || '5432', 10),
    database: process.env.PG_DATABASE || 'itsm',
    user: process.env.PG_MIGRATION_USER || process.env.PG_USER || 'itsm_owner',
    password: process.env.PG_MIGRATION_PASSWORD || process.env.PG_PASSWORD || 'itsm_password',
    application_name: 'itsm-migrate',
  });
  await client.connect();

  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    text PRIMARY KEY,
        name       text NOT NULL,
        checksum   text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now(),
        baselined  boolean NOT NULL DEFAULT false
      )`);

    const applied = new Map<string, { checksum: string }>(
      (await client.query('SELECT version, checksum FROM schema_migrations')).rows.map((r) => [r.version, r]),
    );

    if (args.has('--status')) {
      for (const m of migrations) log(`${m.version} ${m.name}: ${applied.has(m.version) ? 'applied' : 'pending'}`);
      return;
    }

    // Baseline a database that was initialised from schema.sql before migrations existed.
    if (applied.size === 0) {
      const { rows } = await client.query(`SELECT to_regclass('public.ticket') IS NOT NULL AS exists`);
      if (rows[0].exists) {
        const core = migrations[0];
        await client.query(
          'INSERT INTO schema_migrations (version, name, checksum, baselined) VALUES ($1, $2, $3, true)',
          [core.version, core.name, core.checksum],
        );
        applied.set(core.version, { checksum: core.checksum });
        log(`existing schema detected: baselined ${core.version}_${core.name}`);
      }
    }

    let ran = 0;
    for (const m of migrations) {
      const done = applied.get(m.version);
      if (done) {
        if (done.checksum !== m.checksum) {
          const msg = `${m.file} was changed after it was applied. Never edit an applied migration; add a new one.`;
          if (process.env.MIGRATE_ALLOW_CHECKSUM_MISMATCH === 'true') log(`WARNING: ${msg}`);
          else throw new Error(msg);
        }
        continue;
      }
      log(`applying ${m.file}`);
      await client.query('BEGIN');
      try {
        await client.query(m.sql);
        await client.query('INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)', [
          m.version,
          m.name,
          m.checksum,
        ]);
        await client.query('COMMIT');
        ran++;
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`${m.file} failed: ${(e as Error).message}`);
      }
    }
    log(ran === 0 ? 'database is up to date' : `applied ${ran} migration(s)`);

    // Fail the deploy if any tenant table is missing row-level security.
    const { rows: guard } = await client.query(`SELECT to_regprocedure('app.assert_tenant_rls()') IS NOT NULL AS present`);
    if (guard[0].present) {
      await client.query('SELECT app.assert_tenant_rls()');
      log('row-level security check passed');
    }

    // The application role's password is configuration, not schema, so it is set here.
    const appPassword = process.env.APP_DB_PASSWORD;
    if (appPassword) {
      const appUser = process.env.APP_DB_USER || 'itsm_app';
      const { rows } = await client.query(`SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', $1::text, $2::text) AS sql`, [
        appUser,
        appPassword,
      ]);
      await client.query(rows[0].sql);
      log(`password set for role ${appUser}`);
    }

    if (args.has('--seed') || process.env.SEED_DEMO_DATA === 'true') {
      const seedFile = join(dir, 'seed.sql');
      log('loading demo data (seed.sql)');
      await client.query('BEGIN');
      try {
        await client.query(readFileSync(seedFile, 'utf8'));
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`seed.sql failed: ${(e as Error).message}`);
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => undefined);
    await client.end();
  }
}

main().catch((e) => {
  console.error(`[migrate] ERROR: ${(e as Error).message}`);
  process.exit(1);
});
