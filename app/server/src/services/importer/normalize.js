import { createHash } from 'node:crypto';

const CATEGORY_KEYWORDS = {
  environment: ['environment', 'tree', 'plant', 'clean', 'climate', 'waste', 'recycl', 'river', 'wildlife', 'conservation', 'sustainab', 'green', 'nature', 'biodiversity'],
  education: ['educat', 'teach', 'tutor', 'school', 'student', 'literacy', 'learn', 'book', 'scholar', 'child', 'youth', 'workshop', 'training'],
  health: ['health', 'medical', 'blood', 'hospital', 'clinic', 'doctor', 'nutrition', 'vaccin', 'wellness', 'cancer', 'mental', 'yoga', 'sanitation'],
  community: ['communit', 'food', 'meal', 'shelter', 'donat', 'relief', 'elderly', 'women', 'fundrais', 'volunteer', 'hunger', 'charity', 'awareness'],
};

/** Keyword-count classifier; ties and no-match fall back to 'community'. Deterministic and explainable. */
export function classify(text) {
  const haystack = text.toLowerCase();
  let best = 'community';
  let bestScore = 0;
  for (const [category, words] of Object.entries(CATEGORY_KEYWORDS)) {
    const score = words.reduce((n, w) => n + (haystack.includes(w) ? 1 : 0), 0);
    if (score > bestScore) { best = category; bestScore = score; }
  }
  return best;
}

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ' };

export function cleanText(html, max = 600) {
  const plain = String(html ?? '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    // block-level tags separate words; inline tags (<b>, <a>, <i>…) must not, or "<b>beach</b>." becomes "beach ."
    .replace(/<\/?(?:p|br|div|li|ul|ol|h[1-6]|tr|td|th|table|section|article|header|footer|blockquote)\b[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/g, (e) => ENTITIES[e])
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain;
}

/** Only http(s) links may be stored: anything else (javascript:, data:) would be an XSS vector in an <a href>. */
export function safeHttpUrl(value, base) {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

const unique = (arr) => [...new Set(arr)];

/**
 * Turns a raw parsed event into a row for the `events` table (or null if it should be skipped).
 * Only light metadata is kept (title, short summary, date, place, link back): the organiser's
 * own page remains the source of truth.
 */
export function normalizeEvent(raw, source, { now = new Date() } = {}) {
  const title = cleanText(raw.title, 200);
  if (!title || !(raw.startsAt instanceof Date) || Number.isNaN(raw.startsAt.getTime())) return null;
  if (raw.startsAt.getTime() < now.getTime() - 60 * 60 * 1000) return null; // already over

  const pageUrl = raw._base ?? source.url;
  const externalUrl = safeHttpUrl(raw.url, pageUrl) ?? safeHttpUrl(pageUrl) ?? source.url;

  const stableId = raw.id || externalUrl || title;
  const externalId = `${stableId}#${raw.startsAt.toISOString()}`;

  const description = cleanText(raw.description) || title;
  const category = classify(`${title} ${description} ${raw.keywords.join(' ')}`);
  const tags = unique(
    raw.keywords.map((k) => k.toLowerCase().replace(/\s+/g, '-')).filter((k) => k && k.length <= 30),
  ).slice(0, 8);

  const hasLocationInfo = Boolean(raw.venue || raw.address || raw.city);
  let city = raw.city || '';
  if (raw.online) city = 'Online';
  else if (!city) city = (raw.venue || raw.address || source.default_city || 'Location on organiser site').slice(0, 80);

  const geocodeQuery = raw.online
    ? ''
    : unique([raw.venue, raw.address, raw.city].filter(Boolean)).join(', ').slice(0, 250);

  return {
    externalId: externalId.length > 300 ? createHash('sha1').update(externalId).digest('hex') : externalId,
    externalUrl,
    organiser: (raw.organiser || source.name).slice(0, 120),
    title,
    description: description.length >= 10 ? description : `${description} (see organiser website for details)`,
    category,
    tags: tags.length ? tags : [category],
    city,
    lat: raw.online ? null : raw.lat,
    lng: raw.online ? null : raw.lng,
    startsAt: raw.startsAt,
    online: Boolean(raw.online),
    hasLocationInfo,
    geocodeQuery,
  };
}
