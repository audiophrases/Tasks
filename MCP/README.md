# Google Tasks connector for Claude

A small private server (a Cloudflare Worker, free tier) that lets Claude read and manage your Google Tasks from web, desktop and mobile. Only you have the keys; nothing goes through a third party.

**You need:** a computer with [Node.js](https://nodejs.org) (v18+), a Google account, a free Cloudflare account, and a paid Claude plan (custom connectors). About 30–45 minutes.

## Quick setup (Windows)

Double-click **`setup.bat`** in this folder. It:

- signs you in to Cloudflare
- opens each Google Cloud page below and tells you what to click
- signs you in to Google
- uploads the server and tests it
- copies your connector URL to the clipboard

Your Google secret and token are never shown on screen. You can run it again at any time: it keeps what's already set up, redeploys the latest code, and can give you a new URL if you lose yours. On macOS or Linux, run `npm install && node scripts/setup.mjs`.

The manual steps below do the same thing by hand.

---

## 1. Google Cloud: allow access to Tasks

1. Go to <https://console.cloud.google.com> → project selector at the top → **New project** → name it `claude-tasks` → **Create**, then select it.
2. **APIs & Services → Library** → search **Google Tasks API** → **Enable**.
3. **APIs & Services → OAuth consent screen** (may be called **Google Auth Platform**) → **Get started**:
   - App name: `Claude Tasks`, support email: yours
   - Audience: **External**
   - Contact email: yours → accept → **Create**
4. **Audience** → under *Publishing status* click **Publish app** → confirm.
   ⚠️ Important: if you leave it in *Testing*, Google expires the token every 7 days and the connector stops working.

   **Publish app greyed out?** Google now requires a home page and a privacy policy before an external app can be published. Open **Branding** and fill in:
   - **Application home page** and **Application privacy policy link**: one public page can be both. This repo publishes one at `https://audiophrases.github.io/Tasks/claude-tasks.html` (source: [docs/claude-tasks.html](../docs/claude-tasks.html)). If you copy this connector, host your own copy, for example on GitHub Pages.
   - **Authorized domains**: the domain of that page, for example `audiophrases.github.io`. It becomes required once the links are filled in. You don't need to verify it to publish.
   - **Developer contact information** at the bottom of the page.

   Click **Save**, then refresh **Audience** and publish. Don't upload a logo, because that makes Google require a review of the app. The terms of service link can stay empty.
5. **Clients** (or **Credentials → Create credentials → OAuth client ID**):
   - Application type: **Desktop app**, name: `claude-tasks` → **Create**
   - Copy the **Client ID** and **Client secret**.

## 2. Get your Google refresh token

In a terminal, inside this folder:

```bash
npm install
node scripts/get-refresh-token.mjs YOUR_CLIENT_ID YOUR_CLIENT_SECRET
```

A browser opens. Sign in. Google will warn **"Google hasn't verified this app"** — that's expected since it's your own app: click **Advanced → Go to Claude Tasks (unsafe)** → **Continue**. The terminal prints your **refresh token**. Keep it private.

## 3. Deploy to Cloudflare

```bash
npx wrangler login
```

(Creates/opens your Cloudflare account in the browser.) Then make a random secret for your URL:

```bash
node -e "console.log(crypto.randomUUID())"
```

Store the four secrets (each command asks you to paste the value):

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put GOOGLE_REFRESH_TOKEN
npx wrangler secret put URL_SECRET
```

If it asks to create the Worker first, say yes. Then deploy:

```bash
npx wrangler deploy
```

It prints an address like `https://google-tasks-mcp.YOURNAME.workers.dev`. Check that `…/health` shows `ok` in a browser.

## 4. Add it to Claude

Settings → **Connectors** → **Add custom connector**:

- Name: `Google Tasks`
- URL: `https://google-tasks-mcp.YOURNAME.workers.dev/mcp/YOUR_URL_SECRET`

Click **Add**. Leave OAuth fields empty. Then in a chat, make sure the connector is enabled and ask: *"Create a list called Compra in Google Tasks and add…"*

---

## What Claude can do with it

- **Lists:** list, create, rename and delete them.
- **Tasks:** list them in order with their subtasks; add tasks, several at once and with their subtasks; edit, complete and delete them; clear completed ones.
- **Details:** add details (Google's notes field) to any task or subtask when creating it or later, either replacing what's there or adding to the end, and read one task's details and attached links.
- **Arranging:** move a task up or down, nest it under another task or take it out again, move it to another list, or reorder several tasks at once.

After you change the code, run `setup.bat` again, or `npx wrangler deploy`, to update the server.

## Security notes

- The secret part of the URL is the password. Anyone with the full URL can edit your tasks, so don't share it. To change it: `npx wrangler secret put URL_SECRET` with a new value, then update the connector URL in Claude.
- The server can only touch Google Tasks (scope `auth/tasks`), not Gmail, Drive, etc.
- To revoke everything: <https://myaccount.google.com/permissions> → remove *Claude Tasks*, and/or `npx wrangler delete`.

## Troubleshooting

- **"Google token refresh failed: invalid_grant"** → the app was still in *Testing* (step 1.4) or you revoked it. Publish the app, redo step 2, and `npx wrangler secret put GOOGLE_REFRESH_TOKEN` again.
- **Claude can't reach the server** → check `/health`, and that the URL ends in `/mcp/<your URL_SECRET>` exactly.
- **Logs:** `npx wrangler tail` while you use it in Claude.
