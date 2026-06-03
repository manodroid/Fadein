// check-barbers.js – run from the folder that contains db.js
const db = require('./db');

const barbers = db.getBarberBySlug ? 'function exists' : 'not found';
console.log('db.getBarberBySlug:', barbers);

// Try to get all barbers via the db functions
const said = db.getBarberBySlug('said');
const bobe = db.getBarberBySlug('bobe');
console.log('Said:', said);
console.log('Bobe:', bobe);

// If the above doesn't work, we can try a raw query (if db exports something)