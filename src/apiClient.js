// src/apiClient.js
//
// Node 20+, ESM. The raw-HTTP TikTok client. Uses global fetch (Node 18+),
// your bottled cookies, and the param/signing layer in sign.js.
//
// Endpoint paths marked [CALIBRATE] are best-known web paths that must be
// confirmed against a real response via `npm run probe` before we trust the
// send path. We do not guess our way into firing blind messages.

import { buildUrl, hasSigner } from './sign.js';
import { settings } from './config.js';

const ORIGIN = 'https://www.tiktok.com';

/** @param {import('./apiSession.js').ApiSession} session */
export function createClient(session) {
  const commonHeaders = {
    'User-Agent': session.userAgent,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    Cookie: session.cookieHeader,
    Referer: `${ORIGIN}/messages`,
    Origin: ORIGIN,
  };

  async function request(method, base, { params = {}, body = null } = {}) {
    const url = buildUrl(base, params, session);
    const headers = { ...commonHeaders };
    if (method === 'POST') {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      if (session.csrfToken) headers['x-tt-csrf-token'] = session.csrfToken;
    }
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), settings.navTimeoutMs);
    let res;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: body ? new URLSearchParams(body).toString() : undefined,
        signal: controller.signal,
        redirect: 'manual',
      });
    } finally {
      clearTimeout(t);
    }
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* non-JSON (often an HTML login/redirect wall) */
    }
    return { status: res.status, ok: res.ok, url, json, text };
  }

  return {
    hasSigner: hasSigner(),

    /** Lightweight connectivity/auth check — proves cookies work over raw HTTP. */
    accountInfo() {
      // [CALIBRATE] stable authed endpoint; returns your account if logged in.
      return request('GET', `${ORIGIN}/passport/web/account/info/`);
    },

    /** List conversations (we read the streak flag from here). */
    conversationList() {
      // [CALIBRATE] web IM inbox list.
      return request('GET', `${ORIGIN}/api/im/conversation/list/`, {
        params: { count: '50', con_type: '0' },
      });
    },

    /**
     * Send a text message to a conversation.
     * @param {{ conversationId: string, text: string }} args
     */
    sendMessage({ conversationId, text }) {
      // [CALIBRATE] web IM send endpoint + body fields.
      return request('POST', `${ORIGIN}/api/im/message/send/`, {
        params: { conversation_id: conversationId },
        body: { conversation_id: conversationId, content: text, message_type: '7' },
      });
    },

    request, // escape hatch for the probe to hit arbitrary endpoints
  };
}
