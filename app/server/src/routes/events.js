import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../db.js';
import { conflict, badRequest, forbidden, notFound } from '../errors.js';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';

const router = Router();

const tagList = z.array(z.string().trim().toLowerCase().min(1).max(30)).max(10);

const eventShape = {
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().min(10).max(5000),
  category: z.string().trim().toLowerCase().min(2).max(40),
  tags: tagList,
  city: z.string().trim().min(2).max(80),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  startsAt: z.coerce.date(),
  capacity: z.number().int().min(1).max(100_000),
};

const eventSchema = z.object({ ...eventShape, tags: tagList.default([]) });
// No defaults here: in Zod 4 a default inside .partial() would overwrite stored values on PATCH.
const eventUpdateSchema = z.object(eventShape).partial();

const listSchema = z.object({
  q: z.string().trim().max(100).optional(),
  category: z.string().trim().toLowerCase().max(40).optional(),
  city: z.string().trim().max(80).optional(),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  radiusKm: z.coerce.number().positive().max(20_000).optional(),
  includePast: z.enum(['true', 'false']).default('false'),
  sort: z.enum(['date', 'distance']).default('date'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(12),
});

const toApi = (r) => ({
  external: r.source_id != null,
  id: r.id,
  title: r.title,
  description: r.description,
  category: r.category,
  tags: r.tags,
  city: r.city,
  lat: r.lat,
  lng: r.lng,
  startsAt: r.starts_at,
  capacity: r.capacity,
  registeredCount: r.registered_count,
  // Imported events have no seat limit here: sign-up happens on the organiser's own website.
  seatsLeft: r.capacity == null ? null : Math.max(0, r.capacity - r.registered_count),
  ngo: { id: r.ngo_id, name: r.org_name },
  ...(r.source_id != null && { source: { name: r.source_name, url: r.external_url } }),
  ...(r.distance_km != null && { distanceKm: Math.round(r.distance_km * 10) / 10 }),
  ...(r.is_registered != null && { isRegistered: r.is_registered }),
});

const escapeLike = (s) => s.replace(/[\\%_]/g, '\\$&');

/** Haversine great-circle distance in km, entirely in SQL; $lat/$lng are bind parameters. */
const distanceSql = (lat, lng) => `
  CASE WHEN e.lat IS NULL OR e.lng IS NULL THEN NULL ELSE
    6371 * acos(LEAST(1, GREATEST(-1,
      cos(radians(${lat})) * cos(radians(e.lat)) * cos(radians(e.lng) - radians(${lng}))
      + sin(radians(${lat})) * sin(radians(e.lat))
    )))
  END`;

async function ownedEvent(req, id) {
  const { rows } = await query(
    `SELECT e.*, n.user_id AS owner_user_id FROM events e JOIN ngos n ON n.id = e.ngo_id WHERE e.id = $1`,
    [id],
  );
  if (!rows[0]) throw notFound('Event not found');
  if (rows[0].owner_user_id !== req.auth.id) throw forbidden('You can only manage your own events');
  return rows[0];
}

const idParam = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw badRequest('Invalid id');
  return id;
};

/* ---------- public ---------- */

router.get('/', validate(listSchema, 'query'), async (req, res) => {
  const f = req.valid.query;
  const params = [];
  const bind = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  const hasGeo = f.lat != null && f.lng != null;
  const dist = hasGeo ? distanceSql(`${bind(f.lat)}::float8`, `${bind(f.lng)}::float8`) : 'NULL';
  const userId = bind(req.auth?.id ?? null);

  const where = [];
  if (f.includePast === 'false') where.push('e.starts_at >= now()');
  if (f.q) {
    const like = bind(`%${escapeLike(f.q)}%`);
    where.push(`(e.title ILIKE ${like} OR e.description ILIKE ${like} OR COALESCE(n.org_name, e.organiser) ILIKE ${like})`);
  }
  if (f.category) where.push(`e.category = ${bind(f.category)}`);
  if (f.city) where.push(`e.city ILIKE ${bind(escapeLike(f.city))}`);

  let outer = '';
  if (hasGeo && f.radiusKm) outer = `WHERE distance_km <= ${bind(f.radiusKm)}`;

  const order =
    f.sort === 'distance' && hasGeo ? 'distance_km ASC NULLS LAST, starts_at ASC' : 'starts_at ASC';

  const limit = bind(f.pageSize);
  const offset = bind((f.page - 1) * f.pageSize);

  const { rows } = await query(
    `SELECT * , COUNT(*) OVER() AS total FROM (
       SELECT e.*, COALESCE(n.org_name, e.organiser) AS org_name, s.name AS source_name,
         (SELECT COUNT(*)::int FROM registrations r WHERE r.event_id = e.id) AS registered_count,
         EXISTS (SELECT 1 FROM registrations r WHERE r.event_id = e.id AND r.user_id = ${userId}::int) AS is_registered,
         ${dist} AS distance_km
       FROM events e
         LEFT JOIN ngos n ON n.id = e.ngo_id
         LEFT JOIN event_sources s ON s.id = e.source_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ) t ${outer}
     ORDER BY ${order}
     LIMIT ${limit} OFFSET ${offset}`,
    params,
  );

  res.json({
    events: rows.map(toApi),
    page: f.page,
    pageSize: f.pageSize,
    total: rows.length ? Number(rows[0].total) : 0,
  });
});

router.get('/categories', async (_req, res) => {
  const { rows } = await query(
    `SELECT category, COUNT(*)::int AS count FROM events WHERE starts_at >= now()
     GROUP BY category ORDER BY count DESC, category`,
  );
  res.json({ categories: rows });
});

router.get('/:id', async (req, res) => {
  const id = idParam(req);
  const { rows } = await query(
    `SELECT e.*, COALESCE(n.org_name, e.organiser) AS org_name, s.name AS source_name,
       (SELECT COUNT(*)::int FROM registrations r WHERE r.event_id = e.id) AS registered_count,
       EXISTS (SELECT 1 FROM registrations r WHERE r.event_id = e.id AND r.user_id = $2::int) AS is_registered
     FROM events e
       LEFT JOIN ngos n ON n.id = e.ngo_id
       LEFT JOIN event_sources s ON s.id = e.source_id
     WHERE e.id = $1`,
    [id, req.auth?.id ?? null],
  );
  if (!rows[0]) throw notFound('Event not found');
  res.json({ event: toApi(rows[0]) });
});

/* ---------- NGO: manage own events ---------- */

router.post('/', requireAuth('ngo'), validate(eventSchema), async (req, res) => {
  const v = req.valid.body;
  const ngo = await query('SELECT id FROM ngos WHERE user_id = $1', [req.auth.id]);
  if (!ngo.rows[0]) throw forbidden('NGO profile missing');

  const { rows } = await query(
    `INSERT INTO events (ngo_id, title, description, category, tags, city, lat, lng, starts_at, capacity)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [ngo.rows[0].id, v.title, v.description, v.category, v.tags, v.city, v.lat ?? null, v.lng ?? null, v.startsAt, v.capacity],
  );
  res.status(201).json({ id: rows[0].id });
});

router.patch('/:id', requireAuth('ngo'), validate(eventUpdateSchema), async (req, res) => {
  const id = idParam(req);
  const current = await ownedEvent(req, id);
  const v = req.valid.body;

  if (v.capacity != null) {
    const { rows } = await query('SELECT COUNT(*)::int AS n FROM registrations WHERE event_id = $1', [id]);
    if (v.capacity < rows[0].n) {
      throw conflict(`Capacity cannot be lower than current registrations (${rows[0].n})`);
    }
  }

  const merged = { ...current, ...Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) };
  await query(
    `UPDATE events SET title=$2, description=$3, category=$4, tags=$5, city=$6, lat=$7, lng=$8, starts_at=$9, capacity=$10
     WHERE id=$1`,
    [id, merged.title, merged.description, merged.category, merged.tags, merged.city,
     merged.lat ?? null, merged.lng ?? null, v.startsAt ?? current.starts_at, merged.capacity],
  );
  res.status(204).end();
});

router.delete('/:id', requireAuth('ngo'), async (req, res) => {
  const id = idParam(req);
  await ownedEvent(req, id);
  await query('DELETE FROM events WHERE id = $1', [id]);
  res.status(204).end();
});

router.get('/:id/attendees', requireAuth('ngo'), async (req, res) => {
  const id = idParam(req);
  await ownedEvent(req, id);
  const { rows } = await query(
    `SELECT u.id, u.name, u.email, r.created_at AS registered_at
     FROM registrations r JOIN users u ON u.id = r.user_id
     WHERE r.event_id = $1 ORDER BY r.created_at`,
    [id],
  );
  res.json({ attendees: rows });
});

/* ---------- volunteers: register / cancel ---------- */

router.post('/:id/register', requireAuth('volunteer'), async (req, res) => {
  const id = idParam(req);
  await withTransaction(async (c) => {
    // Row lock serialises concurrent sign-ups so capacity can never be oversold.
    const ev = await c.query('SELECT capacity, starts_at, source_id FROM events WHERE id = $1 FOR UPDATE', [id]);
    if (!ev.rows[0]) throw notFound('Event not found');
    if (ev.rows[0].source_id != null) {
      throw badRequest("This event is run by another organisation. Use the 'Register on their website' link on the event page.");
    }
    if (new Date(ev.rows[0].starts_at) < new Date()) throw badRequest('This event has already started');

    const count = await c.query('SELECT COUNT(*)::int AS n FROM registrations WHERE event_id = $1', [id]);
    if (count.rows[0].n >= ev.rows[0].capacity) throw conflict('This event is full');

    const ins = await c.query(
      'INSERT INTO registrations (event_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
      [id, req.auth.id],
    );
    if (!ins.rowCount) throw conflict('You are already registered for this event');
  });
  res.status(201).json({ registered: true });
});

router.delete('/:id/register', requireAuth('volunteer'), async (req, res) => {
  const id = idParam(req);
  const { rowCount } = await query('DELETE FROM registrations WHERE event_id = $1 AND user_id = $2', [id, req.auth.id]);
  if (!rowCount) throw notFound('You are not registered for this event');
  res.status(204).end();
});

export default router;
