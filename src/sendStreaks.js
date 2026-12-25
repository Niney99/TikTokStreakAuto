// src/sendStreaks.js
//
// Node 20+, ESM. Entry point. Policy + orchestration lives here.
//
// Flow:
//   1. Load config (targets, message, settings).
//   2. Restore the bottled login session and prove we're authenticated.
//   3. For each target: send the streak message, jittered delay between sends.
//   4. Re-save the (possibly rotated) session so it survives longer.
//   5. Print a summary and exit non-zero if ANY target failed — so the
//      GitHub Actions run goes red and emails Sam when something needs attention.

import { access } from 'node:fs/promises';
import { getTargets, DEFAULT_MESSAGE, STREAK_MODE, SKIP_LOST, STATE_PATH, settings } from './config.js';
import {
  openSession,
  assertLoggedIn,
  sendMessageTo,
  collectStreaks,
  sendToAllStreaks,
  SessionExpiredError,
} from './tiktok.js';

const flags = new Set(process.argv.slice(2));
const DRY_RUN = flags.has('--dry-run');
const DEBUG = flags.has('--debug');

async function main() {
  console.log(`🥔 TikTok Streak Auto — ${nowStamp()}`);
  console.log(`   mode: ${STREAK_MODE}${DRY_RUN ? ' · DRY RUN (nothing sent)' : ''}`);

  await ensureStateExists();
  const session = await openSession({ debug: DEBUG });

  try {
    await assertLoggedIn(session.page, { debug: DEBUG });
    console.log('   ✅ session is logged in\n');

    if (STREAK_MODE === 'auto') {
      await runAuto(session);
    } else {
      await runList(session);
    }

    await session.refreshState();
  } finally {
    await session.close();
  }
}

/** Auto-detect every streak and fire the emoji at each. */
async function runAuto(session) {
  if (DRY_RUN) {
    const rows = await collectStreaks(session.page, { debug: DEBUG });
    if (rows.length === 0) {
      console.log('   (no streaks detected — run with --debug to inspect the inbox)');
    } else {
      console.log(`   detected ${rows.length} streak(s):`);
      for (const r of rows) {
        const skip = SKIP_LOST && r.status === 'lost';
        console.log(
          `   • ${r.name} — ${r.status} → ${skip ? 'SKIP (already lost)' : `would send "${DEFAULT_MESSAGE}"`}`,
        );
      }
    }
    const willSend = rows.filter((r) => !(SKIP_LOST && r.status === 'lost')).length;
    console.log(`\n🥔 done — ${rows.length} found, ${willSend} would get 🔥, nothing sent`);
    return;
  }

  const { sent, failed } = await sendToAllStreaks(session.page, DEFAULT_MESSAGE, {
    debug: DEBUG,
    skipLost: SKIP_LOST,
  });
  console.log(`\n🥔 done — ${sent.length} sent, ${failed.length} failed`);
  if (sent.length === 0 && failed.length === 0) {
    console.log('   (no streaks detected — run `npm run detect` with --debug to inspect)');
  }
  if (failed.length) {
    console.log(`   failures: ${failed.map((f) => f.label).join(', ')}`);
    process.exitCode = 1;
  }
}

/** Explicit-list mode: message only the configured handles. */
async function runList(session) {
  const targets = getTargets();
  console.log(`   targets: ${targets.map((t) => '@' + t.handle).join(', ')}\n`);
  const results = [];

  for (let i = 0; i < targets.length; i++) {
    const { handle, message } = targets[i];
    const tag = `@${handle}`;
    try {
      if (DRY_RUN) {
        console.log(`   • ${tag} → would send: "${message}"`);
        results.push({ handle, ok: true });
      } else {
        await sendMessageTo(session.page, handle, message, { debug: DEBUG });
        console.log(`   • ${tag} → sent: "${message}"`);
        results.push({ handle, ok: true });
      }
    } catch (err) {
      console.error(`   • ${tag} → FAILED: ${err.message}`);
      results.push({ handle, ok: false });
      if (err instanceof SessionExpiredError) throw err;
    }
    if (i < targets.length - 1 && !DRY_RUN) {
      await sleep(settings.perTargetDelayMs + Math.floor(Math.random() * settings.jitterMs));
    }
  }

  const ok = results.filter((r) => r.ok).length;
  console.log(`\n🥔 done — ${ok}/${results.length} ok`);
  if (ok < results.length) process.exitCode = 1;
}

async function ensureStateExists() {
  try {
    await access(STATE_PATH);
  } catch {
    throw new Error(
      `No saved session at "${STATE_PATH}". Run \`npm run login\` first ` +
        `(or, in CI, restore it from the TIKTOK_STATE_JSON secret).`,
    );
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowStamp = () =>
  new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: process.env.TZ || 'UTC',
  }).format(new Date());

main().catch((err) => {
  console.error(`\n🥔💥 fatal: ${err.message}`);
  if (err instanceof SessionExpiredError) {
    console.error('   → fix: re-run `npm run login` locally, then update the TIKTOK_STATE_JSON secret.');
  }
  process.exit(1);
});
