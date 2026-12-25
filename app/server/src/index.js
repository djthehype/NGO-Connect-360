import { createApp } from './app.js';
import { config } from './config.js';
import { migrate, pool } from './db.js';

async function connectWithRetry(attempts = 20) {
  for (let i = 1; ; i++) {
    try {
      await migrate();
      return;
    } catch (err) {
      if (i >= attempts) throw err;
      console.log(`Database not ready (${err.code ?? err.message}), retrying ${i}/${attempts}...`);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

await connectWithRetry();

// Opt-in demo data for fresh deployments. Only runs when explicitly enabled AND there are no
// events yet, so it can never overwrite a database that real NGOs are using.
if (process.env.SEED_DEMO_DATA === 'true') {
  const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM events');
  if (rows[0].n === 0) {
    const { seedDemoData } = await import('../scripts/seed.js');
    await seedDemoData();
  } else {
    console.log('SEED_DEMO_DATA is set but events already exist; skipping seed.');
  }
}

// Opt-in, additive demo data for a live database: adds missing demo NGOs/events, never deletes anything.
if (process.env.TOPUP_DEMO_DATA === 'true') {
  const { topUpDemoData } = await import('../scripts/seed.js');
  await topUpDemoData();
}

// Optional automatic re-sync of imported event sources (IMPORT_INTERVAL_MINUTES=0 disables it).
if (config.importIntervalMinutes > 0) {
  const { syncAll } = await import('./services/importer/sync.js');
  const run = () => syncAll().then(
    (results) => results.forEach((r) => console.log(`[import] ${r.source.name}: ${r.stats.error ?? `${r.stats.found} events (+${r.stats.inserted} / -${r.stats.removed})`}`)),
    (err) => console.error('[import] failed:', err.message),
  );
  setInterval(run, config.importIntervalMinutes * 60_000).unref();
}

const server = createApp().listen(config.port, () =>
  console.log(`NGO Connect API listening on http://localhost:${config.port}`),
);

// One-time background load of Goonj's public donation centres (only when none are stored yet).
// Runs after the server is listening because geocoding is rate-limited (~1 request/second).
if (process.env.LOAD_GOONJ_CENTRES === 'true') {
  pool.query('SELECT COUNT(*)::int AS n FROM places').then(async ({ rows }) => {
    if (rows[0].n > 0) return console.log(`[places] ${rows[0].n} centres already stored; skipping load.`);
    console.log('[places] loading Goonj donation centres in the background…');
    const { syncGoonjCentres } = await import('./services/places/sync.js');
    const st = await syncGoonjCentres();
    console.log(`[places] done: ${st.parsed} centres (${st.fromSource} from source map link, ${st.geocoded} geocoded, ${st.approximate} city-level, ${st.unlocated} unlocated)`);
  }).catch((err) => console.error('[places] load failed:', err.message));
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => server.close(() => pool.end().then(() => process.exit(0))));
}
