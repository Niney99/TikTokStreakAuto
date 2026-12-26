// src/config.js
//
// Node 20+, ESM. The one file you actually edit.
//
// Everything here can be overridden by environment variables so the GitHub
// Actions robot can be configured through repo secrets/variables without
// touching code. Local runs fall back to the defaults below.

import { readFileSync } from 'node:fs';

/**
 * @typedef {Object} StreakTarget
 * @property {string} handle   TikTok @username of the person you share a streak with (no leading @ needed).
 * @property {string} [message] Per-person override. Falls back to DEFAULT_MESSAGE.
 */

/** Default streak message fired to everyone who has no per-person override. */
export const DEFAULT_MESSAGE = process.env.STREAK_MESSAGE?.trim() || '🔥';

/**
 * Who to keep streaks with.
 *
 * Two ways to fill this:
 *   1. Edit the array below directly (easiest for local use).
 *   2. Set the STREAK_TARGETS env var to a JSON string (best for GitHub secrets),
 *      e.g.  STREAK_TARGETS='[{"handle":"bestie","message":"🔥🔥"},{"handle":"mom"}]'
 *
 * The env var, when present, fully replaces the array below.
 *
 * @type {StreakTarget[]}
 */
const DEFAULT_TARGETS = [
  { handle: 'friend_one' },
  { handle: 'friend_two', message: '🔥 keeping it alive' },
];

/** @returns {StreakTarget[]} */
export function getTargets() {
  const raw = process.env.STREAK_TARGETS?.trim();
  if (!raw) return normalize(DEFAULT_TARGETS);

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`STREAK_TARGETS is not valid JSON: ${err.message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error('STREAK_TARGETS must be a JSON array of {handle, message?}.');
  }
  return normalize(parsed);
}

/** @param {StreakTarget[]} targets */
function normalize(targets) {
  const seen = new Set();
  const out = [];
  for (const t of targets) {
    if (!t || typeof t.handle !== 'string' || !t.handle.trim()) {
      throw new Error(`Every target needs a non-empty "handle": ${JSON.stringify(t)}`);
    }
    const handle = t.handle.trim().replace(/^@/, '').toLowerCase();
    if (seen.has(handle)) continue; // dedupe, first wins
    seen.add(handle);
    out.push({ handle, message: (t.message ?? DEFAULT_MESSAGE).toString() });
  }
  if (out.length === 0) throw new Error('No streak targets configured.');
  return out;
}

/**
 * 'auto'  → scan the inbox and send to EVERY conversation with a streak badge.
 *           (default — what you want: no list to maintain.)
 * 'list'  → only message the explicit getTargets() handles above.
 */
export const STREAK_MODE = (process.env.STREAK_MODE?.trim() || 'auto').toLowerCase();

/** Skip conversations whose streak is already lost (default true). Set STREAK_SKIP_LOST=false to also hit them. */
export const SKIP_LOST = process.env.STREAK_SKIP_LOST !== 'false';

// Your streak friends live OFF the repo for privacy (the repo is public):
//   • cloud: STREAK_NAMES secret — a JSON array, e.g. ["sahar","Lior"]
//   • local: a gitignored file, default auth/names.json (same JSON array)
// Never hardcoded here, never committed, masked in cloud logs.
const NAMES_FILE = process.env.STREAK_NAMES_FILE?.trim() || 'auth/names.json';

function parseNames(text, source) {
  let arr;
  try {
    arr = JSON.parse(text);
  } catch (err) {
    throw new Error(`${source} must be a JSON array of names: ${err.message}`);
  }
  if (!Array.isArray(arr)) throw new Error(`${source} must be a JSON array of names.`);
  return arr.map(String).map((s) => s.trim()).filter(Boolean);
}

/** @returns {string[]} */
export function getNames() {
  const raw = process.env.STREAK_NAMES?.trim();
  if (raw) return parseNames(raw, 'STREAK_NAMES');
  try {
    return parseNames(readFileSync(NAMES_FILE, 'utf8'), NAMES_FILE);
  } catch (err) {
    if (err.code === 'ENOENT') return []; // no names configured yet
    throw err;
  }
}

/** Where the bottled login session lives. Overridable for CI. */
export const STATE_PATH = process.env.TIKTOK_STATE_PATH?.trim() || 'auth/state.json';

/** Behaviour knobs — sane defaults, all env-overridable. */
export const settings = {
  headless: process.env.HEADLESS !== 'false', // default true; `HEADLESS=false` to watch it
  // TikTok logs out sessions that look robotic. We move slowly and jitter.
  perTargetDelayMs: int(process.env.STREAK_DELAY_MS, 4000),
  jitterMs: int(process.env.STREAK_JITTER_MS, 3500),
  navTimeoutMs: int(process.env.STREAK_NAV_TIMEOUT_MS, 45000),
  // Skip a target if you already messaged them within this window (anti double-send).
  skipIfMessagedWithinMs: int(process.env.STREAK_SKIP_WINDOW_MS, 0), // 0 = always send
  baseUrl: 'https://www.tiktok.com',
};

function int(v, fallback) {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
}
