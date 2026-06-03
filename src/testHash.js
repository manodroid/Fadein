const crypto = require('crypto');
const hash = pw => crypto.createHash('sha256').update(pw).digest('hex');

const input = 'bobe456';
const stored = 'ec61c4b3084951abd1ab8a4f5fdd62e73b0eba30013cd1484ba2949aa9b86f49';

console.log('Input hash:', hash(input));
console.log('Stored hash:', stored);
console.log('Match:', hash(input) === stored);