import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { query, withTransaction } from '../db.js';
import { config } from '../config.js';
import { conflict, unauthorized } from '../errors.js';
import { COOKIE_NAME, requireAuth, setAuthCookie } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';

const router = Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: config.isTest ? 10_000 : 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts, please try again later' },
});

const interestList = z.array(z.string().trim().toLowerCase().min(1).max(30)).max(10);

const registerSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    email: z.email().max(254).transform((e) => e.toLowerCase()),
    password: z.string().min(8, 'Password must be at least 8 characters').max(72),
    role: z.enum(['volunteer', 'ngo']),
    orgName: z.string().trim().min(2).max(120).optional(),
    city: z.string().trim().max(80).optional(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    interests: interestList.default([]),
  })
  .refine((v) => v.role !== 'ngo' || v.orgName, {
    path: ['orgName'],
    message: 'Organisation name is required for NGO accounts',
  });

const loginSchema = z.object({
  email: z.email().transform((e) => e.toLowerCase()),
  password: z.string().min(1),
});

const profileSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  city: z.string().trim().max(80).nullable().optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  interests: interestList.optional(),
});

const publicUser = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  role: u.role,
  city: u.city,
  lat: u.lat,
  lng: u.lng,
  interests: u.interests,
  orgName: u.org_name ?? undefined,
});

const SELECT_USER = `
  SELECT u.*, n.org_name
  FROM users u LEFT JOIN ngos n ON n.user_id = u.id`;

router.post('/register', authLimiter, validate(registerSchema), async (req, res) => {
  const v = req.valid.body;
  const hash = await bcrypt.hash(v.password, 12);

  const user = await withTransaction(async (c) => {
    const exists = await c.query('SELECT 1 FROM users WHERE email = $1', [v.email]);
    if (exists.rowCount) throw conflict('An account with this email already exists');

    const { rows } = await c.query(
      `INSERT INTO users (email, password_hash, name, role, city, lat, lng, interests)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [v.email, hash, v.name, v.role, v.city ?? null, v.lat ?? null, v.lng ?? null, v.interests],
    );
    const created = rows[0];
    if (v.role === 'ngo') {
      await c.query('INSERT INTO ngos (user_id, org_name) VALUES ($1,$2)', [created.id, v.orgName]);
      created.org_name = v.orgName;
    }
    return created;
  });

  setAuthCookie(res, user);
  res.status(201).json({ user: publicUser(user) });
});

router.post('/login', authLimiter, validate(loginSchema), async (req, res) => {
  const { email, password } = req.valid.body;
  const { rows } = await query(`${SELECT_USER} WHERE u.email = $1`, [email]);
  const user = rows[0];

  // Always run a bcrypt comparison so response time doesn't reveal whether the email exists.
  const hash = user?.password_hash ?? '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidinv';
  const ok = await bcrypt.compare(password, hash);
  if (!user || !ok) throw unauthorized('Invalid email or password');

  setAuthCookie(res, user);
  res.json({ user: publicUser(user) });
});

router.post('/logout', (_req, res) => {
  res.clearCookie(COOKIE_NAME);
  res.status(204).end();
});

router.get('/me', requireAuth(), async (req, res) => {
  const { rows } = await query(`${SELECT_USER} WHERE u.id = $1`, [req.auth.id]);
  if (!rows[0]) throw unauthorized('Account no longer exists');
  res.json({ user: publicUser(rows[0]) });
});

router.patch('/me', requireAuth(), validate(profileSchema), async (req, res) => {
  const v = req.valid.body;
  const { rows } = await query(
    `UPDATE users SET
       name      = COALESCE($2, name),
       city      = CASE WHEN $3::boolean THEN $4 ELSE city END,
       lat       = CASE WHEN $5::boolean THEN $6::float8 ELSE lat END,
       lng       = CASE WHEN $7::boolean THEN $8::float8 ELSE lng END,
       interests = COALESCE($9, interests)
     WHERE id = $1 RETURNING id`,
    [
      req.auth.id,
      v.name ?? null,
      'city' in v, v.city ?? null,
      'lat' in v, v.lat ?? null,
      'lng' in v, v.lng ?? null,
      v.interests ?? null,
    ],
  );
  const full = await query(`${SELECT_USER} WHERE u.id = $1`, [rows[0].id]);
  res.json({ user: publicUser(full.rows[0]) });
});

export default router;
