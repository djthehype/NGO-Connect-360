const isProd = process.env.NODE_ENV === 'production';

export const config = {
  isProd,
  isTest: process.env.NODE_ENV === 'test',
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://ngo:ngo@localhost:5433/ngoconnect',
  jwtSecret: process.env.JWT_SECRET ?? (isProd ? undefined : 'dev-only-secret-change-me'),
  tokenTtlSeconds: 60 * 60 * 24 * 7,
  // Number of reverse proxies in front of the API (nginx = 1; Railway edge + nginx = 2).
  // Needed so req.ip, and therefore rate limiting, sees the real client address.
  trustProxy: Number(process.env.TRUST_PROXY ?? 1),
  // Importer: only the test suite may let the importer fetch loopback/private addresses.
  importAllowPrivate: process.env.IMPORT_ALLOW_PRIVATE === 'true' && process.env.NODE_ENV === 'test',
  importIntervalMinutes: Number(process.env.IMPORT_INTERVAL_MINUTES ?? 0), // 0 = no automatic sync
};

if (!config.jwtSecret) {
  throw new Error('JWT_SECRET must be set in production');
}
