// Demo data: 6 fictional NGOs, 22 events across 9 cities, 3 volunteers.
// Everything here is made up for demos. The NGOs are not real organisations.
//
//   npm run seed               resets the tables, then loads the demo data
//   SEED_DEMO_DATA=true        the API calls seedDemoData() on boot, only if there are no events yet
import { pathToFileURL } from 'node:url';
import bcrypt from 'bcryptjs';
import { migrate, pool } from '../src/db.js';

const DAY = 24 * 60 * 60 * 1000;
const inDays = (d, hour = 10) => {
  const t = new Date(Date.now() + d * DAY);
  t.setHours(hour, 0, 0, 0);
  return t;
};

const NGOS = [
  { name: 'Asha Verma', email: 'greenroots@demo.org', org: 'Green Roots Foundation' },
  { name: 'Rahul Mehta', email: 'learnbridge@demo.org', org: 'LearnBridge Trust' },
  { name: 'Priya Nair', email: 'caretogether@demo.org', org: 'Care Together' },
  { name: 'Meera Kulkarni', email: 'coastalcare@demo.org', org: 'Coastal Care Collective' },
  { name: 'Arjun Reddy', email: 'lakeguardians@demo.org', org: 'Lake Guardians Trust' },
  { name: 'Lakshmi Iyer', email: 'baybridge@demo.org', org: 'Bay Bridge Education Foundation' },
];

const EVENTS = [
  [0, 'Yamuna Riverbank Clean-up', 'Join us to clear plastic waste along the Yamuna bank. Gloves and bags provided.', 'environment', ['cleanup', 'river', 'outdoors'], 'New Delhi', 28.6139, 77.209, 3, 50],
  [0, 'Plant 1,000 Saplings Drive', 'Community tree plantation across Greater Noida. Learn how to plant and care for native species.', 'environment', ['trees', 'outdoors'], 'Greater Noida', 28.4744, 77.504, 6, 80],
  [0, 'Zero-Waste Workshop', 'Hands-on session on composting and plastic-free living for households.', 'environment', ['workshop', 'sustainability'], 'Noida', 28.5355, 77.391, 10, 30],
  [1, 'Weekend Maths Tutoring', 'Help Class 8-10 students from nearby slums with maths fundamentals.', 'education', ['teaching', 'children', 'maths'], 'Noida', 28.5706, 77.3272, 2, 20],
  [1, 'Digital Literacy Camp', 'Teach seniors and women basic smartphone, UPI and internet safety skills.', 'education', ['technology', 'teaching'], 'Ghaziabad', 28.6692, 77.4538, 8, 25],
  [1, 'Book Donation & Reading Day', 'Sort donated books and run storytelling sessions for kids at a community library.', 'education', ['books', 'children'], 'Greater Noida', 28.4595, 77.5026, 14, 40],
  [2, 'Free Health Check-up Camp', 'Support doctors with registration, queue management and basic screening.', 'health', ['medical', 'community'], 'Delhi', 28.7041, 77.1025, 5, 60],
  [2, 'Blood Donation Drive', 'Volunteers needed for donor registration and refreshments desk.', 'health', ['blood', 'community'], 'Noida', 28.6, 77.36, 7, 100],
  [2, 'Winter Blanket Distribution', 'Distribute blankets and warm meals to families sleeping outdoors.', 'community', ['food', 'winter', 'outdoors'], 'New Delhi', 28.6448, 77.2167, 4, 45],
  [2, 'Community Kitchen Sunday', 'Cook and serve 300 meals at our community kitchen.', 'community', ['food', 'cooking'], 'Gurugram', 28.4595, 77.0266, 9, 35],
  // --- other cities (added after the Delhi NCR set so the sample registrations below keep their indexes) ---
  [3, 'Versova Beach Clean-up', 'Early-morning clean-up of Versova beach. Gloves and bags provided.', 'environment', ['cleanup', 'beach', 'outdoors'], 'Mumbai', 19.1314, 72.8137, 4, 60],
  [3, 'Mangrove Planting Day', 'Plant mangrove saplings with local fishing communities along the creek.', 'environment', ['trees', 'mangrove', 'outdoors'], 'Mumbai', 19.1, 72.93, 11, 40],
  [3, 'Pashan Lake Bird Count & Clean-up', 'Help count migratory birds and clear plastic around Pashan Lake.', 'environment', ['birds', 'cleanup', 'lake'], 'Pune', 18.5388, 73.7915, 5, 30],
  [3, 'Weekend Reading Buddies', 'Read stories with children at a community learning centre.', 'education', ['books', 'children', 'teaching'], 'Pune', 18.5314, 73.8446, 9, 25],
  [4, 'Bellandur Lake Clean-up', 'Volunteers needed to remove waste from the lake edge. Boots recommended.', 'environment', ['cleanup', 'lake', 'outdoors'], 'Bengaluru', 12.9304, 77.6784, 3, 70],
  [4, 'Free Eye Check-up Camp', 'Support optometrists with registration and queue management.', 'health', ['medical', 'eyes', 'community'], 'Bengaluru', 12.9716, 77.5946, 8, 50],
  [4, 'Hussain Sagar Shore Clean-up', 'Join a shoreline clean-up and recycling awareness drive.', 'environment', ['cleanup', 'lake', 'outdoors'], 'Hyderabad', 17.4239, 78.4738, 6, 60],
  [4, 'Coding Basics for Teens', 'Teach basic programming to school students using free tools.', 'education', ['technology', 'teaching', 'children'], 'Hyderabad', 17.4435, 78.3772, 10, 20],
  [5, 'Marina Beach Clean-up', 'Weekend clean-up along Marina Beach with a waste-segregation demo.', 'environment', ['cleanup', 'beach', 'outdoors'], 'Chennai', 13.05, 80.2824, 4, 80],
  [5, 'After-school Maths Club', 'Help primary students build confidence in maths through games.', 'education', ['maths', 'children', 'teaching'], 'Chennai', 13.0674, 80.2376, 7, 25],
  [5, 'Hooghly Riverbank Clean-up', 'Community clean-up of the riverbank near Princep Ghat.', 'environment', ['cleanup', 'river', 'outdoors'], 'Kolkata', 22.5614, 88.334, 5, 50],
  [5, 'Winter Warm-clothes Drive', 'Sort and pack warm clothes for distribution to families in need.', 'community', ['clothes', 'winter', 'donations'], 'Kolkata', 22.5726, 88.3639, 12, 40],
];

const VOLUNTEERS = [
  { name: 'Demo Volunteer', email: 'volunteer@demo.org', city: 'Noida', lat: 28.5355, lng: 77.391, interests: ['environment', 'outdoors', 'trees'] },
  { name: 'Ishita Rao', email: 'ishita@demo.org', city: 'Delhi', lat: 28.6139, lng: 77.209, interests: ['education', 'teaching', 'children'] },
  { name: 'Karan Singh', email: 'karan@demo.org', city: 'Gurugram', lat: 28.4595, lng: 77.0266, interests: ['health', 'food', 'community'] },
];

/** Wipes users/NGOs/events/registrations and loads the demo data. */
export async function seedDemoData() {
  await migrate();
  await pool.query('TRUNCATE registrations, events, ngos, users RESTART IDENTITY CASCADE');

  const hash = await bcrypt.hash('Password123', 12);
  const ngoIds = [];
  for (const n of NGOS) {
    const u = await pool.query(
      `INSERT INTO users (email, password_hash, name, role) VALUES ($1,$2,$3,'ngo') RETURNING id`,
      [n.email, hash, n.name],
    );
    const ngo = await pool.query(
      'INSERT INTO ngos (user_id, org_name) VALUES ($1,$2) RETURNING id',
      [u.rows[0].id, n.org],
    );
    ngoIds.push(ngo.rows[0].id);
  }

  const eventIds = [];
  for (const [ngoIdx, title, description, category, tags, city, lat, lng, days, capacity] of EVENTS) {
    const e = await pool.query(
      `INSERT INTO events (ngo_id,title,description,category,tags,city,lat,lng,starts_at,capacity)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [ngoIds[ngoIdx], title, description, category, tags, city, lat, lng, inDays(days), capacity],
    );
    eventIds.push(e.rows[0].id);
  }

  const volunteerIds = [];
  for (const v of VOLUNTEERS) {
    const u = await pool.query(
      `INSERT INTO users (email,password_hash,name,role,city,lat,lng,interests)
       VALUES ($1,$2,$3,'volunteer',$4,$5,$6,$7) RETURNING id`,
      [v.email, hash, v.name, v.city, v.lat, v.lng, v.interests],
    );
    volunteerIds.push(u.rows[0].id);
  }

  // A few sign-ups so the dashboards aren't empty
  for (const [vi, ei] of [[0, 3], [1, 3], [2, 3], [1, 4], [2, 6], [2, 7], [1, 0]]) {
    await pool.query('INSERT INTO registrations (event_id,user_id) VALUES ($1,$2)', [eventIds[ei], volunteerIds[vi]]);
  }

  console.log(`Seeded ${NGOS.length} NGOs, ${EVENTS.length} events, ${VOLUNTEERS.length} volunteers.`);
  console.log('Demo logins (password: Password123): volunteer@demo.org (volunteer), greenroots@demo.org (NGO)');
}

/**
 * Additive, non-destructive variant for a live database: creates any demo NGOs and events that are
 * missing (matched by NGO email and event title) and leaves everything else (real users, registrations,
 * existing events) untouched. Safe to run repeatedly.
 */
export async function topUpDemoData() {
  const hash = await bcrypt.hash('Password123', 12);
  const added = { ngos: 0, events: 0 };

  const ngoIds = [];
  for (const n of NGOS) {
    const existing = await pool.query(
      'SELECT n.id FROM users u JOIN ngos n ON n.user_id = u.id WHERE u.email = $1', [n.email],
    );
    if (existing.rowCount) { ngoIds.push(existing.rows[0].id); continue; }
    const u = await pool.query(
      `INSERT INTO users (email, password_hash, name, role) VALUES ($1,$2,$3,'ngo')
       ON CONFLICT (email) DO NOTHING RETURNING id`,
      [n.email, hash, n.name],
    );
    if (!u.rowCount) { ngoIds.push(null); continue; } // email taken by a non-NGO account: leave it alone
    const ngo = await pool.query('INSERT INTO ngos (user_id, org_name) VALUES ($1,$2) RETURNING id', [u.rows[0].id, n.org]);
    ngoIds.push(ngo.rows[0].id);
    added.ngos++;
  }

  for (const [ngoIdx, title, description, category, tags, city, lat, lng, days, capacity] of EVENTS) {
    const ngoId = ngoIds[ngoIdx];
    if (!ngoId) continue;
    const exists = await pool.query('SELECT 1 FROM events WHERE ngo_id = $1 AND title = $2', [ngoId, title]);
    if (exists.rowCount) continue;
    await pool.query(
      `INSERT INTO events (ngo_id,title,description,category,tags,city,lat,lng,starts_at,capacity)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [ngoId, title, description, category, tags, city, lat, lng, inDays(days), capacity],
    );
    added.events++;
  }
  console.log(`Demo top-up: added ${added.ngos} NGOs and ${added.events} events (nothing removed).`);
  return added;
}

// Run directly: `node scripts/seed.js`
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await seedDemoData();
  await pool.end();
}
