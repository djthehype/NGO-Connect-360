import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db.js';
import { badRequest, notFound } from '../errors.js';
import { validate } from '../middleware/validate.js';

const router = Router();

const listSchema = z.object({
  q: z.string().trim().max(100).optional(),
  city: z.string().trim().max(80).optional(),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  radiusKm: z.coerce.number().positive().max(20_000).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(12),
});

const toApi = (r) => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  organiser: r.organiser,
  city: r.city,
  address: r.address,
  landmark: r.landmark,
  hours: r.hours,
  lat: r.lat,
  lng: r.lng,
  // true when we only know the city, not the exact spot
  approximate: r.geo_precision === 'city',
  sourceUrl: r.source_url,
  mapUrl: r.map_url,
  ...(r.distance_km != null && { distanceKm: Math.round(r.distance_km * 10) / 10 }),
});

const escapeLike = (s) => s.replace(/[\\%_]/g, '\\$&');

router.get('/', validate(listSchema, 'query'), async (req, res) => {
  const f = req.valid.query;
  const params = [];
  const bind = (v) => { params.push(v); return `$${params.length}`; };

  const hasGeo = f.lat != null && f.lng != null;
  let dist = 'NULL';
  if (hasGeo) {
    const lat = `${bind(f.lat)}::float8`;
    const lng = `${bind(f.lng)}::float8`;
    dist = `CASE WHEN p.lat IS NULL OR p.lng IS NULL THEN NULL ELSE
      6371 * acos(LEAST(1, GREATEST(-1,
        cos(radians(${lat})) * cos(radians(p.lat)) * cos(radians(p.lng) - radians(${lng}))
        + sin(radians(${lat})) * sin(radians(p.lat)))))
    END`;
  }

  const where = [];
  if (f.q) {
    const like = bind(`%${escapeLike(f.q)}%`);
    where.push(`(p.name ILIKE ${like} OR p.address ILIKE ${like} OR p.city ILIKE ${like} OR p.organiser ILIKE ${like})`);
  }
  if (f.city) where.push(`p.city ILIKE ${bind(escapeLike(f.city))}`);

  const outer = hasGeo && f.radiusKm ? `WHERE distance_km <= ${bind(f.radiusKm)}` : '';
  const order = hasGeo ? 'distance_km ASC NULLS LAST, name ASC' : 'city ASC, name ASC';
  const limit = bind(f.pageSize);
  const offset = bind((f.page - 1) * f.pageSize);

  const { rows } = await query(
    `SELECT *, COUNT(*) OVER() AS total FROM (
       SELECT p.*, ${dist} AS distance_km FROM places p
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ) t ${outer}
     ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`,
    params,
  );

  res.json({
    places: rows.map(toApi),
    page: f.page,
    pageSize: f.pageSize,
    total: rows.length ? Number(rows[0].total) : 0,
  });
});

router.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw badRequest('Invalid id');
  const { rows } = await query('SELECT * FROM places WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Place not found');
  res.json({ place: toApi(rows[0]) });
});

export default router;
