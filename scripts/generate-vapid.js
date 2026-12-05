/**
 * Makes the three settings Web Push needs. Run it ONCE on your own computer:
 *     node scripts/generate-vapid.js
 * then paste the three lines into Vercel -> Project -> Settings -> Environment Variables
 * (Production) and redeploy. The private key is a secret: never commit it or share it.
 * Keep the same keys forever -- if they change, everyone has to turn notifications on again.
 */
const webpush = require("web-push");
const keys = webpush.generateVAPIDKeys();
console.log("\nAdd these three Environment Variables in Vercel:\n");
console.log("VAPID_PUBLIC_KEY=" + keys.publicKey);
console.log("VAPID_PRIVATE_KEY=" + keys.privateKey);
console.log("VAPID_SUBJECT=mailto:YOUR-EMAIL@example.com   <- put your real email here\n");
