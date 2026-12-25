// src/apiSession.js
//
// Node 20+, ESM. Turns the bottled browser login (auth/state.json) into the raw
// pieces an HTTP client needs: a Cookie header, the logged-in user id, and the
// anti-bot tokens TikTok stashes in cookies (msToken, ttwid, tt_csrf_token).
//
// We REUSE the Playwright storageState you already created with `npm run login`,
// so there's no second login step. storageState shape:
//   { cookies: [{ name, value, domain, path, ... }], origins: [...] }
//
// Nothing here hits the network — it's pure parsing, so it's fully testable.

import { readFile } from 'node:fs/promises';
import { STATE_PATH } from './config.js';

/**
 * @typedef {Object} ApiSession
 * @property {string} cookieHeader  Ready-to-send `Cookie:` header value.
 * @property {Map<string,string>} cookies  name → value.
 * @property {string|undefined} msToken     anti-bot token (also needed as a query param).
 * @property {string|undefined} csrfToken   tt_csrf_token (sent as x-tt-csrf header on POSTs).
 * @property {string|undefined} userId      your numeric TikTok user id (from sessionid-adjacent cookies).
 * @property {string} userAgent  the UA to send with every request.
 */

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Load and parse the bottled session.
 * @param {{ statePath?: string }} [opts]
 * @returns {Promise<ApiSession>}
 */
export async function loadApiSession({ statePath = STATE_PATH } = {}) {
  let raw;
  try {
    raw = await readFile(statePath, 'utf8');
  } catch {
    throw new Error(
      `No session at "${statePath}". Run \`npm run login\` once to create it.`,
    );
  }

  let state;
  try {
    state = JSON.parse(raw);
  } catch (err) {
    throw new Error(`"${statePath}" is not valid JSON: ${err.message}`);
  }

  const list = Array.isArray(state.cookies) ? state.cookies : [];
  // Keep only TikTok cookies (ignore any stray third-party ones).
  const tiktok = list.filter((c) => /tiktok\.com$/i.test(String(c.domain || '').replace(/^\./, '')));
  if (tiktok.length === 0) {
    throw new Error(
      'No tiktok.com cookies found in the session file. Re-run `npm run login` and make sure you reach your inbox.',
    );
  }

  const cookies = new Map();
  for (const c of tiktok) {
    // Last write wins; TikTok sometimes stores a cookie per subdomain.
    cookies.set(c.name, c.value);
  }

  const sessionid = cookies.get('sessionid') || cookies.get('sessionid_ss');
  if (!sessionid) {
    throw new Error(
      'Session cookie (sessionid) missing — you are not logged in. Re-run `npm run login`.',
    );
  }

  const cookieHeader = [...cookies.entries()]
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

  return {
    cookieHeader,
    cookies,
    msToken: cookies.get('msToken'),
    csrfToken: cookies.get('tt_csrf_token'),
    userId: cookies.get('uid_tt') || cookies.get('uid_tt_ss') || undefined,
    userAgent: DEFAULT_UA,
  };
}

/** Diagnostic that NEVER prints secret values — only names/presence. Safe to log. */
export function describeSession(session) {
  const important = ['sessionid', 'sessionid_ss', 'msToken', 'ttwid', 'tt_csrf_token', 'uid_tt'];
  return {
    cookieCount: session.cookies.size,
    hasSessionId: session.cookies.has('sessionid') || session.cookies.has('sessionid_ss'),
    present: important.filter((n) => session.cookies.has(n)),
    missing: important.filter((n) => !session.cookies.has(n)),
  };
}
