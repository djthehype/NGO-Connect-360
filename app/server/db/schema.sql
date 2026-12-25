-- NGO Connect 360 schema (idempotent; applied automatically on API start)

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('volunteer', 'ngo')),
  city          TEXT,
  lat           DOUBLE PRECISION CHECK (lat BETWEEN -90 AND 90),
  lng           DOUBLE PRECISION CHECK (lng BETWEEN -180 AND 180),
  interests     TEXT[] NOT NULL DEFAULT '{}',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ngos (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  org_name    TEXT NOT NULL,
  description TEXT,
  website     TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id          SERIAL PRIMARY KEY,
  ngo_id      INTEGER NOT NULL REFERENCES ngos(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  description TEXT NOT NULL,
  category    TEXT NOT NULL,
  tags        TEXT[] NOT NULL DEFAULT '{}',
  city        TEXT NOT NULL,
  lat         DOUBLE PRECISION CHECK (lat BETWEEN -90 AND 90),
  lng         DOUBLE PRECISION CHECK (lng BETWEEN -180 AND 180),
  starts_at   TIMESTAMPTZ NOT NULL,
  capacity    INTEGER NOT NULL CHECK (capacity > 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS registrations (
  id         SERIAL PRIMARY KEY,
  event_id   INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (event_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_events_starts_at ON events (starts_at);
CREATE INDEX IF NOT EXISTS idx_events_ngo       ON events (ngo_id);
CREATE INDEX IF NOT EXISTS idx_events_category  ON events (category);
CREATE INDEX IF NOT EXISTS idx_events_tags      ON events USING GIN (tags);
CREATE INDEX IF NOT EXISTS idx_reg_user         ON registrations (user_id);

-- ---------------------------------------------------------------------------
-- Imported events (real events pulled from NGO websites by the importer)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS event_sources (
  id             SERIAL PRIMARY KEY,
  name           TEXT NOT NULL,
  url            TEXT NOT NULL UNIQUE,
  default_city   TEXT,
  default_lat    DOUBLE PRECISION,
  default_lng    DOUBLE PRECISION,
  active         BOOLEAN NOT NULL DEFAULT true,
  last_synced_at TIMESTAMPTZ,
  last_status    TEXT,
  last_error     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Cached OpenStreetMap lookups (also caches "not found" as NULL coordinates)
CREATE TABLE IF NOT EXISTS geocode_cache (
  query      TEXT PRIMARY KEY,
  lat        DOUBLE PRECISION,
  lng        DOUBLE PRECISION,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- An event is either hosted here (ngo_id) or imported (source_id), never both.
-- Imported events have no seat limit: sign-up happens on the organiser's own website.
ALTER TABLE events ALTER COLUMN ngo_id   DROP NOT NULL;
ALTER TABLE events ALTER COLUMN capacity DROP NOT NULL;
ALTER TABLE events ADD COLUMN IF NOT EXISTS source_id    INTEGER REFERENCES event_sources(id) ON DELETE CASCADE;
ALTER TABLE events ADD COLUMN IF NOT EXISTS external_id  TEXT;
ALTER TABLE events ADD COLUMN IF NOT EXISTS external_url TEXT;
ALTER TABLE events ADD COLUMN IF NOT EXISTS organiser    TEXT;

ALTER TABLE events DROP CONSTRAINT IF EXISTS events_capacity_check;
ALTER TABLE events ADD  CONSTRAINT events_capacity_check CHECK (capacity IS NULL OR capacity > 0);
ALTER TABLE events DROP CONSTRAINT IF EXISTS events_origin_check;
ALTER TABLE events ADD  CONSTRAINT events_origin_check   CHECK ((ngo_id IS NOT NULL) <> (source_id IS NOT NULL));

CREATE UNIQUE INDEX IF NOT EXISTS uq_events_source_external ON events (source_id, external_id) WHERE source_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_events_source ON events (source_id);

-- ---------------------------------------------------------------------------
-- Places: permanent locations (e.g. an NGO's donation / dropping centres), as opposed to dated events
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS places (
  id            SERIAL PRIMARY KEY,
  provider      TEXT NOT NULL,                 -- who we read it from, e.g. 'goonj'
  external_id   TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'dropping-centre',
  organiser     TEXT NOT NULL,
  name          TEXT NOT NULL,
  city          TEXT NOT NULL,
  address       TEXT,
  landmark      TEXT,
  hours         TEXT,
  lat           DOUBLE PRECISION CHECK (lat BETWEEN -90 AND 90),
  lng           DOUBLE PRECISION CHECK (lng BETWEEN -180 AND 180),
  geo_precision TEXT NOT NULL DEFAULT 'address' CHECK (geo_precision IN ('address', 'city')),
  source_url    TEXT NOT NULL,                 -- the public page this was read from (credited in the UI)
  map_url       TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, external_id)
);
CREATE INDEX IF NOT EXISTS idx_places_city ON places (lower(city));
