// Run this yourself on your own computer:   npm run make-secrets
// It asks for the admin password you want (typing is hidden), then prints two values to paste
// into Vercel. Your password itself is never saved anywhere and never leaves this window.
import crypto from 'node:crypto';
import readline from 'node:readline';
import { hashPassword } from '../lib/auth.js';

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => {
      if (s.includes(question)) rl.output.write(s);
      else rl.output.write('*');
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

const p1 = await ask('Choose your admin password (12+ characters): ');
if (p1.length < 12) {
  console.log('\nThat password is too short. Please run it again and use at least 12 characters.');
  process.exit(1);
}
const p2 = await ask('Type it again: ');
if (p1 !== p2) {
  console.log('\nThe two passwords did not match. Please run it again.');
  process.exit(1);
}
const hash = await hashPassword(p1);
const linkSecret = crypto.randomBytes(48).toString('base64url');
console.log('\nAdd these two in Vercel > Settings > Environment Variables (Production and Preview, Sensitive on):\n');
console.log('Key:   ADMIN_PASSWORD_HASH');
console.log(`Value: ${hash}\n`);
console.log('Key:   DOWNLOAD_LINK_SECRET');
console.log(`Value: ${linkSecret}\n`);
console.log('Keep DOWNLOAD_LINK_SECRET the same forever: changing it would break buyers\' download links.');
