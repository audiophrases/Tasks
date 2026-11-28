// Guided setup for the Google Tasks connector. Double-click setup.bat, or run: node scripts/setup.mjs
// Safe to run again: it keeps what is already configured, redeploys the latest code and re-tests it.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { getGoogleTokens, openInBrowser } from "./get-refresh-token.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WRANGLER = path.join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
const WORKER_NAME = fs.readFileSync(path.join(ROOT, "wrangler.toml"), "utf8").match(/^name\s*=\s*"([^"]+)"/m)?.[1] ?? "";
const GOOGLE_SECRETS = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN"];
const TASKS_API = "https://tasks.googleapis.com/tasks/v1";
const GOOGLE_ENABLE_API = "https://console.cloud.google.com/apis/library/tasks.googleapis.com";
const GOOGLE_PUBLISH = "https://console.cloud.google.com/auth/audience";
const CLAUDE_CONNECTORS = "https://claude.ai/settings/connectors";

export const GOOGLE_STEPS = [
  {
    title: "Create a project",
    url: "https://console.cloud.google.com/projectcreate",
    lines: ["Project name: claude-tasks, then Create.", "Wait a few seconds, then pick claude-tasks in the project picker at the top left."],
  },
  {
    title: "Turn on the Google Tasks API",
    url: GOOGLE_ENABLE_API,
    lines: ["Click Enable. (If you see Manage instead, it's already on.)"],
  },
  {
    title: "Set up the sign-in screen",
    url: "https://console.cloud.google.com/auth/overview",
    lines: [
      "Click Get started. (No such button? This step is already done.)",
      "App information: App name Claude Tasks, support email yours, Next.",
      "Audience: External, Next.",
      "Contact information: your email, Next.",
      "Tick the agreement box, Continue, then Create.",
    ],
  },
  {
    title: "Publish the app",
    url: GOOGLE_PUBLISH,
    lines: [
      "Under Publishing status, click Publish app, then Confirm. It should now say In production.",
      "Don't skip this: apps left in Testing stop working after 7 days.",
      "Publish app greyed out? Google first wants a home page and a privacy policy:",
      "  click Branding (left menu), fill in Application home page and Application",
      "  privacy policy link (one public page can be both), add that page's domain under",
      "  Authorized domains, check Developer contact email at the bottom, then Save.",
      "  Come back here and refresh the page (F5). More help: MCP/README.md, step 1.4.",
      "Don't add a logo: that makes Google require a review of your app.",
    ],
  },
  {
    title: "Create the client",
    url: "https://console.cloud.google.com/auth/clients",
    lines: [
      "Click Create client. Application type: Desktop app. Name: claude-tasks. Create.",
      "Leave the popup with the Client ID and Client secret open: you'll paste them here next.",
      "(Google only shows the full secret once. Lost it? Open the client and use Add secret.)",
    ],
  },
];

// ---------- terminal helpers ----------

const tty = process.stdout.isTTY;
const paint = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const bold = paint("1"), dim = paint("2"), red = paint("31"), green = paint("32"), yellow = paint("33"), cyan = paint("36");
const say = (s = "") => console.log(s);
const ok = (s) => say(`  ${green("OK")}  ${s}`);
const warn = (s) => say(yellow(`  !   ${s}`));
const step = (n, total, title) => say(`\n${bold(cyan(`[${n}/${total}] ${title}`))}`);
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

class Stop extends Error {}
const fail = (msg) => {
  throw new Stop(msg);
};

function lineReader() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on("SIGINT", () => {
    say("\nCancelled.");
    process.exit(130);
  });
  return rl;
}

async function ask(question) {
  const rl = lineReader();
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

async function confirm(question, byDefault = false) {
  const a = (await ask(`${question} ${dim(byDefault ? "[Y/n]" : "[y/N]")} `)).toLowerCase();
  return a ? a[0] === "y" : byDefault;
}

// check(value) returns true, or a message explaining what's wrong.
async function askValid(question, check, { hidden = false } = {}) {
  for (;;) {
    const value = hidden ? await askHidden(question) : await ask(question);
    const problem = check(value);
    if (problem === true) return value;
    warn(problem);
  }
}

// Shows * for each character typed or pasted.
function askHidden(question) {
  if (!process.stdin.isTTY) return ask(question);
  return new Promise((resolve) => {
    const stdin = process.stdin;
    let value = "";
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    const onData = (chunk) => {
      if (chunk.startsWith("\x1b")) return; // arrow keys etc.
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          stdin.off("data", onData);
          stdin.setRawMode(false);
          stdin.pause();
          process.stdout.write("\n");
          return resolve(value.trim());
        }
        if (ch === "\x03") {
          say("\nCancelled.");
          process.exit(130);
        }
        if (ch === "\b" || ch === "\x7f") {
          if (value) {
            value = value.slice(0, -1);
            process.stdout.write("\b \b");
          }
          continue;
        }
        if (ch < " ") continue;
        value += ch;
        process.stdout.write("*");
      }
    };
    stdin.on("data", onData);
  });
}

function copyToClipboard(text) {
  const cmd = { win32: "clip", darwin: "pbcopy" }[process.platform];
  if (!cmd) return false;
  try {
    return spawnSync(cmd, [], { input: text }).status === 0;
  } catch {
    return false;
  }
}

async function retry(fn, { tries = 24, delayMs = 5000 } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    process.stdout.write(".");
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return null;
}

// ---------- Cloudflare ----------

// Runs the project's own Wrangler. Piped mode captures output (and feeds `input` on stdin, so secrets
// never appear on screen); interactive mode hands the terminal to Wrangler so it can ask questions.
export function wrangler(args, { input, interactive = false, echo = false } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [WRANGLER, ...args], { cwd: ROOT, stdio: interactive ? "inherit" : "pipe" });
    let out = "";
    if (!interactive) {
      const collect = (d) => {
        const s = d.toString();
        out += s;
        if (echo) process.stdout.write(dim(stripAnsi(s)));
      };
      child.stdout.on("data", collect);
      child.stderr.on("data", collect);
      child.stdin.end(input ?? "");
    }
    child.on("error", (e) => resolve({ code: 1, out: String(e) }));
    child.on("close", (code) => resolve({ code: code ?? 1, out: stripAnsi(out) }));
  });
}

export function parseWhoami(out) {
  return {
    loggedIn: /You are logged in/i.test(out),
    email: out.match(/associated with the email (\S+?)\.?\s*$/m)?.[1],
    accounts: [...out.matchAll(/│\s*([^│\n]+?)\s*│\s*([0-9a-f]{32})\s*│/g)].map((m) => ({ name: m[1], id: m[2] })),
  };
}

async function cloudflare() {
  let who = parseWhoami((await wrangler(["whoami"])).out);
  if (!who.loggedIn) {
    say("  Opening Cloudflare in your browser. Sign in (or create a free account), then click Allow.");
    await wrangler(["login"], { interactive: true });
    who = parseWhoami((await wrangler(["whoami"])).out);
    if (!who.loggedIn) fail("Cloudflare sign-in didn't finish. Run setup again to retry.");
  }
  ok(`Signed in to Cloudflare${who.email ? ` as ${who.email}` : ""}`);

  if (who.accounts.length > 1 && !process.env.CLOUDFLARE_ACCOUNT_ID) {
    say("  You have more than one Cloudflare account:");
    who.accounts.forEach((a, i) => say(`    ${i + 1}. ${a.name}`));
    const n = await askValid("  Which one should host the connector? Number: ", (v) =>
      (Number.isInteger(+v) && +v >= 1 && +v <= who.accounts.length) || "Type one of the numbers above.",
    );
    process.env.CLOUDFLARE_ACCOUNT_ID = who.accounts[n - 1].id; // inherited by later Wrangler runs
  }
}

export async function existingSecrets() {
  const r = await wrangler(["secret", "list", "--format", "json"]);
  if (r.code !== 0) return new Set(); // the Worker doesn't exist yet
  return new Set([...r.out.matchAll(/"name":\s*"([^"]+)"/g)].map((m) => m[1]));
}

async function deploy() {
  say(dim("  Uploading the server code..."));
  let r = await wrangler(["deploy"], { echo: true });
  if (r.code !== 0) {
    warn("Cloudflare needs an answer from you. Running the upload again so you can reply:");
    await wrangler(["deploy"], { interactive: true });
    r = await wrangler(["deploy"]);
    if (r.code !== 0) fail(`Uploading to Cloudflare failed:\n${r.out.trim()}`);
  }
  const urls = r.out.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/gi) ?? [];
  const url = urls.find((u) => u.startsWith(`https://${WORKER_NAME}.`)) ?? urls[0];
  if (url) return url;
  return (
    await askValid("  Paste the https://...workers.dev address Cloudflare printed above: ", (v) =>
      /^https:\/\/[a-z0-9.-]+\.workers\.dev\/?$/i.test(v) || "It should look like https://google-tasks-mcp.yourname.workers.dev",
    )
  ).replace(/\/$/, "");
}

async function putSecret(name, value) {
  const r = await wrangler(["secret", "put", name], { input: value });
  if (r.code !== 0) fail(`Couldn't save ${name} in Cloudflare:\n${r.out.trim()}`);
  ok(`Saved ${name}`);
}

// ---------- Google ----------

async function googleConsoleWalkthrough() {
  say(dim("  I'll open each Google Cloud page in your browser. Use the Google account whose Tasks you want."));
  say(dim("  On every page, check the project picker at the top left says claude-tasks."));
  for (const [i, s] of GOOGLE_STEPS.entries()) {
    say(`\n  ${bold(`${"abcde"[i]}) ${s.title}`)}`);
    say(`     ${dim(s.url)}`);
    // A line starting with two spaces continues the bullet above it.
    for (const line of s.lines) say(line.startsWith("  ") ? `       ${line.trimStart()}` : `     - ${line}`);
    openInBrowser(s.url);
    await ask(dim("     Press Enter when done... "));
  }
}

async function signInWithGoogle(clientId, clientSecret) {
  say("\n  Opening Google sign-in in your browser.");
  say(dim(`  Google will warn "Google hasn't verified this app". That's expected, since it's your own app:`));
  say(dim("  click Advanced, then Go to Claude Tasks (unsafe), then Continue."));
  const ac = new AbortController();
  let gotUrl;
  const urlReady = new Promise((r) => (gotUrl = r));
  const signedIn = getGoogleTokens(clientId, clientSecret, { signal: ac.signal, onAuthUrl: gotUrl }).then(
    (tokens) => ({ tokens }),
    (error) => ({ error }),
  );
  const first = await Promise.race([urlReady.then((url) => ({ url })), signedIn]);
  if (!first.url) return first;
  say(dim(`  (No browser? Paste this link into one: ${first.url})`));

  const rl = lineReader();
  const cancelled = rl
    .question(`  Waiting for you in the browser... ${dim("(press Enter here to cancel)")} `, { signal: ac.signal })
    .then(() => ({ cancelled: true }), () => null);
  const result = await Promise.race([signedIn, cancelled]);
  ac.abort();
  rl.close();
  if (!result.cancelled) say("");
  return result;
}

// True when the user went to publish the app and wants to sign in again.
async function shortLivedToken(tokens) {
  const secs = Number(tokens.refresh_token_expires_in);
  if (!secs || secs > 60 * 86400) return false;
  warn(`Google says this sign-in only lasts about ${Math.max(1, Math.round(secs / 86400))} day(s).`);
  say("      That usually means the app is still in Testing (or time-limited access was chosen).");
  if (!(await confirm("  Open the page to publish the app, then sign in again?", true))) return false;
  openInBrowser(GOOGLE_PUBLISH);
  await ask(dim("  Click Publish app, then Confirm, then press Enter here... "));
  return true;
}

async function checkTasksApi(accessToken) {
  for (;;) {
    let status = 0, data = {};
    try {
      const r = await fetch(`${TASKS_API}/users/@me/lists?maxResults=100`, { headers: { authorization: `Bearer ${accessToken}` } });
      status = r.status;
      data = await r.json().catch(() => ({}));
    } catch (e) {
      data = { error: { message: e.message } };
    }
    if (status === 200) {
      const n = data.items?.length ?? 0;
      return ok(`Connected to Google Tasks (found ${n}${data.nextPageToken ? "+" : ""} task list${n === 1 ? "" : "s"})`);
    }
    const message = data.error?.message || `HTTP ${status}`;
    warn(`Google Tasks said: ${message}`);
    const link = message.match(/https:\/\/\S+/)?.[0]?.replace(/[.,)]+$/, "") ?? GOOGLE_ENABLE_API;
    if (!(await confirm("  Open the page to turn on the Google Tasks API, then check again?", true))) {
      return warn("Continuing without the check.");
    }
    openInBrowser(link);
    await ask(dim("  Click Enable, wait a few seconds, then press Enter here... "));
  }
}

async function google(existing) {
  if (GOOGLE_SECRETS.every((n) => existing.has(n)) && !(await confirm("  Google is already connected. Connect it again?"))) {
    ok("Keeping the current Google connection");
    return null;
  }
  if (!(await confirm("  Do you already have a Client ID and Client secret from Google Cloud?"))) await googleConsoleWalkthrough();

  for (;;) {
    say(dim("\n  Paste from the Google popup (right-click or Ctrl+V pastes here)."));
    const clientId = await askValid("  Client ID: ", (v) =>
      /^[\w-]+\.apps\.googleusercontent\.com$/.test(v) || "A Client ID ends in .apps.googleusercontent.com. Copy it from the Google page.",
    );
    const clientSecret = await askValid("  Client secret (shows as *): ", (v) => v.length > 0 || "The Client secret can't be empty.", { hidden: true });

    for (;;) {
      const r = await signInWithGoogle(clientId, clientSecret);
      if (r.tokens) {
        if (await shortLivedToken(r.tokens)) continue;
        await checkTasksApi(r.tokens.access_token);
        return { clientId, clientSecret, refreshToken: r.tokens.refresh_token };
      }
      if (r.error) {
        warn(r.error.message);
        if (/invalid_client|unauthorized_client/.test(r.error.message)) say("      Google didn't accept that Client ID / secret pair.");
      } else {
        say(dim("  If Google showed an error page (e.g. invalid_client or redirect_uri_mismatch), check the client type is Desktop app."));
      }
      const choice = (await ask(`  ${bold("Enter")} = try again, ${bold("c")} = re-type the Client ID and secret, ${bold("q")} = quit: `)).toLowerCase();
      if (choice === "q") fail("Setup stopped. Run it again whenever you're ready.");
      if (choice === "c") break;
    }
  }
}

// ---------- test + finish ----------

export async function verify(base, urlSecret) {
  process.stdout.write("  Waiting for the server to come online");
  const healthy = await retry(async () => (await (await fetch(`${base}/health`)).text()).trim() === "ok");
  say("");
  if (!healthy) {
    warn(`${base}/health isn't answering yet. A brand-new Cloudflare address can take a few minutes to go live.`);
    return;
  }
  ok(`Server is online at ${base}`);
  if (!urlSecret) return say(dim("      (Your existing connector URL was kept. Cloudflare can't show it again, so I can't test it.)"));

  const rpc = async (method, params) => {
    const r = await fetch(`${base}/mcp/${urlSecret}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = await r.json();
    if (d.error) throw new Error(d.error.message);
    return d.result;
  };
  process.stdout.write("  Testing the connector");
  const init = await retry(
    () => rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "setup", version: "1" } }),
    { tries: 12 },
  );
  say("");
  if (!init) return warn("The connector address isn't answering yet. Wait a minute and run setup again to re-test.");
  const res = await rpc("tools/call", { name: "list_tasklists", arguments: {} }).catch((e) => ({ isError: true, content: [{ text: e.message }] }));
  const text = res.content?.[0]?.text ?? "";
  if (res.isError) return warn(`The connector is up, but reading your tasks failed: ${text}`);
  ok(`Connector works: Claude will see your ${JSON.parse(text).length} task list(s)`);
}

async function finish(base, urlSecret) {
  const line = "=".repeat(70);
  say(`\n${line}`);
  if (!urlSecret) {
    say(" All set. Your connector URL is unchanged, so there's nothing to change in Claude.");
    return say(line);
  }
  const url = `${base}/mcp/${urlSecret}`;
  const copied = copyToClipboard(url);
  say(bold(" Your connector URL") + (copied ? dim(" (already copied to the clipboard)") : "") + ":\n");
  say(`   ${cyan(url)}\n`);
  say(dim(" It works like a password: anyone with it can edit your tasks, so don't share it."));
  say(dim(" Lost it? Run setup again and answer n when asked to keep the existing URL."));
  say(`\n ${bold("Last step, in Claude:")} Settings > Connectors > Add custom connector`);
  say("   Name: Google Tasks");
  say(`   URL:  ${copied ? "paste it (Ctrl+V)" : "the connector URL above"}`);
  say("   Leave the OAuth fields empty, then click Add.");
  say(dim('   Then try it in a chat: "What lists do I have in Google Tasks?"'));
  say(line);
  if (await confirm("\n Open Claude's connector settings now?", true)) openInBrowser(CLAUDE_CONNECTORS);
}

async function main() {
  say(bold("\n  Google Tasks connector for Claude: setup"));
  say(dim("  About 15 minutes the first time. Ctrl+C stops it; running it again picks up where you left off.\n"));
  if (Number(process.versions.node.split(".")[0]) < 18) fail(`Node.js 18 or newer is needed (you have ${process.version}). Get it at https://nodejs.org`);
  if (!fs.existsSync(WRANGLER)) fail("Dependencies are missing. Run setup.bat (it installs them), or run npm install in this folder.");

  step(1, 4, "Cloudflare account");
  await cloudflare();
  const existing = await existingSecrets();

  step(2, 4, "Google account");
  const g = await google(existing);

  step(3, 4, "Upload to Cloudflare");
  const keepUrl = existing.has("URL_SECRET") && (await confirm("  Keep your existing connector URL? (answer n if you lost it)", true));
  const urlSecret = keepUrl ? null : crypto.randomBytes(24).toString("base64url");
  const base = await deploy();
  ok(`Uploaded to ${base}`);
  const secrets = {
    ...(g && { GOOGLE_CLIENT_ID: g.clientId, GOOGLE_CLIENT_SECRET: g.clientSecret, GOOGLE_REFRESH_TOKEN: g.refreshToken }),
    ...(urlSecret && { URL_SECRET: urlSecret }),
  };
  for (const [name, value] of Object.entries(secrets)) await putSecret(name, value);

  step(4, 4, "Test");
  await verify(base, urlSecret);
  await finish(base, urlSecret);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  main().then(
    () => process.exit(0),
    (e) => {
      say("\n" + red(e instanceof Stop ? e.message : `Something went wrong: ${e.stack || e}`));
      process.exit(1);
    },
  );
}
