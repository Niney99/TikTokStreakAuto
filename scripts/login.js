// scripts/login.js
//
// Node 20+, ESM. Run ONCE on any computer with a screen:  npm run login
//
// Opens a real visible Chromium window at TikTok's login page. You log in by
// hand (QR code, Google, email, whatever — captchas and 2FA all work because
// it's a real browser and real you). When you land on your inbox, come back to
// the terminal and press Enter. We bottle the whole session (cookies +
// localStorage) into auth/state.json. That file is the key the cloud robot reuses.
//
// SECURITY: auth/state.json holds your live TikTok session. Treat it like your
// password. It is gitignored. For the cloud, paste its contents into a GitHub
// secret (see README), never commit it.

import { chromium } from 'playwright';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { STATE_PATH, settings } from '../src/config.js';

async function main() {
  console.log('🥔 Opening a browser. Log into TikTok in the window that appears.');
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: 'en-US',
  });
  const page = await context.newPage();
  await page.goto(`${settings.baseUrl}/login`, { waitUntil: 'domcontentloaded' });

  const rl = createInterface({ input: stdin, output: stdout });
  await rl.question(
    '\n👉 Log in fully (until you can see your DMs/inbox), then press Enter here to save the session... ',
  );
  rl.close();

  await mkdir(dirname(STATE_PATH), { recursive: true });
  await context.storageState({ path: STATE_PATH });
  console.log(`\n✅ Session bottled → ${STATE_PATH}`);
  console.log('   Next: `npm run dry` to test locally, or set up the cloud robot (see README).');

  await context.close();
  await browser.close();
}

main().catch((err) => {
  console.error(`🥔💥 login failed: ${err.message}`);
  process.exit(1);
});
