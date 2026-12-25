import { pool } from '../../db.js';
import { USER_AGENT } from './fetcher.js';

// OpenStreetMap Nominatim usage policy: identify the app, max 1 request/second, cache results.
const MIN_GAP_MS = 1100;
let lastCall = 0;

async function throttle() {
  const wait = lastCall + MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
}

/** address text -> { lat, lng } | null. Results (including "not found") are cached in Postgres. */
export async function geocodeAddress(query) {
  const key = query.trim().toLowerCase();
  if (!key) return null;

  const cached = await pool.query('SELECT lat, lng FROM geocode_cache WHERE query = $1', [key]);
  if (cached.rowCount) {
    const { lat, lng } = cached.rows[0];
    return lat == null ? null : { lat, lng };
  }

  await throttle();
  let results;
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(key)}`,
      { headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en' }, signal: AbortSignal.timeout(10_000) },
    );
    if (!res.ok) return null; // transient problem: don't cache it
    results = await res.json();
  } catch {
    return null;
  }

  const hit = results[0];
  const point = hit ? { lat: Number(hit.lat), lng: Number(hit.lon) } : null;
  await pool.query(
    'INSERT INTO geocode_cache (query, lat, lng) VALUES ($1,$2,$3) ON CONFLICT (query) DO NOTHING',
    [key, point?.lat ?? null, point?.lng ?? null],
  );
  return point;
}
