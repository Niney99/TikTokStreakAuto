// src/probe.js
//
// Node 20+, ESM. Ground-truth tool. Fires real authenticated requests with your
// bottled cookies and shows exactly what TikTok returns, so we calibrate the
// send path on reality instead of guesses.
//
//   npm run probe          # account info + conversation list
//   npm run probe -- url https://www.tiktok.com/api/...   # hit any endpoint
//
// Prints status + a trimmed body. Reveals: do raw cookies work? is X-Bogus
// required (403 / "verify" codes)? what is the real conversation/streak shape?

import { loadApiSession, describeSession } from './apiSession.js';
import { createClient } from './apiClient.js';

const argv = process.argv.slice(2);
const urlFlagIdx = argv.indexOf('url');
const customUrl = urlFlagIdx !== -1 ? argv[urlFlagIdx + 1] : null;

function preview(result, label) {
  console.log(`\n── ${label} ──`);
  console.log(`   ${result.status} ${result.ok ? 'OK' : ''}`);
  console.log(`   url: ${result.url}`);
  if (result.json) {
    const s = JSON.stringify(result.json);
    console.log(`   json: ${s.length > 1200 ? s.slice(0, 1200) + ' …[truncated]' : s}`);
  } else {
    const t = result.text.replace(/\s+/g, ' ').trim();
    console.log(`   body (non-JSON): ${t.length > 600 ? t.slice(0, 600) + ' …[truncated]' : t}`);
  }
  diagnose(result);
}

function diagnose(result) {
  const code = result.json?.status_code ?? result.json?.statusCode;
  if (result.status === 401 || result.status === 403) {
    console.log('   ⚠️  auth/anti-bot rejection — likely needs X-Bogus signing (see src/sign.js).');
  } else if (!result.json && /login|verify|captcha/i.test(result.text)) {
    console.log('   ⚠️  got an HTML wall (login/verify) instead of JSON — signing or session issue.');
  } else if (code && code !== 0) {
    console.log(`   ⚠️  TikTok status_code=${code} — endpoint reached but rejected the call.`);
  } else if (result.ok && result.json) {
    console.log('   ✅ real JSON response — this endpoint works with raw cookies.');
  }
}

async function main() {
  const session = await loadApiSession();
  console.log('🥔 probe — session:', JSON.stringify(describeSession(session)));
  const client = createClient(session);
  console.log(`   X-Bogus signer installed: ${client.hasSigner}`);

  if (customUrl) {
    preview(await client.request('GET', customUrl), `GET ${customUrl}`);
    return;
  }

  preview(await client.accountInfo(), 'account info (connectivity/auth)');
  preview(await client.conversationList(), 'conversation list (streak source)');

  console.log(
    '\n🥔 paste this output back and we lock in the real endpoints/shape, then wire the send.',
  );
}

main().catch((err) => {
  console.error(`🥔💥 probe failed: ${err.message}`);
  process.exit(1);
});
