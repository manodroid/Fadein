const Database = require('better-sqlite3');
const path = require('path');
const crypto = require('crypto');

const db = new Database(path.join(__dirname, 'barber.db'));
const hash = pw => crypto.createHash('sha256').update(pw).digest('hex');

db.prepare('UPDATE barbers SET password = ? WHERE slug = ?').run(hash('bobe456'), 'bobe');
console.log('✅ Bobe password reset to hash of “bobe456”.');