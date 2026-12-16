// Start merchant+customer browser nodes in persistent profiles,
// connect both to bottle, print addresses/state as JSON.
// Profiles hold the testnet identities; do not delete them.
import { chromium } from "playwright-core";
import { execSync } from "node:child_process";

const exe = execSync(
  "ls ~/.cache/ms-playwright/chromium-*/chrome-linux/chrome 2>/dev/null | sort | tail -1",
  { shell: "/bin/bash" }).toString().trim();
const base = process.env.RECEHNET_URL || "http://127.0.0.1:5178";
const results = {};

for (const role of (process.argv[2] ? [process.argv[2]] : ["merchant", "customer"])) {
  const ctx = await chromium.launchPersistentContext(
    new URL(`./profiles/${role}`, import.meta.url).pathname,
    { executablePath: exe, headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage", "--ignore-certificate-errors"],
      proxy: { server: "http://127.0.0.1:18080", bypass: "127.0.0.1,localhost" } });
  const page = ctx.pages()[0] || await ctx.newPage();
  page.on("console", (m) => console.error(`[${role}]`, m.text().slice(0, 300)));
  page.on("pageerror", (e) => console.error(`[${role} pageerror]`, e.message));
  await page.goto(`${base}/?role=${role}`, { waitUntil: "load", timeout: 60000 });
  await page.click("#start");
  await page.waitForFunction(
    () => ["running","error"].includes(document.getElementById("status").textContent),
    null, { timeout: 180000 });
  const st = await page.evaluate(() => document.getElementById("status").textContent);
  if (st !== "running") throw new Error(role + " node failed to start");
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.click("#connect");
    const ok = await page.waitForFunction(
      () => window.__recehnet && window.__recehnet.peers > 0,
      null, { timeout: 75000 }).then(() => true).catch(() => false);
    if (ok) break;
  }
  await page.click("#refresh");
  await page.waitForTimeout(3000);
  results[role] = await page.evaluate(() => window.__recehnet);
  await page.screenshot({ path: `profiles/${role}.png` });
  await ctx.close();
}
console.log(JSON.stringify(results, null, 2));
