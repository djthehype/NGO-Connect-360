import { pool } from '../../db.js';
import { fetchText } from './fetcher.js';
import { geocodeAddress } from './geocode.js';
import { normalizeEvent } from './normalize.js';
import {
  discoverEventLinks, discoverIcsLinks, extractJsonLdEvents, looksLikeIcs, parseIcs,
} from './parsers.js';
import { createRobotsChecker } from './robots.js';

const PAGE_DELAY_MS = 700; // be polite when walking a listing's detail pages
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Finds raw events on a source URL. In order of preference:
 *   1. the URL is itself an .ics feed
 *   2. the page embeds schema.org JSON-LD events
 *   3. the page advertises an .ics calendar feed
 *   4. the page links to individual event pages that embed JSON-LD (one level deep, capped)
 */
export async function collectRawEvents(url, { fetch, isAllowed, sleep }) {
  if (!(await isAllowed(url))) throw new Error(`robots.txt disallows fetching ${url}`);
  const page = await fetch(url);
  if (page.status >= 400) throw new Error(`HTTP ${page.status} from ${url}`);

  const events = [];
  const add = (list, base) => list.forEach((e) => events.push({ ...e, _base: base }));
  let pages = 1;

  if (looksLikeIcs(page.text, page.contentType, page.url)) {
    add(parseIcs(page.text), page.url);
    return { events, pages, via: 'ics' };
  }

  add(extractJsonLdEvents(page.text), page.url);
  if (events.length) return { events, pages, via: 'json-ld' };

  for (const icsUrl of discoverIcsLinks(page.text, page.url).slice(0, 3)) {
    if (!(await isAllowed(icsUrl))) continue;
    try {
      const res = await fetch(icsUrl);
      pages++;
      if (res.status < 400 && looksLikeIcs(res.text, res.contentType, res.url)) add(parseIcs(res.text), page.url);
    } catch { /* try the next feed */ }
    if (events.length) return { events, pages, via: 'ics-feed' };
  }

  for (const link of discoverEventLinks(page.text, page.url)) {
    if (!(await isAllowed(link))) continue;
    await sleep(PAGE_DELAY_MS);
    try {
      const res = await fetch(link);
      pages++;
      if (res.status < 400) add(extractJsonLdEvents(res.text).map((e) => ({ ...e, url: e.url || res.url })), res.url);
    } catch { /* skip pages that fail */ }
  }
  return { events, pages, via: events.length ? 'event-pages' : 'none' };
}

const running = new Set();

/**
 * Pulls one source's events into the database. Idempotent: running it twice changes nothing.
 * Never throws: failures are recorded on the source row and returned as `stats.error`.
 */
export async function syncSource(source, deps = {}) {
  const fetch = deps.fetch ?? fetchText;
  const geocode = deps.geocode ?? geocodeAddress;
  const sleep = deps.sleep ?? defaultSleep;
  const isAllowed = deps.isAllowed ?? createRobotsChecker(fetch);
  const now = deps.now ?? new Date();
  const stats = { found: 0, inserted: 0, updated: 0, removed: 0, skipped: 0, geocoded: 0, unlocated: 0, via: 'none' };

  if (running.has(source.id)) return { ...stats, error: 'A sync for this source is already running' };
  running.add(source.id);

  try {
    const collected = await collectRawEvents(source.url, { fetch, isAllowed, sleep });
    stats.via = collected.via;

    const rows = new Map();
    for (const raw of collected.events) {
      const row = normalizeEvent(raw, source, { now });
      if (!row) stats.skipped++;
      else rows.set(row.externalId, row);
    }
    stats.found = rows.size;

    for (const row of rows.values()) {
      let { lat, lng } = row;
      if (lat == null && row.geocodeQuery) {
        const point = await geocode(row.geocodeQuery);
        if (point) { ({ lat, lng } = point); stats.geocoded++; }
      }
      // No usable location info at all: assume the organisation's home area, if the operator gave one.
      if (lat == null && !row.online && !row.hasLocationInfo && source.default_lat != null) {
        lat = source.default_lat;
        lng = source.default_lng;
      }
      if (lat == null && !row.online) stats.unlocated++;

      const { rows: result } = await pool.query(
        `INSERT INTO events (source_id, external_id, external_url, organiser, title, description,
                             category, tags, city, lat, lng, starts_at, capacity)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NULL)
         ON CONFLICT (source_id, external_id) WHERE source_id IS NOT NULL DO UPDATE SET
           external_url = EXCLUDED.external_url, organiser = EXCLUDED.organiser, title = EXCLUDED.title,
           description  = EXCLUDED.description,  category  = EXCLUDED.category,  tags  = EXCLUDED.tags,
           city = EXCLUDED.city, starts_at = EXCLUDED.starts_at,
           lat = COALESCE(EXCLUDED.lat, events.lat), lng = COALESCE(EXCLUDED.lng, events.lng)
         RETURNING (xmax = 0) AS inserted`,
        [source.id, row.externalId, row.externalUrl, row.organiser, row.title, row.description,
         row.category, row.tags, row.city, lat, lng, row.startsAt],
      );
      result[0].inserted ? stats.inserted++ : stats.updated++;
    }

    // Upcoming events the organiser has since dropped. Skipped when nothing was found, so a
    // site redesign that breaks parsing can't wipe a source's events.
    if (rows.size > 0) {
      const gone = await pool.query(
        `DELETE FROM events WHERE source_id = $1 AND starts_at >= $3 AND external_id <> ALL($2::text[])`,
        [source.id, [...rows.keys()], now],
      );
      stats.removed = gone.rowCount;
    }

    await pool.query(
      `UPDATE event_sources SET last_synced_at = now(), last_status = $2, last_error = NULL WHERE id = $1`,
      [source.id, rows.size ? 'ok' : 'no events found'],
    );
  } catch (err) {
    stats.error = err.message;
    await pool.query(
      `UPDATE event_sources SET last_synced_at = now(), last_status = 'error', last_error = $2 WHERE id = $1`,
      [source.id, err.message.slice(0, 500)],
    );
  } finally {
    running.delete(source.id);
  }
  return stats;
}

export async function syncAll(deps) {
  const { rows } = await pool.query('SELECT * FROM event_sources WHERE active ORDER BY id');
  const results = [];
  for (const source of rows) results.push({ source, stats: await syncSource(source, deps) });
  return results;
}
