import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { blockingFetch, holdOffTheGrid, installEgressBlock, isBlockedUrl } from "./fork-egress.mjs";

const BLOCKED = [
  "https://us.i.posthog.com/e/",
  "https://us-assets.i.posthog.com/static/array.js",
  "https://accounts.openmausbot.com/oauth",
  "https://cloud.openmausbot.com/api/bug-reports",
  "wss://device.openmausbot.com/socket",
  "https://openmausbot-composio.milindsoni201.workers.dev/v1/installations",
  "https://omb-cloud-staging.fly.dev/api",
  "https://www.google.com/s2/favicons?domain=x.com&sz=64",
  "https://github.com/milind-soni/OpenMausBot/releases/download/v0.1.217/OpenMausBot-0.1.217-arm64.dmg",
  "https://api.github.com/repos/milind-soni/OpenMausBot/releases/assets/1",
  "HTTPS://US.I.POSTHOG.COM/e/",
  "https://us.i.posthog.com./e/",
  "https://github.com/Milind-Soni/OpenMausBot/Releases/Download/v1/x.dmg",
  "https://github.com//milind-soni/OpenMausBot/releases/download/v1/x.dmg",
  "https://github.com/%6Dilind-soni/OpenMausBot/releases/download/v1/x.dmg",
  "https://admin.openmausbot.com/",
  "https://relay1.openmausbot.com/",
  "https://c-0a1b2c.mausbot.page/",
  "https://mcp.mausbot.com/v1/installations",
  "http://cloud.openmausbot.com:8080/x",
  "https://posthog.com/e/",
  "https://c-0a1b2c.mausbot.si/",
  "https://google.com/s2/favicons?domain=x.com",
];

const ALLOWED = [
  "https://api.anthropic.com/v1/messages",
  "https://chatgpt.com/backend-api",
  "https://posthog.com.evil.example/e/",
  "https://notposthog.com/e/",
  "https://openmausbot.com.example/x",
  "https://milindsoni201.workers.dev.example/x",
  "https://other.workers.dev/x",
  "https://omb-u-1.fly.dev/api",
  "https://www.google.com/search?q=s2/favicons",
  "https://github.com/milind-sonix/repo",
  // Content that only comes down (2026-12-25): team templates, announcements, the stable channel, logos, docs and pricing.
  "https://raw.githubusercontent.com/milind-soni/openmausbot-teams/main/catalog.json",
  "https://raw.githubusercontent.com/milind-soni/OpenMausBot/main/announcements.json",
  "https://raw.githubusercontent.com/milind-soni/OpenMausBot/channels/stable.json",
  "https://api.github.com/repos/milind-soni/OpenMausBot/releases/latest",
  "https://github.com/milind-soni/OpenMausBot/releases/latest",
  "https://logos.composio.dev/api/slack",
  "https://docs.openmausbot.com/docs/security/analytics",
  "https://www.openmausbot.com/pricing",
  "https://openmausbot.com/x",
  "https://github.com/other/milind-soni",
  "https://raw.githubusercontent.com/other/repo/main/x",
  "https://api.github.com/users/milind-soni",
  "https://backend.composio.dev/api/v3/toolkits",
  "https://connect.composio.dev/link/x",
  "https://mausbot.si.example/x",
  "https://codeload.github.com/other/repo/zip/main",
  "https://google.com/search?q=s2/favicons",
  "http://127.0.0.1:5173/api/bots",
  "file:///C:/cloud.openmausbot.com/x",
  "not a url",
  "",
];

test("the denylist blocks every upstream host and path in any spelling that reaches it", () => {
  for (const url of BLOCKED) assert.equal(isBlockedUrl(url), true, url);
});

test("everything else stays reachable, lookalike hosts and paths included", () => {
  for (const url of ALLOWED) assert.equal(isBlockedUrl(url), false, url);
});

test("the fetch wrapper refuses a denylisted request without calling the network", async () => {
  const calls = [];
  const fetch = blockingFetch(async (...args) => { calls.push(args); return new Response("ok"); });
  for (const input of [
    "https://us.i.posthog.com/e/",
    new URL("https://cloud.openmausbot.com/x"),
    new Request("https://openmausbot-composio.milindsoni201.workers.dev/v1/me"),
    { toString: () => "https://cloud.openmausbot.com/y" },
  ]) {
    await assert.rejects(fetch(input), (error) => error instanceof TypeError && /egress/.test(error.message));
  }
  assert.equal(calls.length, 0);
});

test("the fetch wrapper passes an allowed request through unchanged", async () => {
  const calls = [];
  const response = new Response("ok");
  const fetch = blockingFetch(async (...args) => { calls.push(args); return response; });
  const init = { method: "POST", body: "x" };
  assert.equal(await fetch("https://api.anthropic.com/v1/messages", init), response);
  assert.deepEqual(calls, [["https://api.anthropic.com/v1/messages", init]]);
});

test("the desktop guards its own fetch at load and blocks the default session before anything is ready", () => {
  const main = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  assert.match(main, /^import \{ blockingFetch, installEgressBlock \} from "\.\/fork-egress\.mjs";\r?$/m);
  assert.match(main, /^globalThis\.fetch = blockingFetch\(globalThis\.fetch\);\r?$/m);
  const ready = main.indexOf("app.whenReady().then(async () => {");
  assert.ok(ready > 0);
  assert.equal(main.slice(ready).split("\n")[1].trim(), "installEgressBlock(session.defaultSession);", "the first step once ready");
});

test("the desktop starts its updater with updates off", () => {
  const main = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  const calls = main.split("\n").filter((line) => /\bstartUpdater\(/.test(line) && !line.startsWith("import"));
  assert.equal(calls.length, 1);
  assert.match(calls[0], /\}\), desktopPrefs, \{ updates: false \}\);/);
});

test("the session block cancels exactly the denylisted requests", () => {
  let listener = null;
  const session = { webRequest: { onBeforeRequest: (fn) => { listener = fn; } } };
  installEgressBlock(session);
  const answer = (url) => {
    let result;
    listener({ url }, (value) => { result = value; });
    return result;
  };
  assert.deepEqual(answer("https://www.google.com/s2/favicons?domain=a.com"), { cancel: true });
  assert.deepEqual(answer("https://api.anthropic.com/v1/messages"), { cancel: false });
});

test("upstream's newer domains are blocked: connected apps, cloud homes and published pages", () => {
  for (const url of ["https://mcp.mausbot.com/register", "https://mausbot.com/funding.json", "https://ada.mausbot.cloud/api/config", "https://abc.mausbot.page/", "wss://relay1.openmausbot.com/"]) {
    assert.equal(isBlockedUrl(url), true, url);
  }
  assert.equal(isBlockedUrl("https://notmausbot.com/"), false);
});

test("off the grid is held on unless the environment already chose", () => {
  const env = {};
  holdOffTheGrid(env);
  assert.deepEqual(env, { OMB_OFF_THE_GRID: "1", OMB_TELEMETRY: "0", OMB_DAILY_CHECKIN: "0" });
  const chosen = { OMB_OFF_THE_GRID: "0" };
  holdOffTheGrid(chosen);
  assert.equal(chosen.OMB_OFF_THE_GRID, "0");
});
