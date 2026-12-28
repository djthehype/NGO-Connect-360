# NGO Connect 360

A full-stack platform that connects volunteers with NGOs. NGOs publish volunteering events and track sign-ups. Volunteers search events (including "near me"), register in one click, and get explainable recommendations based on their interests and location.

![Home page](app/docs/home.png)

## Features

**Volunteers**
- Browse and search events by keyword and category, with pagination.
- **Near me**: browser geolocation plus a Haversine distance query in SQL, with radius filter and sort-by-distance.
- One-click register / cancel. Capacity is enforced transactionally, so the last seat can never be oversold.
- **Recommended for you**: events ranked by interest overlap, distance and seat availability. Every suggestion shows *why* it was recommended.

**NGOs**
- Create, edit and delete their own events (ownership enforced server-side).
- Dashboard with total events, registrations and seat fill rate.
- View the attendee list for each event.

**Security**
- Passwords hashed with bcrypt (cost 12); login responses are identical for unknown email vs. wrong password.
- JWT in an `httpOnly`, `SameSite=Lax` cookie (not reachable from JavaScript).
- All SQL is parameterised. There are tests that attempt SQL injection against login and search.
- Input validated with Zod on every endpoint, role-based access control, rate-limited auth routes, `helmet` security headers.

## Donation centres (places)

Not everything useful is a dated event. The **Donation centres** tab (and a "near you" section on the volunteer dashboard) lists permanent places where people can drop off donations or get involved, with address, opening hours, directions and a link back to the organiser's own page.

The first dataset is [Goonj's public dropping-centres page](https://goonj.org/dropping-centres/) (about 58 centres in 24 cities), loaded with:

```bash
cd app/server && npm run import -- centres
```

- Reads only the public page (`robots.txt` is checked), identifies itself, and credits Goonj on every card.
- **Contact details of named individuals (phone numbers, emails) that appear on the page are deliberately not stored.** The link back is how people reach the organiser.
- Positions come from the page's own Google Maps link when it has coordinates, otherwise from OpenStreetMap geocoding (cached). Centres we could only place at city level are flagged "approximate".
- Safe to re-run: upserts, removes centres that disappeared, and refuses to change anything if the page suddenly parses to almost nothing.
- This is an unofficial read of a public page. For anything beyond a demo, ask the organisation for permission or an official data feed.

## Importing real events from NGO websites

Besides events NGOs create here, the platform can import events published elsewhere. An operator registers a source URL (an events page, a single event page, or an `.ics` calendar feed) and the importer reads it:

```bash
cd app/server
npm run import -- add https://example.org/events --name "Example NGO" --city Delhi
npm run import -- list
npm run import -- sync          # re-sync all active sources (idempotent)
npm run import -- remove 1      # delete a source and its imported events
```

- **Reads standard formats only:** schema.org JSON-LD `Event` data, iCalendar (`.ics`) feeds, and, when a listing page has neither, JSON-LD on the event pages it links to (one level deep, capped).
- **Polite and safe:** honours `robots.txt`, identifies itself, rate-limits requests, caps response size and time, follows redirects manually, and refuses to fetch loopback/private/cloud-metadata addresses (SSRF guard, tested in a subprocess).
- **Idempotent sync:** events are upserted by `(source, external id)`; events an organiser removes disappear; a page that suddenly yields nothing never wipes a source's events.
- **Locations:** uses the event's own coordinates, otherwise geocodes the address with OpenStreetMap Nominatim (1 request/second, results cached in Postgres).
- **Only light metadata is stored** (title, short summary, date, place, link back). Imported events are labelled "Imported", link to the organiser's own page, and sign-up happens there. They take part in search, "near me" and recommendations.

**Limits:** it only works for sites that publish structured data or a calendar feed. In testing, most NGO and volunteering sites I tried publish neither, and some block automated visitors outright (which the importer respects). Recurring events (`RRULE`) are not expanded.

## Tech stack

| Layer | Choice |
|---|---|
| Frontend | React 19, React Router, Vite, hand-written responsive CSS |
| Backend | Node.js, Express 5, Zod, bcryptjs, jsonwebtoken |
| Database | PostgreSQL 16 (`pg`, raw SQL, transactions, GIN index on tags) |
| Testing | Node's built-in test runner + Supertest against a real Postgres (90 tests) |
| DevOps | Docker Compose (db + api + nginx-served SPA), GitHub Actions CI |

## Run it

Needs Docker.

```bash
cd app
docker compose up --build -d
docker compose exec api node scripts/seed.js   # demo NGOs, events and volunteers
```

Open <http://localhost:8080>. Demo logins (password `Password123`): `volunteer@demo.org` and `greenroots@demo.org` (NGO).

### Live demo

**https://client-production-65e5f67d.up.railway.app** (hosted on Railway; log in with `volunteer@demo.org` or `greenroots@demo.org`, password `Password123`)

### Deploying to Railway

Three services in one Railway project: **Postgres** (managed), **api** (`app/server`) and **client** (`app/client`, nginx serving the SPA and proxying `/api`). Each service is deployed from its own folder with its Dockerfile:

```bash
railway up ./app/server --path-as-root --service api
railway up ./app/client --path-as-root --service client
```

| Service | Variable | Value |
|---|---|---|
| api | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` (reference to the Postgres service) |
| api | `JWT_SECRET` | long random string (required in production) |
| api | `NODE_ENV` / `PORT` | `production` / `4000` |
| api | `TRUST_PROXY` | `3`: Railway edge + Railway proxy + nginx. Behind only nginx (docker compose) use `1`. Wrong values make rate limiting key on a proxy IP instead of the visitor. |
| api | `SEED_DEMO_DATA` | optional, `true` loads demo data on boot **only if there are no events**. Remove it after the first deploy. |
| client | `API_UPSTREAM` | `api.railway.internal:4000` (private network) |
| client | `DNS_RESOLVER` | `[fd12::10]` (Railway's internal resolver) |
| client | `PORT` | `8080`; generate the public domain with target port 8080 |

The database is only reachable on Railway's private network, never exposed publicly.

### Local development

```bash
cd app && docker compose up -d db          # Postgres on :5433
cd server && npm install && npm run seed && npm run dev   # API on :4000
cd client && npm install && npm run dev                   # UI on :5173 (proxies /api)
```

### Tests

```bash
cd app/server && npm test
```

Covers auth, access control, validation, SQL-injection attempts, radius search, capacity enforcement (including 10 concurrent sign-ups for 3 seats), the recommender and dashboards.

## Architecture

```
React SPA ──/api──▶ nginx ──▶ Express API ──▶ PostgreSQL
                                 │
                                 ├─ routes/       auth, events, me (dashboards, recommendations)
                                 ├─ middleware/   JWT cookie auth, Zod validation, error handling
                                 └─ services/     recommend.js (pure, unit-tested scoring)
```

### Design decisions worth knowing

- **Overselling prevention**: registration runs in a transaction that locks the event row (`SELECT … FOR UPDATE`) before counting seats. A test fires 10 concurrent requests at an event with 3 seats and asserts exactly 3 succeed.
- **Distance in SQL**: the Haversine formula runs in Postgres so filtering, sorting and pagination all happen in the database rather than in application memory.
- **Explainable recommender**: a transparent weighted score (`3 × interest matches + 2 × proximity + 0.5 × seat availability`), not a black box. Users with interests only see events matching them; new users with none fall back to nearby events. This is content-based filtering, not machine learning.
- **Cookie auth over localStorage tokens**: an `httpOnly` cookie can't be stolen by XSS. The SPA and API share an origin (via the Vite proxy / nginx), so no CORS is needed.

## Limitations / roadmap

- Donations (payments), notifications and event-photo uploads are not implemented yet.
- No email verification or password reset.
- The recommender uses explicit interests only; a next step is learning from registration history.
- No end-to-end browser tests yet (API is covered by integration tests).

## Legacy prototype

The original PHP/MySQL prototype is kept in [`legacy/php-prototype/`](legacy/php-prototype/) for history only. It stored plain-text passwords and built SQL by string concatenation, which is what motivated this rewrite, and it is clearly marked as insecure and not for use. It is superseded by `app/`.
