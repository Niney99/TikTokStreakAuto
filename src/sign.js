// src/sign.js
//
// Node 20+, ESM. Request parameter + signing layer.
//
// TikTok's web endpoints expect a pile of "who am I" query params plus two
// anti-bot values:
//   • msToken   — we already have it from your cookies (passed straight through).
//   • X-Bogus / _signature — derived from the final query string + UA.
//
// HONEST STATUS: X-Bogus is an obfuscated, frequently-rotated signature. A hand-
// rolled version is a liability (looks authoritative, silently wrong). So this
// module is built so the signer is PLUGGABLE: by default we send unsigned
// (cookies + msToken only) and let the probe tell us empirically whether TikTok
// accepts that. If it doesn't, we drop a maintained signer into `setXBogusSigner`
// WITHOUT touching the client. No fake crypto shipped.

/** Standard web-client params TikTok attaches to almost every XHR. */
export function baseParams(session) {
  return {
    aid: '1988', // TikTok web app id
    app_language: 'en',
    app_name: 'tiktok_web',
    browser_language: 'en-US',
    browser_name: 'Mozilla',
    browser_platform: 'Win32',
    browser_version: '5.0 (Windows)',
    channel: 'tiktok_web',
    cookie_enabled: 'true',
    device_platform: 'web_pc',
    focus_state: 'true',
    from_page: 'user',
    is_fullscreen: 'false',
    os: 'windows',
    priority_region: '',
    region: 'US',
    screen_height: '900',
    screen_width: '1280',
    webcast_language: 'en',
    ...(session?.msToken ? { msToken: session.msToken } : {}),
  };
}

// Pluggable signer. Default = identity (no X-Bogus). Swap in a real one later.
let xbogusSigner = null;

/**
 * Install a signer: (queryString, userAgent) => xBogusString.
 * @param {(qs: string, ua: string) => string} fn
 */
export function setXBogusSigner(fn) {
  xbogusSigner = typeof fn === 'function' ? fn : null;
}

/**
 * Build a full URL with base params (+ caller params) and, if a signer is
 * installed, an X-Bogus query value.
 * @param {string} base  e.g. 'https://www.tiktok.com/api/im/conversation/list/'
 * @param {object} params
 * @param {import('./apiSession.js').ApiSession} session
 */
export function buildUrl(base, params, session) {
  const all = { ...baseParams(session), ...params };
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(all)) {
    if (v !== undefined && v !== null) usp.append(k, String(v));
  }
  let qs = usp.toString();
  if (xbogusSigner) {
    const xb = xbogusSigner(qs, session.userAgent);
    if (xb) qs += `&X-Bogus=${encodeURIComponent(xb)}`;
  }
  return `${base}?${qs}`;
}

export function hasSigner() {
  return xbogusSigner !== null;
}
