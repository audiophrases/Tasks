// Gets a Google refresh token for the Tasks API through the browser.
// setup.bat uses this for you; to run it on its own: node scripts/get-refresh-token.mjs <CLIENT_ID> <CLIENT_SECRET>
import http from "node:http";
import crypto from "node:crypto";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCOPE = "https://www.googleapis.com/auth/tasks";

export function openInBrowser(url) {
  // No shell: the URL's & characters must not be parsed as commands.
  const [cmd, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {}
}

// Signs in through the browser and resolves with Google's token response
// ({ access_token, refresh_token, refresh_token_expires_in?, ... }).
export function getGoogleTokens(clientId, clientSecret, { onAuthUrl = () => {}, openBrowser = openInBrowser, signal, timeoutMs = 15 * 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const state = crypto.randomBytes(16).toString("hex");
    let redirectUri;
    let done = false;
    const finish = (error, data) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      server.close();
      error ? reject(error) : resolve(data);
    };

    const server = http.createServer(async (req, res) => {
      const params = new URL(req.url, "http://127.0.0.1").searchParams;
      const page = (msg) => {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", connection: "close" });
        res.end(`<!doctype html><meta charset="utf-8"><title>Claude Tasks</title><body style="font:18px system-ui;margin:3em">${msg}</body>`);
      };
      if (!params.has("code") && !params.has("error")) {
        res.writeHead(404, { connection: "close" }).end(); // e.g. /favicon.ico
        return;
      }
      if (params.get("state") !== state) {
        page("This sign-in link is out of date. Go back to the setup window and try again.");
        return;
      }
      if (params.has("error")) {
        page("Sign-in was cancelled. You can close this tab.");
        return finish(new Error(`Google sign-in was not completed (${params.get("error")}).`));
      }
      try {
        const r = await fetch("https://oauth2.googleapis.com/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            code: params.get("code"),
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: redirectUri,
            grant_type: "authorization_code",
          }),
        });
        const data = await r.json().catch(() => ({}));
        if (!data.refresh_token) {
          throw new Error(`Google did not return a refresh token: ${data.error || `HTTP ${r.status}`} ${data.error_description || ""}`.trim());
        }
        page("Done! You can close this tab and go back to the setup window.");
        finish(null, data);
      } catch (e) {
        page("Something went wrong. Check the setup window.");
        finish(e);
      }
    });

    const timer = setTimeout(() => finish(new Error("Timed out waiting for Google sign-in.")), timeoutMs);
    signal?.addEventListener("abort", () => finish(new Error("Google sign-in was cancelled.")), { once: true });
    server.on("error", finish);
    // Port 0 = any free port; Google accepts any loopback port for Desktop app clients.
    server.listen(0, "127.0.0.1", () => {
      redirectUri = `http://127.0.0.1:${server.address().port}`;
      const authUrl =
        "https://accounts.google.com/o/oauth2/v2/auth?" +
        new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: "code",
          scope: SCOPE,
          access_type: "offline",
          prompt: "consent",
          state,
        });
      onAuthUrl(authUrl);
      openBrowser(authUrl);
    });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  const [clientId, clientSecret] = process.argv.slice(2);
  if (!clientId || !clientSecret) {
    console.error("Usage: node scripts/get-refresh-token.mjs <CLIENT_ID> <CLIENT_SECRET>");
    process.exit(1);
  }
  getGoogleTokens(clientId, clientSecret, {
    onAuthUrl: (url) => console.log("Opening Google sign-in. If it doesn't open, paste this URL into your browser:\n\n" + url + "\n"),
  }).then(
    (data) => console.log("\nYour refresh token:\n\n" + data.refresh_token + "\n"),
    (e) => {
      console.error(e.message);
      process.exit(1);
    },
  );
}
