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
import { getNames, DEFAULT_MESSAGE, SKIP_LOST, STATE_PATH } from './config.js';
import {
  openSession,
  assertLoggedIn,
  collectConversations,
  collectStreaks,
  sendToAllStreaks,
  sendToNames,
  SessionExpiredError,
} from './tiktok.js';

const flags = new Set(process.argv.slice(2));
const DRY_RUN = flags.has('--dry-run');
const DEBUG = flags.has('--debug');
const NAMES_ONLY = flags.has('--names');

// In the public-repo cloud, logs are world-readable — never print real chat
// names there. Locally (not CI) show them so you can verify.
const IN_CI = !!process.env.GITHUB_ACTIONS;
function show(name) {
  if (!IN_CI) return name;
  const chars = [...String(name)];
  if (chars.length <= 2) return '•'.repeat(chars.length);
  return chars[0] + '*'.repeat(Math.min(chars.length - 1, 6));
}

async function main() {
  // Default to name mode as soon as any streak friends are configured; otherwise
  // fall back to auto streak-text detection. STREAK_MODE can force either.
  const explicitMode = process.env.STREAK_MODE?.trim().toLowerCase();
  const mode = NAMES_ONLY ? 'names' : explicitMode || (getNames().length ? 'list' : 'auto');

  console.log(`🥔 TikTok Streak Auto — ${nowStamp()}`);
  console.log(`   mode: ${mode}${DRY_RUN ? ' · DRY RUN (nothing sent)' : ''}`);

  await ensureStateExists();
  const session = await openSession({ debug: DEBUG });

  try {
    await assertLoggedIn(session.page, { debug: DEBUG });
    console.log('   ✅ session is logged in\n');

    if (mode === 'names') {
      await runNames(session);
    } else if (mode === 'list') {
      await runList(session);
    } else {
      await runAuto(session);
    }

    await session.refreshState();
  } finally {
    await session.close();
  }
}

/** Print every conversation name so you can pick your streak friends. */
async function runNames(session) {
  const all = await collectConversations(session.page, { debug: DEBUG });
  console.log(`   ${all.length} conversation(s):`);
  for (const c of all) {
    const tag = c.hasStreak ? `  [streak: ${c.status}]` : '';
    console.log(`   • ${show(c.name)}${tag}`);
  }
  console.log('\n🥔 put your streak friends in auth/names.json (local) or the STREAK_NAMES secret (cloud).');
}

/** Name mode: send 🔥 to the configured display names. The reliable path. */
async function runList(session) {
  const names = getNames();
  if (names.length === 0) {
    console.log('   no names configured. Run `npm run names`, then put them in auth/names.json or STREAK_NAMES.');
    return;
  }
  console.log(`   targets: ${names.length} name(s)\n`);

  const { sent, failed, notFound, skippedLost } = await sendToNames(
    session.page,
    names,
    DEFAULT_MESSAGE,
    {
      debug: DEBUG,
      dryRun: DRY_RUN,
      skipLost: SKIP_LOST,
      onEvent: (e) => {
        const verb = {
          sent: `sent "${DEFAULT_MESSAGE}"`,
          'would-send': `would send "${DEFAULT_MESSAGE}"`,
          'skip-lost': 'skipped (streak already lost)',
          'not-found': 'NOT FOUND in chat list',
          failed: `FAILED: ${e.error}`,
        }[e.kind];
        console.log(`   • ${show(e.name)} → ${verb}`);
      },
    },
  );

  console.log(
    `\n🥔 done — ${sent.length} ${DRY_RUN ? 'would send' : 'sent'}, ` +
      `${skippedLost.length} lost-skipped, ${failed.length} failed, ${notFound.length} not found`,
  );
  if (failed.length) process.exitCode = 1;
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
