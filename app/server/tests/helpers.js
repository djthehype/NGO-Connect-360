import pg from 'pg';
import request from 'supertest';

const BASE = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://ngo:ngo@localhost:5433/postgres';
const TEST_DB = 'ngoconnect_test';

/** Creates the throwaway test database if needed and boots the app against it. */
export async function boot() {
  const admin = new pg.Client({ connectionString: BASE });
  await admin.connect();
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [TEST_DB]);
  if (!exists.rowCount) await admin.query(`CREATE DATABASE ${TEST_DB}`);
  await admin.end();

  process.env.NODE_ENV = 'test';
  process.env.IMPORT_ALLOW_PRIVATE = 'true'; // lets importer tests fetch their local fixture server
  process.env.DATABASE_URL = BASE.replace(/\/[^/]*$/, `/${TEST_DB}`);

  const db = await import('../src/db.js');
  const { createApp } = await import('../src/app.js');

  // Safety net: config is read once, at first import. If anything imported the DB module before this
  // function ran (e.g. a static import in a test file), the pool would point at the dev database,
  // and the TRUNCATE below would wipe it. Refuse instead.
  const { config } = await import('../src/config.js');
  if (new URL(config.databaseUrl).pathname !== `/${TEST_DB}`) {
    throw new Error(
      `Refusing to run: the app is connected to "${new URL(config.databaseUrl).pathname.slice(1)}", not "${TEST_DB}". ` +
      'Do not statically import src/db.js (or anything that imports it) at the top of a test file.',
    );
  }
  await db.migrate();
  await db.pool.query('TRUNCATE registrations, events, ngos, users, event_sources, geocode_cache, places RESTART IDENTITY CASCADE');
  return { app: createApp(), db, close: () => db.pool.end() };
}

let counter = 0;

/** Registers a user and returns a supertest agent that carries their session cookie. */
export async function signUp(app, overrides = {}) {
  const agent = request.agent(app);
  const n = ++counter;
  const body = {
    name: `Test User ${n}`,
    email: `user${n}-${Date.now()}@test.org`,
    password: 'Password123',
    role: 'volunteer',
    ...overrides,
  };
  if (body.role === 'ngo' && !body.orgName) body.orgName = `Org ${n}`;
  const res = await agent.post('/api/auth/register').send(body);
  if (res.status !== 201) throw new Error(`signUp failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { agent, user: res.body.user, credentials: body };
}

export const futureDate = (days = 7) => new Date(Date.now() + days * 86_400_000).toISOString();

export const sampleEvent = (overrides = {}) => ({
  title: 'Beach Clean-up',
  description: 'Clean the beach together with friends and neighbours.',
  category: 'environment',
  tags: ['cleanup', 'outdoors'],
  city: 'Noida',
  lat: 28.5355,
  lng: 77.391,
  startsAt: futureDate(),
  capacity: 10,
  ...overrides,
});
