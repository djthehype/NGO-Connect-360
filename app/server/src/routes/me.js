import { Router } from 'express';
import { query } from '../db.js';
import { forbidden } from '../errors.js';
import { requireAuth } from '../middleware/auth.js';
import { recommend } from '../services/recommend.js';

const router = Router();

const EVENT_COLUMNS = `
  e.*, COALESCE(n.org_name, e.organiser) AS org_name, s.name AS source_name,
  (SELECT COUNT(*)::int FROM registrations r2 WHERE r2.event_id = e.id) AS registered_count`;

const toCard = (r) => ({
  id: r.id,
  external: r.source_id != null,
  ...(r.source_id != null && { source: { name: r.source_name, url: r.external_url } }),
  title: r.title,
  category: r.category,
  tags: r.tags,
  city: r.city,
  startsAt: r.starts_at,
  capacity: r.capacity,
  registeredCount: r.registered_count,
  ngo: { id: r.ngo_id, name: r.org_name },
});

/* Volunteer: events I signed up for */
router.get('/registrations', requireAuth('volunteer'), async (req, res) => {
  const { rows } = await query(
    `SELECT ${EVENT_COLUMNS}, r.created_at AS registered_at
     FROM registrations r JOIN events e ON e.id = r.event_id
       LEFT JOIN ngos n ON n.id = e.ngo_id LEFT JOIN event_sources s ON s.id = e.source_id
     WHERE r.user_id = $1 ORDER BY e.starts_at`,
    [req.auth.id],
  );
  res.json({ registrations: rows.map((r) => ({ ...toCard(r), registeredAt: r.registered_at })) });
});

/* Volunteer: personalised "recommended for you" */
router.get('/recommendations', requireAuth('volunteer'), async (req, res) => {
  const user = (await query('SELECT interests, lat, lng FROM users WHERE id = $1', [req.auth.id])).rows[0];
  const { rows } = await query(
    `SELECT ${EVENT_COLUMNS}
     FROM events e
       LEFT JOIN ngos n ON n.id = e.ngo_id
       LEFT JOIN event_sources s ON s.id = e.source_id
     WHERE e.starts_at >= now()
       AND NOT EXISTS (SELECT 1 FROM registrations r WHERE r.event_id = e.id AND r.user_id = $1)
       AND (e.capacity IS NULL OR (SELECT COUNT(*) FROM registrations r3 WHERE r3.event_id = e.id) < e.capacity)`,
    [req.auth.id],
  );
  const ranked = recommend(user, rows).map((e) => ({
    ...toCard(e),
    score: e.score,
    reasons: e.reasons,
  }));
  res.json({ recommendations: ranked });
});

/* NGO: dashboard stats and per-event fill rate */
router.get('/ngo/dashboard', requireAuth('ngo'), async (req, res) => {
  const ngo = (await query('SELECT id, org_name FROM ngos WHERE user_id = $1', [req.auth.id])).rows[0];
  if (!ngo) throw forbidden('NGO profile missing');

  const { rows } = await query(
    `SELECT ${EVENT_COLUMNS}
     FROM events e
       LEFT JOIN ngos n ON n.id = e.ngo_id
       LEFT JOIN event_sources s ON s.id = e.source_id
     WHERE e.ngo_id = $1 ORDER BY e.starts_at DESC`,
    [ngo.id],
  );
  const events = rows.map(toCard);
  const upcoming = events.filter((e) => new Date(e.startsAt) >= new Date());
  const totalRegistrations = events.reduce((s, e) => s + e.registeredCount, 0);
  const totalCapacity = events.reduce((s, e) => s + e.capacity, 0);

  res.json({
    organisation: ngo.org_name,
    stats: {
      totalEvents: events.length,
      upcomingEvents: upcoming.length,
      totalRegistrations,
      fillRate: totalCapacity ? Math.round((totalRegistrations / totalCapacity) * 100) : 0,
    },
    events,
  });
});

export default router;
