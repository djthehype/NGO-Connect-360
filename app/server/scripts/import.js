// Manage imported-event sources.
//
//   npm run import -- add <url> --name "Org name" [--city Delhi] [--lat 28.6 --lng 77.2]
//   npm run import -- list
//   npm run import -- sync [--id 3]        fetch events now (all active sources, or one)
//   npm run import -- remove <id>          delete a source and the events it imported
//   npm run import -- centres              load Goonj's public dropping centres (places, not events)
//
// <url> may be an event listing page, a single event page, or an .ics calendar feed.
import { migrate, pool } from '../src/db.js';
import { assertPublicUrl } from '../src/services/importer/fetcher.js';
import { syncSource } from '../src/services/importer/sync.js';
import { syncGoonjCentres } from '../src/services/places/sync.js';

const [command, ...rest] = process.argv.slice(2);

const flags = {};
const positional = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) flags[rest[i].slice(2)] = rest[++i];
  else positional.push(rest[i]);
}

const fail = (msg) => { console.error(msg); process.exitCode = 1; };
const fmt = (stats) =>
  `found ${stats.found} (new ${stats.inserted}, updated ${stats.updated}, removed ${stats.removed}, ` +
  `skipped ${stats.skipped}, geocoded ${stats.geocoded}, without location ${stats.unlocated}) via ${stats.via}`;

await migrate();
try {
  if (command === 'add') {
    const [rawUrl] = positional;
    if (!rawUrl || !flags.name) throw new Error('Usage: add <url> --name "Org name" [--city C] [--lat N --lng N]');
    const url = (await assertPublicUrl(rawUrl)).href;
    const { rows } = await pool.query(
      `INSERT INTO event_sources (name, url, default_city, default_lat, default_lng)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (url) DO UPDATE SET name = EXCLUDED.name, active = true RETURNING *`,
      [flags.name, url, flags.city ?? null, flags.lat ? Number(flags.lat) : null, flags.lng ? Number(flags.lng) : null],
    );
    console.log(`Source #${rows[0].id} saved: ${rows[0].name} (${rows[0].url})`);
    console.log('Fetching now…');
    console.log(fmt(await syncSource(rows[0])));
  } else if (command === 'list') {
    const { rows } = await pool.query(
      `SELECT s.*, (SELECT COUNT(*)::int FROM events e WHERE e.source_id = s.id) AS events
       FROM event_sources s ORDER BY id`,
    );
    if (!rows.length) console.log('No sources yet. Add one with: npm run import -- add <url> --name "Org"');
    for (const s of rows) {
      console.log(`#${s.id} ${s.name}  [${s.active ? 'active' : 'paused'}]  ${s.events} events\n   ${s.url}\n   last sync: ${s.last_synced_at?.toISOString() ?? 'never'}  status: ${s.last_status ?? '-'}${s.last_error ? `  error: ${s.last_error}` : ''}`);
    }
  } else if (command === 'sync') {
    const { rows } = flags.id
      ? await pool.query('SELECT * FROM event_sources WHERE id = $1', [Number(flags.id)])
      : await pool.query('SELECT * FROM event_sources WHERE active ORDER BY id');
    if (!rows.length) throw new Error('No matching sources.');
    for (const source of rows) {
      const stats = await syncSource(source);
      console.log(`#${source.id} ${source.name}: ${stats.error ? `ERROR ${stats.error}` : fmt(stats)}`);
    }
  } else if (command === 'centres') {
    console.log('Reading https://goonj.org/dropping-centres/ and locating each centre (about 1 request/second to OpenStreetMap, cached)…');
    const st = await syncGoonjCentres();
    console.log(`parsed ${st.parsed} centres (new ${st.inserted}, updated ${st.updated}, removed ${st.removed}); ` +
      `location from source map link ${st.fromSource}, geocoded ${st.geocoded}, city-level only ${st.approximate}, unlocated ${st.unlocated}`);
  } else if (command === 'remove') {
    const id = Number(positional[0]);
    if (!id) throw new Error('Usage: remove <id>');
    const { rowCount } = await pool.query('DELETE FROM event_sources WHERE id = $1', [id]);
    console.log(rowCount ? `Source #${id} and its imported events removed.` : `No source #${id}.`);
  } else {
    console.log('Commands: add <url> --name "Org" | list | sync [--id N] | remove <id> | centres');
  }
} catch (err) {
  fail(err.message);
} finally {
  await pool.end();
}
