import { pool } from '../../db.js';
import { fetchText } from '../importer/fetcher.js';
import { geocodeAddress } from '../importer/geocode.js';
import { createRobotsChecker } from '../importer/robots.js';
import { GOONJ_CENTRES_URL, parseGoonjCentres } from './goonj.js';

// If the page suddenly parses to far fewer centres than this, the layout probably changed.
// Abort without touching existing data rather than "syncing" an empty list.
const MIN_EXPECTED = 10;

/** Progressively simpler address queries: full address, then its last 3 parts (area, city, PIN), then name + city. */
export function addressQueries(place) {
  const parts = place.address.split(',').map((s) => s.trim()).filter(Boolean);
  const queries = [];
  if (place.address) queries.push(`${place.address}, India`);
  if (parts.length > 3) queries.push(`${parts.slice(-3).join(', ')}, India`);
  queries.push(`${place.name}, ${place.city}, India`);
  return [...new Set(queries)];
}

/**
 * Reads Goonj's public dropping-centres page and stores the centres.
 * Idempotent; keeps existing coordinates if a later geocode fails; never throws away data on a bad parse.
 */
export async function syncGoonjCentres(deps = {}) {
  const fetch = deps.fetch ?? fetchText;
  const geocode = deps.geocode ?? geocodeAddress;
  const isAllowed = deps.isAllowed ?? createRobotsChecker(fetch);
  const url = deps.url ?? GOONJ_CENTRES_URL;
  const stats = { parsed: 0, inserted: 0, updated: 0, removed: 0, fromSource: 0, geocoded: 0, approximate: 0, unlocated: 0 };

  if (!(await isAllowed(url))) throw new Error(`robots.txt disallows fetching ${url}`);
  const page = await fetch(url, { maxBytes: 8 * 1024 * 1024 });
  if (page.status >= 400) throw new Error(`HTTP ${page.status} from ${url}`);

  const places = parseGoonjCentres(page.text);
  stats.parsed = places.length;
  if (places.length < MIN_EXPECTED) {
    throw new Error(`Found only ${places.length} centres on ${url} (expected at least ${MIN_EXPECTED}); the page layout may have changed. Nothing was changed.`);
  }

  for (const p of places) {
    let point = p.lat != null ? { lat: p.lat, lng: p.lng, precision: 'address' } : null;
    if (point) stats.fromSource++;

    if (!point) {
      for (const q of addressQueries(p)) {
        const g = await geocode(q);
        if (g) { point = { ...g, precision: 'address' }; stats.geocoded++; break; }
      }
    }
    if (!point) {
      const g = await geocode(`${p.city}, India`);
      if (g) { point = { ...g, precision: 'city' }; stats.approximate++; }
    }
    if (!point) stats.unlocated++;

    const { rows } = await pool.query(
      `INSERT INTO places (provider, external_id, kind, organiser, name, city, address, landmark, hours,
                           lat, lng, geo_precision, source_url, map_url, updated_at)
       VALUES ('goonj', $1, 'dropping-centre', 'Goonj', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
       ON CONFLICT (provider, external_id) DO UPDATE SET
         name = EXCLUDED.name, city = EXCLUDED.city, address = EXCLUDED.address, landmark = EXCLUDED.landmark,
         hours = EXCLUDED.hours, source_url = EXCLUDED.source_url, map_url = EXCLUDED.map_url, updated_at = now(),
         lat = COALESCE(EXCLUDED.lat, places.lat),
         lng = COALESCE(EXCLUDED.lng, places.lng),
         geo_precision = CASE WHEN EXCLUDED.lat IS NULL THEN places.geo_precision ELSE EXCLUDED.geo_precision END
       RETURNING (xmax = 0) AS inserted`,
      [p.externalId, p.name, p.city, p.address || null, p.landmark || null, p.hours || null,
       point?.lat ?? null, point?.lng ?? null, point?.precision ?? 'address', url, p.mapUrl],
    );
    rows[0].inserted ? stats.inserted++ : stats.updated++;
  }

  const gone = await pool.query(
    `DELETE FROM places WHERE provider = 'goonj' AND external_id <> ALL($1::text[])`,
    [places.map((p) => p.externalId)],
  );
  stats.removed = gone.rowCount;
  return stats;
}
