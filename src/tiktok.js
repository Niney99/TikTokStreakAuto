// src/tiktok.js
//
// Node 20+, ESM. Core browser-automation layer.
//
// Responsibility: given a logged-in Playwright context, open a DM thread with
// a handle and send a message. Nothing here reads config or decides policy —
// that lives in sendStreaks.js. This file is just "drive the browser".
//
// *Playwright gotcha:* TikTok's web DOM is obfuscated and changes often, so we
// NEVER rely on a single selector. Every lookup tries a list of candidates and
// takes the first that attaches. When all candidates miss, we throw a labelled
// error and (in debug mode) dump a screenshot + HTML so selectors can be fixed
// without guessing.

import { chromium } from 'playwright';
import { writeFile } from 'node:fs/promises';
import { STATE_PATH, settings } from './config.js';
import { trimStateFile } from './stateTrim.js';

const SELECTORS = {
  // The composer textbox inside an open conversation.
  messageInput: [
    'div[contenteditable="true"][data-e2e="message-input-area"]',
    'div[data-e2e="message-input-area"] [contenteditable="true"]',
    'div[contenteditable="true"][role="textbox"]',
    'textarea[data-e2e="message-input"]',
  ],
  // The send button next to the composer.
  sendButton: [
    'div[data-e2e="message-send"]',
    'button[data-e2e="message-send"]',
    'svg[data-e2e="message-send-icon"]',
  ],
  // Evidence we are logged in: the DM list / inbox shell.
  loggedInMarker: [
    'div[data-e2e="chat-list"]',
    'div[data-e2e="inbox-list"]',
    '[data-e2e="message-list"]',
  ],
  // Evidence we are logged OUT: the header "Log in" button or a login modal/wall.
  // These are far more stable than trying to name the inbox's internal DOM.
  loggedOutMarker: [
    '[data-e2e="top-login-button"]',
    '[data-e2e="login-modal"]',
    '#loginContainer',
    'div[id="login-modal"]',
    'div[class*="LoginModal"]',
  ],
  // Calibrated from a real logged-in /messages dump (Dec 2026).
  dmList: '[data-e2e="dm-new-conversation-list"]',
  conversationItem: '[data-e2e="dm-new-conversation-item"]',
  nickname: '[data-e2e="dm-new-conversation-nickname"]',
};

// TikTok shows "<n>-day Streak ..." in a conversation's preview when the streak
// is noteworthy (at risk / restored / lost). That word is our detection signal —
// there is NO 🔥 emoji in the DOM. States we classify out of the preview text:
export const STREAK_RE = /\bstreak\b/i;

/**
 * Launch a browser and restore the bottled login session.
 * @param {{debug?: boolean}} [opts]
 */
export async function openSession({ debug = false } = {}) {
  const browser = await chromium.launch({
    headless: settings.headless,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const context = await browser.newContext({
    storageState: STATE_PATH,
    viewport: { width: 1280, height: 900 },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
      '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    locale: 'en-US',
  });
  context.setDefaultTimeout(settings.navTimeoutMs);
  const page = await context.newPage();

  return {
    page,
    context,
    async refreshState() {
      // Persist any rotated cookies/tokens so the session lives longer, then
      // trim the bulky caches back out so the file never re-bloats past 64KB.
      await context.storageState({ path: STATE_PATH });
      try {
        trimStateFile(STATE_PATH);
      } catch {
        /* non-fatal: keep the untrimmed state rather than lose the session */
      }
    },
    async close() {
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
    },
    debug,
  };
}

/**
 * Confirm the restored session is actually authenticated.
 *
 * We decide by looking for a login WALL (redirect to /login, or a visible
 * "Log in" button / modal), NOT by trying to guess the inbox's internal DOM —
 * that markup is obfuscated and changes constantly, so requiring it produced
 * false "expired" errors on perfectly good sessions. No wall = logged in.
 *
 * @param {import('playwright').Page} page
 * @param {{debug?: boolean}} [opts]
 */
export async function assertLoggedIn(page, { debug = false } = {}) {
  await page.goto(`${settings.baseUrl}/messages`, { waitUntil: 'domcontentloaded' });
  // TikTok is a single-page app — give it a moment to redirect or paint a wall.
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(2500);

  // 1) Bounced to a login URL → definitely logged out.
  if (/[/?#=]login\b/i.test(page.url())) {
    if (debug) await dumpDebug(page, 'login-check');
    throw new SessionExpiredError(
      'TikTok redirected to login — session expired. Re-run `npm run login`.',
    );
  }

  // 2) A login button / modal is on the page → logged out.
  const wall = await firstPresent(page, SELECTORS.loggedOutMarker);
  const textWall = await page
    .getByText(/^log in$/i)
    .first()
    .isVisible()
    .catch(() => false);
  if (wall || textWall) {
    if (debug) await dumpDebug(page, 'login-check');
    throw new SessionExpiredError(
      'TikTok is showing a login wall — session expired. Re-run `npm run login`.',
    );
  }

  // 3) No redirect, no wall → we're in.
  if (debug) await dumpDebug(page, 'login-check-ok');
}

/** First non-empty line of a row's text = fallback display name. */
function rowLabel(text, fallback) {
  const line = (text || '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)[0];
  return line || fallback;
}

/** Classify a conversation's streak state from its preview text. */
function streakState(text) {
  if (/\brestored\b/i.test(text)) return 'active';
  if (/\blost\b/i.test(text)) return 'lost';
  return 'at-risk';
}

/** Minimal escape so a conversation id is safe inside an attribute selector. */
function cssEscape(v) {
  return String(v).replace(/["\\]/g, '\\$&');
}

/**
 * Scroll the virtualized DM list and collect EVERY conversation (de-duped by
 * stable conversation id). Sends nothing.
 *
 * The list is react-virtuoso: only visible rows exist in the DOM, so we scroll
 * the real scroll container (JS scrollTop — a fake mouse wheel does NOT move it
 * in headless Chromium) and re-read until we hit the bottom and the id set
 * stops growing.
 *
 * @param {import('playwright').Page} page
 * @param {{debug?: boolean}} [opts]
 * @returns {Promise<{convId:string,name:string,text:string,status:string,hasStreak:boolean}[]>}
 */
export async function collectConversations(page, { debug = false } = {}) {
  await gotoInbox(page);
  const list = page.locator(SELECTORS.dmList);
  if ((await list.count().catch(() => 0)) === 0) {
    if (debug) await dumpDebug(page, 'no-rows');
    throw new SelectorError(
      'DM conversation list not found. Re-run with --debug and check auth/debug-no-rows.html, ' +
        'then update SELECTORS.dmList / conversationItem in src/tiktok.js.',
    );
  }
  await scrollListToTop(page);

  const byId = new Map();
  const seen = new Set();
  let stablePasses = 0;

  for (let pass = 0; pass < 80 && stablePasses < 2; pass++) {
    const rows = await page
      .$$eval(SELECTORS.conversationItem, (els) =>
        els.map((el) => ({
          convId:
            el.getAttribute('data-conv-id') || el.getAttribute('data-conversation-id') || '',
          text: (el.innerText || '').replace(/\s+/g, ' ').trim(),
          name: (
            el.querySelector('[data-e2e="dm-new-conversation-nickname"]')?.innerText || ''
          )
            .replace(/\s+/g, ' ')
            .trim(),
        })),
      )
      .catch(() => []);

    const before = seen.size;
    for (const r of rows) {
      if (!r.convId) continue;
      seen.add(r.convId);
      if (!byId.has(r.convId)) {
        byId.set(r.convId, {
          convId: r.convId,
          name: r.name || rowLabel(r.text, r.convId),
          text: r.text,
          status: streakState(r.text),
          hasStreak: STREAK_RE.test(r.text),
        });
      }
    }
    const { atBottom } = await scrollListStep(page);
    stablePasses = seen.size === before && atBottom ? stablePasses + 1 : 0;
    await page.waitForTimeout(350);
  }

  if (debug) await dumpDebug(page, 'detect');
  return [...byId.values()];
}

/** Only the conversations whose list preview currently shows streak text. */
export async function collectStreaks(page, opts) {
  return (await collectConversations(page, opts)).filter((c) => c.hasStreak);
}

/**
 * Send `message` to each conversation whose display name matches one of `names`
 * (case-insensitive; exact match preferred, else contains). Reliable because we
 * match the exact text shown in your chat list — no username/deep-link guessing.
 *
 * @param {import('playwright').Page} page
 * @param {string[]} names
 * @param {string} message
 * @param {{debug?: boolean, dryRun?: boolean}} [opts]
 */
export async function sendToNames(
  page,
  names,
  message,
  { debug = false, dryRun = false, skipLost = false, onEvent = () => {} } = {},
) {
  const all = await collectConversations(page, { debug });
  const want = names.map((n) => n.trim().toLowerCase()).filter(Boolean);
  const sent = [];
  const failed = [];
  const notFound = [];
  const skippedLost = [];

  for (const n of want) {
    const match =
      all.find((c) => c.name.trim().toLowerCase() === n) ||
      all.find((c) => c.name.trim().toLowerCase().includes(n));
    if (!match) {
      notFound.push(n);
      onEvent({ kind: 'not-found', name: n });
      continue;
    }
    if (skipLost && match.hasStreak && match.status === 'lost') {
      skippedLost.push(match.name);
      onEvent({ kind: 'skip-lost', name: match.name });
      continue;
    }
    if (dryRun) {
      sent.push(match.name);
      onEvent({ kind: 'would-send', name: match.name });
      continue;
    }
    try {
      const row = await scrollRowIntoView(page, match.convId);
      if (!row) throw new SelectorError('row not found while scrolling the list');
      await row.click();
      await sendInOpenThread(page, message, { debug, label: match.name });
      sent.push(match.name);
      onEvent({ kind: 'sent', name: match.name });
    } catch (err) {
      failed.push({ label: match.name, error: err.message });
      onEvent({ kind: 'failed', name: match.name, error: err.message });
    }
    await page.waitForTimeout(
      settings.perTargetDelayMs + Math.floor(Math.random() * settings.jitterMs),
    );
  }
  return { sent, failed, notFound, skippedLost };
}

/**
 * Find every streak conversation and send `message` to each.
 *
 * Rows are identified by their STABLE data-conv-id, so sending (which reorders
 * the list) never makes us lose our place or double-send. For each id we scroll
 * it back into the virtualized viewport, click it, and send in the side pane.
 *
 * @param {import('playwright').Page} page
 * @param {string} message
 * @param {{debug?: boolean, max?: number, skipLost?: boolean}} [opts]
 * @returns {Promise<{sent: string[], failed: {label: string, error: string}[]}>}
 */
export async function sendToAllStreaks(
  page,
  message,
  { debug = false, max = 200, skipLost = false } = {},
) {
  const targets = (await collectStreaks(page, { debug })).slice(0, max);
  const sent = [];
  const failed = [];

  if (targets.length === 0) return { sent, failed };
  console.log(`   found ${targets.length} streak conversation(s)\n`);

  for (const t of targets) {
    const label = `${t.name} (${t.status})`;
    if (skipLost && t.status === 'lost') {
      console.log(`   • ${label} → skipped (already lost)`);
      continue;
    }
    try {
      const row = await scrollRowIntoView(page, t.convId);
      if (!row) throw new SelectorError('row scrolled out of the virtual list; not found');
      await row.click();
      await sendInOpenThread(page, message, { debug, label });
      sent.push(label);
      console.log(`   • ${label} → sent "${message}"`);
    } catch (err) {
      failed.push({ label, error: err.message });
      console.error(`   • ${label} → FAILED: ${err.message}`);
    }
    await page.waitForTimeout(
      settings.perTargetDelayMs + Math.floor(Math.random() * settings.jitterMs),
    );
  }

  return { sent, failed };
}

/** Scroll the virtual list from the top until the row with convId is mounted. */
async function scrollRowIntoView(page, convId) {
  const sel = `[data-conv-id="${cssEscape(convId)}"], [data-conversation-id="${cssEscape(convId)}"]`;
  await scrollListToTop(page);
  for (let pass = 0; pass < 100; pass++) {
    const row = page.locator(sel).first();
    if ((await row.count().catch(() => 0)) > 0) {
      await row.scrollIntoViewIfNeeded().catch(() => {});
      return row;
    }
    const { atBottom } = await scrollListStep(page);
    await page.waitForTimeout(250);
    if (atBottom) {
      // one last check after the final mount
      const row2 = page.locator(sel).first();
      if ((await row2.count().catch(() => 0)) > 0) {
        await row2.scrollIntoViewIfNeeded().catch(() => {});
        return row2;
      }
      return null;
    }
  }
  return null;
}

/** Reset the DM list's internal scroll container to the top. */
async function scrollListToTop(page) {
  await page
    .evaluate((listSel) => {
      const el = findScrollable(listSel);
      if (el) el.scrollTop = 0;

      function findScrollable(sel) {
        const list = document.querySelector(sel);
        if (!list) return null;
        const nodes = [list, ...list.querySelectorAll('*')];
        return (
          nodes.find((n) => {
            const s = getComputedStyle(n);
            return /(auto|scroll)/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 4;
          }) || list
        );
      }
    }, SELECTORS.dmList)
    .catch(() => {});
  await page.waitForTimeout(300);
}

/** Scroll the DM list down one viewport. Returns whether the bottom was reached. */
async function scrollListStep(page) {
  return (
    (await page
      .evaluate((listSel) => {
        const list = document.querySelector(listSel);
        if (!list) return { atBottom: true };
        const nodes = [list, ...list.querySelectorAll('*')];
        const el =
          nodes.find((n) => {
            const s = getComputedStyle(n);
            return /(auto|scroll)/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 4;
          }) || list;
        const before = el.scrollTop;
        el.scrollTop = Math.min(el.scrollTop + Math.max(200, el.clientHeight * 0.8), el.scrollHeight);
        // atBottom when we couldn't advance (clamped) and we're within a row of the end
        const stuck = el.scrollTop <= before + 1;
        const nearEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
        return { atBottom: stuck || nearEnd };
      }, SELECTORS.dmList)
      .catch(() => ({ atBottom: true }))) || { atBottom: true }
  );
}

/** Type + send into whatever thread is currently open in the side pane. */
async function sendInOpenThread(page, message, { debug = false, label = 'thread' } = {}) {
  let input;
  try {
    input = await firstVisible(page, SELECTORS.messageInput, { timeout: settings.navTimeoutMs });
  } catch {
    if (debug) await dumpDebug(page, `no-input-${label}`);
    throw new SelectorError('message box did not appear after opening the thread');
  }
  await input.click();
  await input.type(message, { delay: 55 });
  const clicked = await clickFirst(page, SELECTORS.sendButton);
  if (!clicked) await input.press('Enter');
  // Wait for the composer to clear — our signal the send went through.
  await page
    .waitForFunction(
      (sel) => {
        const el = document.querySelector(sel);
        return el && (el.textContent ?? '').trim() === '' && (el.value ?? '') === '';
      },
      SELECTORS.messageInput[0],
      { timeout: 10000 },
    )
    .catch(() => {});
}

/** Navigate to the inbox and let the SPA settle. */
async function gotoInbox(page) {
  await page.goto(`${settings.baseUrl}/messages`, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(2500);
}

/**
 * Send one message to one handle. Opens the thread via the direct messages URL,
 * types the text, and clicks send.
 *
 * @param {import('playwright').Page} page
 * @param {string} handle  normalized @username (no @)
 * @param {string} message
 * @param {{debug?: boolean}} [opts]
 * @returns {Promise<void>}
 */
export async function sendMessageTo(page, handle, message, { debug = false } = {}) {
  // TikTok supports deep-linking a DM thread by handle. If the thread doesn't
  // exist yet this opens a fresh composer with that user.
  const url = `${settings.baseUrl}/messages?u=${encodeURIComponent(handle)}`;
  await page.goto(url, { waitUntil: 'domcontentloaded' });

  let input;
  try {
    input = await firstVisible(page, SELECTORS.messageInput, { timeout: settings.navTimeoutMs });
  } catch (err) {
    if (debug) await dumpDebug(page, `no-input-${handle}`);
    throw new SelectorError(
      `Could not find the message box for @${handle}. The thread may not exist, ` +
        `or TikTok changed its DOM. ${debug ? 'Debug artifacts written.' : 'Run with --debug.'}`,
    );
  }

  await input.click();
  // Type like a tired soldier, not a bot: human-ish cadence.
  await input.type(message, { delay: 55 });

  const sent = await clickFirst(page, SELECTORS.sendButton);
  if (!sent) {
    // Fallback: Enter often submits the composer when the button is hidden.
    await input.press('Enter');
  }

  // Confirm the composer cleared — our best signal the send actually went out.
  await page
    .waitForFunction(
      (sel) => {
        const el = document.querySelector(sel);
        return el && (el.textContent ?? '').trim() === '' && (el.value ?? '') === '';
      },
      SELECTORS.messageInput[0],
      { timeout: 10000 },
    )
    .catch(() => {
      if (debug) return dumpDebug(page, `unconfirmed-${handle}`);
    });
}

// ── selector helpers ────────────────────────────────────────────────────────

/** Resolve when any candidate selector attaches; reject if none do before timeout. */
function raceSelectors(page, candidates, { timeout = 8000 } = {}) {
  return Promise.any(
    candidates.map((sel) => page.waitForSelector(sel, { state: 'attached', timeout })),
  );
}

/** Return the first candidate selector currently present in the DOM, or null. Never throws. */
async function firstPresent(page, candidates) {
  for (const sel of candidates) {
    const el = await page.$(sel).catch(() => null);
    if (el) return sel;
  }
  return null;
}

/** Return the first candidate that becomes visible, or throw. */
async function firstVisible(page, candidates, { timeout = 8000 } = {}) {
  const handle = await Promise.any(
    candidates.map((sel) => page.waitForSelector(sel, { state: 'visible', timeout })),
  );
  return handle;
}

/** Click the first clickable candidate. Returns true if one was clicked. */
async function clickFirst(page, candidates) {
  for (const sel of candidates) {
    const el = await page.$(sel);
    if (el) {
      await el.click().catch(() => {});
      return true;
    }
  }
  return false;
}

/** Dump a screenshot + HTML for post-mortem selector fixing. */
async function dumpDebug(page, label) {
  const safe = label.replace(/[^a-z0-9_-]/gi, '_');
  const shot = `auth/debug-${safe}.png`;
  const html = `auth/debug-${safe}.html`;
  await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
  await writeFile(html, await page.content().catch(() => ''), 'utf8').catch(() => {});
  console.error(`  [debug] wrote ${shot} and ${html}`);
}

export class SessionExpiredError extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'SessionExpiredError';
    this.code = 'SESSION_EXPIRED';
  }
}
export class SelectorError extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'SelectorError';
    this.code = 'SELECTOR_MISS';
  }
}
