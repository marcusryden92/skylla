import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function fakeAuth(provider, args) {
  const command = provider === 'claude' ? args[0] === 'auth' && args[1]
    : args[0] === 'login' && (args[1] ?? 'start');
  if (!command) return;
  const dir = process.env.SKYLLA_TEST_AUTH_DIR;
  const signedIn = !dir || existsSync(join(dir, provider + '.signed-in'));
  if (command === 'status') {
    const text = provider === 'claude' ? JSON.stringify({ loggedIn: signedIn, email: 'PRIVATE_FIXTURE' })
      : signedIn ? 'Logged in using ChatGPT' : 'Not logged in';
    const stream = provider === 'claude' ? process.stdout : process.stderr;
    await new Promise(resolve => stream.write(text + '\n', resolve));
    process.exitCode = signedIn ? 0 : 1;
  } else if (dir && (command === 'start' || command === 'login')) {
    appendFileSync(join(dir, provider + '.attempts'), 'login\n');
    await delay(400);
    if (process.env.SKYLLA_TEST_AUTH_FAIL === provider) process.exitCode = 1;
    else writeFileSync(join(dir, provider + '.signed-in'), 'signed in');
  }
  return true;
}
