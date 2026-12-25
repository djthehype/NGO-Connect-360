/**
 * Pure parsers: HTML / iCalendar text in, plain "raw event" objects out.
 *   { id, title, description, startsAt: Date, url, venue, address, city, lat, lng,
 *     keywords: string[], organiser, online: boolean }
 * No network or database access here, so everything is unit-testable.
 */

/* ---------------------------- schema.org JSON-LD ---------------------------- */

const LD_SCRIPT = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

function* walk(node, depth = 0) {
  if (depth > 8 || node == null) return;
  if (Array.isArray(node)) {
    for (const n of node) yield* walk(n, depth + 1);
  } else if (typeof node === 'object') {
    yield node;
    for (const key of ['@graph', 'itemListElement', 'item', 'subEvent', 'event', 'events', 'mainEntity']) {
      if (node[key]) yield* walk(node[key], depth + 1);
    }
  }
}

const asArray = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const text = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const nameOf = (v) => asArray(v).map((x) => (typeof x === 'string' ? x : x?.name)).filter(Boolean).map(text)[0] ?? '';

const isEventNode = (n) => asArray(n['@type']).some((t) => typeof t === 'string' && /Event$/.test(t));

function parseLocation(loc) {
  const first = asArray(loc)[0];
  if (!first) return {};
  if (typeof first === 'string') return { venue: first.trim() };

  const types = asArray(first['@type']).join(' ');
  if (/VirtualLocation/i.test(types)) return { online: true };

  const addr = first.address;
  const parts = typeof addr === 'string'
    ? { address: addr }
    : addr && typeof addr === 'object'
      ? {
          address: [addr.streetAddress, addr.addressLocality, addr.addressRegion, addr.postalCode, nameOf(addr.addressCountry)]
            .map(text).filter(Boolean).join(', '),
          city: text(addr.addressLocality),
        }
      : {};

  const lat = Number(first.geo?.latitude);
  const lng = Number(first.geo?.longitude);
  return {
    venue: text(first.name),
    ...parts,
    ...(Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0) ? { lat, lng } : {}),
  };
}

function fromJsonLd(node) {
  const status = text(node.eventStatus);
  if (/Cancel+ed|Postponed/i.test(status)) return null;

  const startsAt = new Date(text(node.startDate));
  if (!text(node.name) || Number.isNaN(startsAt.getTime())) return null;

  const loc = parseLocation(node.location);
  const keywords = typeof node.keywords === 'string'
    ? node.keywords.split(',')
    : asArray(node.keywords).map(text);

  return {
    id: text(node['@id']) || text(node.identifier) || '',
    title: text(node.name),
    description: text(node.description),
    startsAt,
    url: text(node.url),
    venue: loc.venue ?? '',
    address: loc.address ?? '',
    city: loc.city ?? '',
    lat: loc.lat ?? null,
    lng: loc.lng ?? null,
    keywords: keywords.map((k) => k.trim()).filter(Boolean),
    organiser: nameOf(node.organizer),
    online: Boolean(loc.online) || /OnlineEventAttendanceMode/i.test(text(node.eventAttendanceMode)),
  };
}

export function extractJsonLdEvents(html) {
  const found = [];
  for (const match of html.matchAll(LD_SCRIPT)) {
    let data;
    try {
      data = JSON.parse(match[1].trim().replace(/^<!--|-->$/g, ''));
    } catch {
      continue; // malformed block: skip it, keep the rest of the page
    }
    for (const node of walk(data)) {
      if (isEventNode(node)) {
        const ev = fromJsonLd(node);
        if (ev) found.push(ev);
      }
    }
  }
  return found;
}

/* ------------------------------ iCalendar (.ics) ------------------------------ */

const unescapeIcs = (s) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1').trim();

/** Wall-clock time in an IANA zone -> the matching UTC instant (DST edge cases ignored). */
function zonedToUtc(y, mo, d, h, mi, s, timeZone) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      }).formatToParts(new Date(guess)).map((p) => [p.type, p.value]),
    );
    const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    return new Date(guess - (asUtc - guess));
  } catch {
    return new Date(guess); // unknown zone name: fall back to treating it as UTC
  }
}

function parseIcsDate(value, params, calendarTz) {
  const m = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  if (m[4] === undefined) return new Date(Date.UTC(y, mo - 1, d, 6, 0, 0)); // all-day: mid-morning
  const [h, mi, s] = [+m[4], +m[5], +m[6]];
  if (m[7]) return new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  const tz = /TZID=([^;:]+)/i.exec(params)?.[1]?.replace(/"/g, '') ?? calendarTz;
  return tz ? zonedToUtc(y, mo, d, h, mi, s, tz) : new Date(Date.UTC(y, mo - 1, d, h, mi, s));
}

export function parseIcs(source) {
  const lines = source.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const calendarTz = lines.find((l) => /^X-WR-TIMEZONE:/i.test(l))?.split(':')[1]?.trim();
  const events = [];
  let cur = null;

  for (const line of lines) {
    if (/^BEGIN:VEVENT/i.test(line)) { cur = {}; continue; }
    if (/^END:VEVENT/i.test(line)) {
      if (cur) events.push(cur);
      cur = null;
      continue;
    }
    if (!cur) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const [name, ...paramParts] = line.slice(0, idx).split(';');
    cur[name.toUpperCase()] = { value: line.slice(idx + 1), params: paramParts.join(';') };
  }

  const out = [];
  for (const e of events) {
    if (/CANCELLED/i.test(e.STATUS?.value ?? '')) continue;
    const startsAt = e.DTSTART ? parseIcsDate(e.DTSTART.value.trim(), e.DTSTART.params, calendarTz) : null;
    const title = unescapeIcs(e.SUMMARY?.value ?? '');
    if (!title || !startsAt) continue;

    let lat = null;
    let lng = null;
    const geo = e.GEO?.value.split(';').map(Number);
    if (geo && geo.length === 2 && geo.every(Number.isFinite)) [lat, lng] = geo;

    const location = unescapeIcs(e.LOCATION?.value ?? '');
    out.push({
      id: unescapeIcs(e.UID?.value ?? ''),
      title,
      description: unescapeIcs(e.DESCRIPTION?.value ?? ''),
      startsAt,
      url: unescapeIcs(e.URL?.value ?? ''),
      venue: '',
      address: location,
      city: '',
      lat,
      lng,
      keywords: unescapeIcs(e.CATEGORIES?.value ?? '').split(',').map((k) => k.trim()).filter(Boolean),
      organiser: '',
      online: /^(online|virtual|zoom|https?:)/i.test(location),
    });
  }
  return out;
}

export const looksLikeIcs = (body, contentType = '', url = '') =>
  /text\/calendar/i.test(contentType) || /\.ics(\?|$)/i.test(url) || /^\s*BEGIN:VCALENDAR/i.test(body);

/* ------------------------------- link discovery ------------------------------- */

const attr = (tag, name) => new RegExp(`${name}\\s*=\\s*["']([^"']+)["']`, 'i').exec(tag)?.[1];
const decode = (s) => s.replace(/&amp;/g, '&');

/** Calendar feeds a page advertises: <link rel=alternate type=text/calendar> and *.ics / ?ical=1 anchors. */
export function discoverIcsLinks(html, baseUrl) {
  const urls = new Set();
  for (const tag of html.match(/<(?:link|a)\b[^>]*>/gi) ?? []) {
    const href = attr(tag, 'href');
    if (!href) continue;
    const isFeed = /type\s*=\s*["']text\/calendar/i.test(tag) || /\.ics(\?|#|$)/i.test(href) || /[?&](?:outlook-)?ical=1/i.test(href);
    if (isFeed) {
      try { urls.add(new URL(decode(href), baseUrl).href); } catch { /* ignore bad href */ }
    }
  }
  return [...urls];
}

/** Same-site links that look like individual event pages (for listing pages with no structured data). */
export function discoverEventLinks(html, baseUrl, limit = 12) {
  const base = new URL(baseUrl);
  const urls = new Set();
  for (const tag of html.match(/<a\b[^>]*>/gi) ?? []) {
    const href = attr(tag, 'href');
    if (!href || href.startsWith('#') || /^(mailto|tel|javascript):/i.test(href)) continue;
    let url;
    try { url = new URL(decode(href), baseUrl); } catch { continue; }
    if (url.host !== base.host || url.href.split('#')[0] === base.href.split('#')[0]) continue;
    if (!/\/events?\/[^/?#]+/i.test(url.pathname) || /\.(jpg|jpeg|png|gif|pdf|zip)$/i.test(url.pathname)) continue;
    if (/\/(category|tag|page|feed|list|month|week|day)\//i.test(url.pathname)) continue;
    url.hash = '';
    urls.add(url.href);
    if (urls.size >= limit) break;
  }
  return [...urls];
}
