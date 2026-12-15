// Run only on a trusted device. All credentials are generated in memory.
import { createHmac, randomBytes } from 'node:crypto';

const target = process.argv[2];
if (!target || process.argv.length !== 3 || !URL.canParse(target)) {
  console.error('Use node scripts/invite.mjs https://YOUR-WORKER.workers.dev');
  process.exit(1);
}
const url = new URL(target);
if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
  console.error('Use only the HTTPS origin of the Worker.');
  process.exit(1);
}
if (process.env.CI || !process.stdout.isTTY) {
  console.error('Run in an interactive terminal outside CI. Do not log or redirect this output.');
  process.exit(1);
}

const secret = randomBytes(32).toString('base64url');
const key = createHmac('sha256', secret).update('OpenSkiWeather/invite/v1').digest('base64url');
console.log('PRIVATE · Store only in the INVITE_SECRETS runtime secret on Cloudflare.\n' + secret);
console.log('\nSHARE · Send this link privately to your guests.\n' + url.origin + '/invite#key=' + key);
