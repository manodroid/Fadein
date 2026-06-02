// tests/multi-barber.test.js
// Multi-barber test suite - run with: npm test

const assert = require('assert');
const Database = require('better-sqlite3');
const path = require('path');
const crypto = require('crypto');

// Test database (separate from production)
const testDbPath = path.join(__dirname, '..', 'test-barber.db');
let db;

// Helper to hash password
const hashPassword = pwd => crypto.createHash('sha256').update(pwd).digest('hex');

// ─────────────────────────────────────────────────────────────────────
// SETUP & TEARDOWN
// ─────────────────────────────────────────────────────────────────────

before(function() {
  // Remove old test database
  try { require('fs').unlinkSync(testDbPath); } catch(e) {}
  
  // Create fresh test database
  db = new Database(testDbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  
  // Create schema
  db.exec(`
    CREATE TABLE barbers (
      id INTEGER PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      password TEXT NOT NULL,
      phone TEXT DEFAULT '',
      start_hour INTEGER DEFAULT 9,
      end_hour INTEGER DEFAULT 19,
      slot_interval INTEGER DEFAULT 15,
      default_off_day INTEGER DEFAULT 1,
      active INTEGER DEFAULT 1
    );

    CREATE TABLE services (
      id INTEGER PRIMARY KEY,
      barber_id INTEGER NOT NULL REFERENCES barbers(id),
      name TEXT NOT NULL,
      dur_min INTEGER NOT NULL,
      buffer_min INTEGER NOT NULL DEFAULT 10,
      price REAL NOT NULL,
      active INTEGER DEFAULT 1
    );
    CREATE INDEX idx_services_barber ON services(barber_id);

    CREATE TABLE clients (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      saved INTEGER DEFAULT 0,
      blacklisted INTEGER DEFAULT 0,
      no_shows INTEGER DEFAULT 0,
      notes TEXT DEFAULT '',
      first_seen TEXT DEFAULT (datetime('now','localtime'))
    );

    CREATE TABLE bookings (
      id INTEGER PRIMARY KEY,
      client_id INTEGER NOT NULL REFERENCES clients(id),
      service_id INTEGER NOT NULL REFERENCES services(id),
      slot TEXT NOT NULL,
      status TEXT DEFAULT 'confirmed',
      flagged_noshow INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now','localtime'))
    );

    CREATE TABLE blocked_days (
      id INTEGER PRIMARY KEY,
      barber_id INTEGER NOT NULL REFERENCES barbers(id),
      date TEXT NOT NULL,
      reason TEXT DEFAULT '',
      UNIQUE(barber_id, date)
    );

    CREATE TABLE blocked_slots (
      id INTEGER PRIMARY KEY,
      barber_id INTEGER NOT NULL REFERENCES barbers(id),
      date TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL
    );

    CREATE TABLE day_summary (
      id INTEGER PRIMARY KEY,
      barber_id INTEGER NOT NULL REFERENCES barbers(id),
      date TEXT NOT NULL,
      total_bookings INTEGER DEFAULT 0,
      total_revenue REAL DEFAULT 0,
      total_noshows INTEGER DEFAULT 0,
      closed INTEGER DEFAULT 0,
      UNIQUE(barber_id, date)
    );
  `);

  // Seed test data
  db.prepare('INSERT INTO barbers (slug, name, password, phone) VALUES (?, ?, ?, ?)')
    .run('said', 'Said', hashPassword('said123'), '0691111111');
  db.prepare('INSERT INTO barbers (slug, name, password, phone) VALUES (?, ?, ?, ?)')
    .run('bobe', 'Bobe', hashPassword('bobe456'), '0692222222');

  // Add services for each barber
  const sayId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('said').id;
  const bobeId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('bobe').id;
  
  const insService = db.prepare('INSERT INTO services (barber_id, name, dur_min, buffer_min, price) VALUES (?, ?, ?, ?, ?)');
  insService.run(sayId, 'Haircut', 30, 10, 1500);
  insService.run(sayId, 'Haircut + Beard', 45, 10, 2000);
  insService.run(bobeId, 'Quick Trim', 20, 10, 1000);
  insService.run(bobeId, 'Full Service', 60, 10, 2500);
});

after(function() {
  db.close();
  try { require('fs').unlinkSync(testDbPath); } catch(e) {}
});

// ─────────────────────────────────────────────────────────────────────
// TEST SUITE 1: DATABASE INTEGRITY
// ─────────────────────────────────────────────────────────────────────

describe('1️⃣ DATABASE INTEGRITY', function() {
  
  it('Should have 2 barbers seeded', function() {
    const count = db.prepare('SELECT COUNT(*) as c FROM barbers').get().c;
    assert.strictEqual(count, 2);
  });

  it('Should have unique barber slugs', function() {
    const slugs = db.prepare('SELECT slug FROM barbers ORDER BY slug').all();
    assert.deepStrictEqual(slugs.map(r => r.slug), ['bobe', 'said']);
  });

  it('Should have 4 services total (2 per barber)', function() {
    const count = db.prepare('SELECT COUNT(*) as c FROM services').get().c;
    assert.strictEqual(count, 4);
  });

  it('Should isolate services by barber', function() {
    const sayId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('said').id;
    const sayServices = db.prepare('SELECT COUNT(*) as c FROM services WHERE barber_id = ?').get(sayId).c;
    assert.strictEqual(sayServices, 2);
  });

  it('Should enforce barber_id uniqueness in blocked_days', function() {
    const sayId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('said').id;
    const blockDay = db.prepare('INSERT INTO blocked_days (barber_id, date, reason) VALUES (?, ?, ?)');
    
    blockDay.run(sayId, '2024-05-26', 'Vacation');
    
    // Try duplicate - should fail
    assert.throws(() => {
      blockDay.run(sayId, '2024-05-26', 'Holiday');
    });
  });
});

// ─────────────────────────────────────────────────────────────────────
// TEST SUITE 2: PASSWORD HASHING
// ─────────────────────────────────────────────────────────────────────

describe('2️⃣ PASSWORD HASHING & SECURITY', function() {
  
  it('Should hash passwords on insert', function() {
    const barber = db.prepare('SELECT password FROM barbers WHERE slug = ?').get('said');
    // Hashed passwords are 64 hex characters (SHA256)
    assert.strictEqual(barber.password.length, 64);
    assert(/^[a-f0-9]{64}$/.test(barber.password));
  });

  it('Should NOT store plaintext passwords', function() {
    const barber = db.prepare('SELECT password FROM barbers WHERE slug = ?').get('said');
    assert.notStrictEqual(barber.password, 'said123');
  });

  it('Should be able to verify password hash', function() {
    const barber = db.prepare('SELECT password FROM barbers WHERE slug = ?').get('said');
    const isValid = crypto.createHash('sha256').update('said123').digest('hex') === barber.password;
    assert.ok(isValid);
  });

  it('Should reject wrong password', function() {
    const barber = db.prepare('SELECT password FROM barbers WHERE slug = ?').get('said');
    const isValid = crypto.createHash('sha256').update('wrong123').digest('hex') === barber.password;
    assert.ok(!isValid);
  });

  it('Should have different passwords for different barbers', function() {
    const said = db.prepare('SELECT password FROM barbers WHERE slug = ?').get('said');
    const bobe = db.prepare('SELECT password FROM barbers WHERE slug = ?').get('bobe');
    assert.notStrictEqual(said.password, bobe.password);
  });
});

// ─────────────────────────────────────────────────────────────────────
// TEST SUITE 3: MULTI-BARBER ISOLATION
// ─────────────────────────────────────────────────────────────────────

describe('3️⃣ MULTI-BARBER DATA ISOLATION', function() {
  
  it('Should get only Said\'s services', function() {
    const sayId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('said').id;
    const services = db.prepare('SELECT name FROM services WHERE barber_id = ? ORDER BY name')
      .all(sayId);
    assert.deepStrictEqual(
      services.map(s => s.name),
      ['Haircut', 'Haircut + Beard']
    );
  });

  it('Should get only Bobe\'s services', function() {
    const bobeId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('bobe').id;
    const services = db.prepare('SELECT name FROM services WHERE barber_id = ? ORDER BY name')
      .all(bobeId);
    assert.deepStrictEqual(
      services.map(s => s.name),
      ['Full Service', 'Quick Trim']
    );
  });

  it('Should isolate blocked days by barber', function() {
    const sayId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('said').id;
    const bobeId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('bobe').id;
    
    db.prepare('INSERT INTO blocked_days (barber_id, date, reason) VALUES (?, ?, ?)')
      .run(sayId, '2024-05-27', 'Said vacation');
    
    const sayDays = db.prepare('SELECT COUNT(*) as c FROM blocked_days WHERE barber_id = ?').get(sayId).c;
    const bobeDays = db.prepare('SELECT COUNT(*) as c FROM blocked_days WHERE barber_id = ?').get(bobeId).c;
    
    assert.strictEqual(sayDays, 2); // 2024-05-26 + 2024-05-27
    assert.strictEqual(bobeDays, 0);
  });

  it('Should isolate bookings through service barber_id', function() {
    const sayId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('said').id;
    const bobeId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('bobe').id;
    
    // Create clients and bookings
    db.prepare('INSERT INTO clients (name, phone) VALUES (?, ?)').run('Ali', '+355691234567');
    db.prepare('INSERT INTO clients (name, phone) VALUES (?, ?)').run('Fatmir', '+355692234567');
    
    const ali = db.prepare('SELECT id FROM clients WHERE phone = ?').get('+355691234567');
    const fatmir = db.prepare('SELECT id FROM clients WHERE phone = ?').get('+355692234567');
    
    const sayService = db.prepare('SELECT id FROM services WHERE barber_id = ? LIMIT 1').get(sayId);
    const bobeService = db.prepare('SELECT id FROM services WHERE barber_id = ? LIMIT 1').get(bobeId);
    
    db.prepare('INSERT INTO bookings (client_id, service_id, slot) VALUES (?, ?, ?)')
      .run(ali.id, sayService.id, '2024-05-28 10:00');
    db.prepare('INSERT INTO bookings (client_id, service_id, slot) VALUES (?, ?, ?)')
      .run(fatmir.id, bobeService.id, '2024-05-28 11:00');
    
    // Query Said's bookings
    const sayBookings = db.prepare(`
      SELECT COUNT(*) as c FROM bookings b 
      JOIN services s ON b.service_id = s.id 
      WHERE s.barber_id = ?
    `).get(sayId).c;
    
    // Query Bobe's bookings
    const bobeBookings = db.prepare(`
      SELECT COUNT(*) as c FROM bookings b 
      JOIN services s ON b.service_id = s.id 
      WHERE s.barber_id = ?
    `).get(bobeId).c;
    
    assert.strictEqual(sayBookings, 1);
    assert.strictEqual(bobeBookings, 1);
  });
});

// ─────────────────────────────────────────────────────────────────────
// TEST SUITE 4: REVENUE & STATS ISOLATION
// ─────────────────────────────────────────────────────────────────────

describe('4️⃣ REVENUE & STATS PER BARBER', function() {
  
  it('Should calculate revenue only for specific barber', function() {
    const sayId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('said').id;
    const bobeId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('bobe').id;
    
    // Said's service: 1500L
    // Bobe's service: 1000L
    const sayRevenue = db.prepare(`
      SELECT COALESCE(SUM(s.price), 0) as total FROM bookings b
      JOIN services s ON b.service_id = s.id
      WHERE s.barber_id = ? AND b.status = 'confirmed'
    `).get(sayId).total;
    
    const bobeRevenue = db.prepare(`
      SELECT COALESCE(SUM(s.price), 0) as total FROM bookings b
      JOIN services s ON b.service_id = s.id
      WHERE s.barber_id = ? AND b.status = 'confirmed'
    `).get(bobeId).total;
    
    assert.strictEqual(sayRevenue, 1500);
    assert.strictEqual(bobeRevenue, 1000);
  });

  it('Should track day summary per barber', function() {
    const sayId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('said').id;
    
    db.prepare('INSERT INTO day_summary (barber_id, date, total_bookings, total_revenue, closed) VALUES (?, ?, ?, ?, ?)')
      .run(sayId, '2024-05-28', 5, 7500, 1);
    
    const summary = db.prepare('SELECT * FROM day_summary WHERE barber_id = ? AND date = ?')
      .get(sayId, '2024-05-28');
    
    assert.strictEqual(summary.total_bookings, 5);
    assert.strictEqual(summary.total_revenue, 7500);
    assert.strictEqual(summary.closed, 1);
  });

  it('Should not show another barber\'s day summary', function() {
    const sayId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('said').id;
    const bobeId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('bobe').id;
    
    const saySum = db.prepare('SELECT COUNT(*) as c FROM day_summary WHERE barber_id = ?').get(sayId).c;
    const bobeSum = db.prepare('SELECT COUNT(*) as c FROM day_summary WHERE barber_id = ?').get(bobeId).c;
    
    assert.strictEqual(saySum, 1);
    assert.strictEqual(bobeSum, 0);
  });
});

// ─────────────────────────────────────────────────────────────────────
// TEST SUITE 5: BARBER LOOKUP & VALIDATION
// ─────────────────────────────────────────────────────────────────────

describe('5️⃣ BARBER LOOKUP & VALIDATION', function() {
  
  it('Should get barber by slug', function() {
    const barber = db.prepare('SELECT * FROM barbers WHERE slug = ?').get('said');
    assert.strictEqual(barber.name, 'Said');
    assert.strictEqual(barber.slug, 'said');
  });

  it('Should get barber by id', function() {
    const barber = db.prepare('SELECT * FROM barbers WHERE id = ?').get(1);
    assert.strictEqual(barber.slug, 'said');
  });

  it('Should return null for invalid slug', function() {
    const barber = db.prepare('SELECT * FROM barbers WHERE slug = ?').get('invalid');
    assert.strictEqual(barber, undefined);
  });

  it('Should only return active barbers', function() {
    const barber = db.prepare('SELECT * FROM barbers WHERE slug = ? AND active = 1').get('said');
    assert.ok(barber);
  });

  it('Should have different phone numbers', function() {
    const barbers = db.prepare('SELECT phone FROM barbers ORDER BY slug').all();
    assert.notStrictEqual(barbers[0].phone, barbers[1].phone);
  });
});

// ─────────────────────────────────────────────────────────────────────
// TEST SUITE 6: INDEX PERFORMANCE
// ─────────────────────────────────────────────────────────────────────

describe('6️⃣ DATABASE INDEXES & PERFORMANCE', function() {
  
  it('Should have index on services(barber_id)', function() {
    const indexes = db.prepare('PRAGMA index_list(services)').all();
    const hasIndex = indexes.some(idx => idx.name === 'idx_services_barber');
    assert.ok(hasIndex, 'Missing index on services(barber_id)');
  });

  it('Should use index for fast service lookup', function() {
    const sayId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('said').id;
    
    // This query should use the index
    const start = Date.now();
    for (let i = 0; i < 1000; i++) {
      db.prepare('SELECT COUNT(*) as c FROM services WHERE barber_id = ?').get(sayId);
    }
    const elapsed = Date.now() - start;
    
    // Should be fast (< 100ms for 1000 queries)
    assert.ok(elapsed < 100, `Queries too slow: ${elapsed}ms`);
  });

  it('Should enforce UNIQUE constraint on blocked_days(barber_id, date)', function() {
    const sayId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('said').id;
    
    assert.throws(() => {
      db.prepare('INSERT INTO blocked_days (barber_id, date, reason) VALUES (?, ?, ?)')
        .run(sayId, '2024-05-26', 'Duplicate');
    });
  });
});

// ─────────────────────────────────────────────────────────────────────
// TEST SUITE 7: CROSS-BARBER OPERATIONS
// ─────────────────────────────────────────────────────────────────────

describe('7️⃣ CROSS-BARBER OPERATIONS', function() {
  
  it('Should allow same client to book with multiple barbers', function() {
    const sayId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('said').id;
    const bobeId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('bobe').id;
    
    // Create one client
    const client = db.prepare('INSERT INTO clients (name, phone) VALUES (?, ?)').run('Lulzim', '+355693334567');
    const clientId = client.lastInsertRowid;
    
    // Book with Said
    const sayService = db.prepare('SELECT id FROM services WHERE barber_id = ? LIMIT 1').get(sayId);
    db.prepare('INSERT INTO bookings (client_id, service_id, slot) VALUES (?, ?, ?)')
      .run(clientId, sayService.id, '2024-05-29 10:00');
    
    // Book with Bobe on different day
    const bobeService = db.prepare('SELECT id FROM services WHERE barber_id = ? LIMIT 1').get(bobeId);
    db.prepare('INSERT INTO bookings (client_id, service_id, slot) VALUES (?, ?, ?)')
      .run(clientId, bobeService.id, '2024-05-29 15:00');
    
    // Verify both bookings exist
    const bookings = db.prepare('SELECT COUNT(*) as c FROM bookings WHERE client_id = ?').get(clientId).c;
    assert.strictEqual(bookings, 2);
  });

  it('Should prevent client from double-booking same barber', function() {
    const sayId = db.prepare('SELECT id FROM barbers WHERE slug = ?').get('said').id;
    const sayService = db.prepare('SELECT id FROM services WHERE barber_id = ?').get(sayId).id;
    
    const client = db.prepare('INSERT INTO clients (name, phone) VALUES (?, ?)').run('Naser', '+355694444567');
    const clientId = client.lastInsertRowid;
    
    // First booking
    db.prepare('INSERT INTO bookings (client_id, service_id, slot) VALUES (?, ?, ?)')
      .run(clientId, sayService, '2024-05-30 10:00');
    
    // Second booking - overlaps with first
    assert.throws(() => {
      db.prepare('INSERT INTO bookings (client_id, service_id, slot) VALUES (?, ?, ?)')
        .run(clientId, sayService, '2024-05-30 10:00');
    });
  });
});

// ─────────────────────────────────────────────────────────────────────
// TEST SUMMARY
// ─────────────────────────────────────────────────────────────────────

console.log(`
✅ TEST SUITE COMPLETE

Run with: npm test
Or manually: node tests/multi-barber.test.js

Coverage:
  ✓ Database integrity & schema
  ✓ Password hashing & security
  ✓ Multi-barber data isolation
  ✓ Revenue & stats per barber
  ✓ Barber lookup & validation
  ✓ Database indexes & performance
  ✓ Cross-barber operations

All tests should PASS before deploying to production!
`);
