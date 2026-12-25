// scripts/waitWindow.mjs
//
// Node 20+, ESM. Sleeps until a RANDOM time inside a daily local-time window,
// then exits 0 so the next step (the send) runs.
//
// Why this exists: GitHub Actions cron is UTC-only and can't randomize. We fire
// the job early in UTC, then this script figures out the real time in your
// timezone and waits to a random point between WINDOW_START and WINDOW_END.
// It works purely in "minutes since local midnight" deltas, so Israeli daylight
// saving (which flips overnight, far from the 8–11 window) never breaks it.
//
// Env:
//   WINDOW_TZ     IANA timezone (default Asia/Jerusalem)
//   WINDOW_START  earliest hour, 0–23 (default 8)
//   WINDOW_END    latest hour,   0–23 (default 11)
//   SKIP_WAIT     "true" → run immediately (for manual test runs)

const tz = process.env.WINDOW_TZ || 'Asia/Jerusalem';
const startH = num(process.env.WINDOW_START, 8);
const endH = num(process.env.WINDOW_END, 11);

if (process.env.SKIP_WAIT === 'true') {
  console.log('⏩ SKIP_WAIT=true — running immediately.');
  process.exit(0);
}

const nowMin = localMinutes(tz);
const startMin = startH * 60;
const endMin = endH * 60;

let targetMin;
if (nowMin > endMin) {
  // Woke up past the window (rare / clock drift) — just go now.
  targetMin = nowMin;
} else {
  const from = Math.max(nowMin, startMin);
  targetMin = from + Math.floor(Math.random() * Math.max(1, endMin - from));
}

const sleepMs = Math.max(0, (targetMin - nowMin) * 60_000);
console.log(
  `🕗 ${tz}: now ${fmt(nowMin)}, window ${fmt(startMin)}–${fmt(endMin)}, ` +
    `firing at ${fmt(targetMin)} (sleeping ${Math.round(sleepMs / 60000)} min).`,
);

await new Promise((r) => setTimeout(r, sleepMs));
console.log('⏰ window reached — go.');

/** Current time in `tz` expressed as minutes since local midnight. */
function localMinutes(timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const get = (t) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  let h = get('hour');
  if (h === 24) h = 0; // some ICU builds emit "24" at midnight
  return h * 60 + get('minute') + get('second') / 60;
}

function fmt(min) {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function num(v, d) {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) && n >= 0 && n <= 23 ? n : d;
}
