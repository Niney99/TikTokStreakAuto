// scripts/trimState.mjs
//
// Node 20+, ESM. Shrinks auth/state.json so it fits in a 64KB GitHub secret.
//
// TikTok's localStorage is mostly huge regenerate-on-load caches (i18n strings,
// feed cache, push-notification blobs). Those aren't auth. We keep every cookie
// and every SMALL localStorage entry (security/device/AB tokens are all <1KB)
// and drop any entry whose value exceeds the size threshold.
//
//   node scripts/trimState.mjs            # auth/state.json → auth/state.slim.json
//   MAX_LS_BYTES=4096 node scripts/trimState.mjs

import { readFileSync, writeFileSync } from 'node:fs';

const SRC = process.argv[2] || 'auth/state.json';
const OUT = process.argv[3] || 'auth/state.slim.json';
const MAX = Number.parseInt(process.env.MAX_LS_BYTES ?? '4096', 10);

const state = JSON.parse(readFileSync(SRC, 'utf8'));
let kept = 0;
let dropped = 0;
let droppedBytes = 0;

const origins = (state.origins || []).map((o) => {
  const ls = o.localStorage || [];
  const slim = ls.filter((e) => {
    const bytes = (e.name?.length || 0) + (e.value?.length || 0);
    if (bytes > MAX) {
      dropped++;
      droppedBytes += bytes;
      return false;
    }
    kept++;
    return true;
  });
  return { ...o, localStorage: slim };
});

const slim = { cookies: state.cookies, origins };
writeFileSync(OUT, JSON.stringify(slim));

const size = Buffer.byteLength(JSON.stringify(slim), 'utf8');
console.log(`🥔 trimmed session written → ${OUT}`);
console.log(`   cookies kept: ${state.cookies.length}`);
console.log(`   localStorage: kept ${kept}, dropped ${dropped} big caches (${Math.round(droppedBytes / 1024)} KB)`);
console.log(`   final size: ${size} bytes ${size < 64000 ? '✅ fits a GitHub secret' : '❌ still too big — lower MAX_LS_BYTES'}`);
