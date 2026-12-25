# 🥔 TikTok Streak Auto

Keeps your TikTok DM streaks alive **once a day, in the cloud, even when your PC is off.**
You log in one time on any computer. After that a free GitHub robot wakes up daily,
reuses your saved session, fires your streak messages, and goes back to sleep.

Built for the situation where you can't babysit a running machine — deployment, field,
barracks, whatever. Set it and forget it.

---

## How it works

1. **`npm run login`** opens a real browser. You log into TikTok by hand once
   (QR, Google, 2FA — all fine, it's a real browser). We bottle the session into
   `auth/state.json`.
2. You paste that session into a **GitHub secret**.
3. A **GitHub Actions cron** runs `npm run send` every day. It restores the session,
   opens each DM thread, and sends your streak message.
4. If the session ever expires, the run goes red and GitHub emails you. Re-run
   `npm run login`, update the secret, done.

No server to rent. No PC left on. GitHub Actions is free for this.

---

## Setup

### 1. Install

```bash
npm install
npx playwright install chromium
```

### 2. Log in once (locally, needs a screen)

```bash
npm run login
```

A browser opens. Log all the way into TikTok until you can see your DMs. Return to the
terminal and press **Enter**. Your session is saved to `auth/state.json`.

### 3. Pick who to streak with

Edit `src/config.js` (the `DEFAULT_TARGETS` array), **or** set the `STREAK_TARGETS`
env var / GitHub Variable to a JSON array:

```json
[{ "handle": "bestie" }, { "handle": "mom", "message": "🔥 love you" }]
```

`handle` is the @username (no `@` needed). `message` is optional per person.

### 4. Test it locally

```bash
npm run dry      # prints what it WOULD send, sends nothing
npm run send     # actually sends, headless
HEADLESS=false npm run send   # watch the browser do it
```

### 5. Put it in the cloud (the part that matters for you)

1. Push this repo to **GitHub** (a private repo is fine and recommended).
2. Open the printed session file and copy **all** of it:
   ```bash
   cat auth/state.json
   ```
3. In your repo: **Settings → Secrets and variables → Actions**.
   - **New repository secret** → name `TIKTOK_STATE_JSON`, value = the full contents of `auth/state.json`.
   - **Variables tab → New variable** → `STREAK_TARGETS` = your JSON array.
     Optionally `STREAK_MESSAGE` and `STREAK_TZ`.
4. Go to the **Actions** tab → **Daily TikTok Streaks** → **Run workflow** to test it
   right now. After that it runs itself every day at **09:17 UTC**.

To change the daily time, edit the `cron` line in `.github/workflows/streak.yml`
(it's in UTC — e.g. `0 13 * * *` = 1pm UTC).

---

## When a run fails

- **"session expired / logged out"** → TikTok dropped your login. Re-run `npm run login`,
  then update the `TIKTOK_STATE_JSON` secret with the new `auth/state.json`. This is the
  only recurring maintenance, and it's rare (TikTok web sessions usually last weeks–months).
- **"could not find the message box"** → TikTok changed its page layout. Run
  `npm run send:debug` locally; it drops a screenshot + HTML into `auth/`. Update the
  selector lists at the top of `src/tiktok.js` to match. Failed cloud runs also upload
  these as a downloadable artifact.

---

## Safety notes (read these)

- **`auth/state.json` is your live login.** Anyone with it is you on TikTok. It's
  gitignored — keep it that way. The only place it belongs besides your machine is the
  encrypted GitHub secret.
- **Use a private repo.** Even with the session in a secret, don't publish this with your
  targets list to the world.
- **This automates your own account.** Automation is against TikTok's Terms of Service and
  *can* get an account flagged, rate-limited, or banned. The script already moves slowly
  and jitters between sends to stay low-key, but there is real risk. Don't point it at an
  account you can't afford to lose, and keep the target list modest.
- **Don't crank the frequency.** Once a day is the whole point. Hammering it is the fastest
  way to get noticed.
```
