import { hashPassword } from './store.mjs';

if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
  console.error('Run this command in an interactive terminal so the password can be entered without echo.');
  process.exit(1);
}

function readHidden(prompt) {
  return new Promise(resolve => {
    process.stdout.write(prompt);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    let value = '';
    const onData = chunk => {
      for (const byte of chunk) {
        if (byte === 3) { process.stdout.write('\n'); process.exit(130); }
        if (byte === 13 || byte === 10) {
          process.stdin.off('data', onData);
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (byte === 8 || byte === 127) value = value.slice(0, -1);
        else if (byte >= 32 && byte <= 126 && value.length < 1024) value += String.fromCharCode(byte);
      }
    };
    process.stdin.on('data', onData);
  });
}

const first = await readHidden('Admin password (hidden): ');
const second = await readHidden('Confirm password (hidden): ');
if (first.length < 12 || first !== second) {
  console.error('Passwords must match and contain at least 12 characters.');
  process.exit(1);
}
process.stdout.write(`BOOTSTRAP_ADMIN_PASSWORD_HASH=${await hashPassword(first)}\n`);
