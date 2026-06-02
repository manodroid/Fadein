// generate-keys.js
// Run this ONCE to generate VAPID keys for web push notifications
// Then copy the output into your .env file

const webpush = require('web-push');

const vapidKeys = webpush.generateVAPIDKeys();

console.log('\n✂️ VAPID Keys Generated\n');
console.log('Add these to your .env file:\n');
console.log(`VAPID_PUBLIC_KEY=${vapidKeys.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${vapidKeys.privateKey}`);
console.log('\n');
