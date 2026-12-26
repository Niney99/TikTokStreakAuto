// src/stateTrim.js
//
// Node 20+, ESM. Keeps a Playwright storageState small enough for a 64KB
// GitHub secret by dropping bulky localStorage entries (TikTok's i18n/feed
// caches). All cookies and all small entries (security/device/AB tokens) stay.
//
// Used both by the one-shot trimmer (scripts/trimState.mjs) and by every
// refreshState() save, so the session file can never re-bloat.

import { readFileSync, writeFileSync } from 'node:fs';

/** Drop localStorage entries whose name+value exceeds `max` bytes. Pure. */
export function trimStateObject(state, max = 4096) {
  const origins = (state.origins || []).map((o) => ({
    ...o,
    localStorage: (o.localStorage || []).filter(
      (e) => (e.name?.length || 0) + (e.value?.length || 0) <= max,
    ),
  }));
  return { cookies: state.cookies || [], origins };
}

/** Read a state file, trim it, write it back compact. Returns new byte size. */
export function trimStateFile(path, max = 4096) {
  const state = JSON.parse(readFileSync(path, 'utf8'));
  const slim = JSON.stringify(trimStateObject(state, max));
  writeFileSync(path, slim);
  return Buffer.byteLength(slim, 'utf8');
}
