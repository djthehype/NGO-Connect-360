/**
 * Content-based event recommender.
 *
 * score = 3 * (matching interest tags) + 2 * proximity(0..1) + 0.5 * seat-availability(0..1)
 *
 * Pure functions, so it is trivially unit-testable and explainable in an interview:
 * no black box, every recommendation carries human-readable reasons.
 */

const EARTH_RADIUS_KM = 6371;
const NEARBY_KM = 50;

export function haversineKm(lat1, lng1, lat2, lng2) {
  const rad = (d) => (d * Math.PI) / 180;
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

const norm = (s) => String(s).trim().toLowerCase();

export function scoreEvent(user, event) {
  const reasons = [];
  let score = 0;

  const interests = new Set((user.interests ?? []).map(norm));
  const eventTerms = new Set([...(event.tags ?? []), event.category].map(norm));
  const matches = [...eventTerms].filter((t) => interests.has(t));
  if (matches.length) {
    score += 3 * matches.length;
    reasons.push(`Matches your interests: ${matches.join(', ')}`);
  }

  if (user.lat != null && user.lng != null && event.lat != null && event.lng != null) {
    const km = haversineKm(user.lat, user.lng, event.lat, event.lng);
    if (km <= NEARBY_KM) {
      score += 2 * (1 - km / NEARBY_KM);
      reasons.push(`${km.toFixed(1)} km from you`);
    }
  }

  const seatsLeft = Math.max(0, event.capacity - (event.registered_count ?? 0));
  score += 0.5 * (event.capacity > 0 ? seatsLeft / event.capacity : 0);

  return { score: Math.round(score * 100) / 100, reasons, interestMatches: matches.length };
}

/**
 * Returns events ranked by score.
 * - Users with interests only see events matching at least one of them (proximity just ranks).
 * - Cold start: users with no interests yet fall back to nearby events.
 */
export function recommend(user, events, limit = 6) {
  const hasInterests = (user.interests ?? []).length > 0;
  return events
    .map((event) => ({ event, ...scoreEvent(user, event) }))
    .filter((r) => (hasInterests ? r.interestMatches > 0 : r.reasons.length > 0))
    .sort((a, b) => b.score - a.score || new Date(a.event.starts_at) - new Date(b.event.starts_at))
    .slice(0, limit)
    .map(({ event, score, reasons }) => ({ ...event, score, reasons }));
}
