// Browser regression: npm run build && npm run test:theme
// No model API requests or real credentials are needed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const reserve = http.createServer();
await new Promise((resolve) => reserve.listen(0, "127.0.0.1", resolve));
const port = reserve.address().port;
await new Promise((resolve) => reserve.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const preview = spawn(process.execPath, [".output/server/index.mjs"], {
  cwd: fileURLToPath(new URL("../", import.meta.url)),
  env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" },
  stdio: "ignore",
});
const button = 'button[aria-label="切换主题"]';
const errors = [];
let browser;

try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      ready = (await fetch(origin)).ok;
      if (ready) break;
    } catch {
      // Preview is starting.
    }
    await delay(100);
  }
  assert(ready, "Preview failed to start; run npm run build first");
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
    args: ["--no-sandbox"],
  });
  const page = await browser.newPage();
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.setRequestInterception(true);
  page.on("request", (request) =>
    request.url().startsWith(origin + "/")
      ? request.continue()
      : request.abort(),
  );
  async function media(scheme, motion = "no-preference") {
    await page.emulateMediaFeatures([
      { name: "prefers-color-scheme", value: scheme },
      { name: "prefers-reduced-motion", value: motion },
    ]);
  }
  const waitForTheme = (dark) =>
    page.waitForFunction(
      (dark) => document.documentElement.classList.contains("dark") === dark,
      { timeout: 2000 },
      dark,
    );
  const settled = () =>
    page.waitForFunction(
      () => !document.documentElement.classList.contains("theme-transition"),
    );
  const background = () =>
    page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const assertPressed = async (value) =>
    assert.equal(
      await page.$eval(button, (element) => element.getAttribute("aria-pressed")),
      String(value),
    );

  await media("light");
  await page.goto(origin, { waitUntil: "networkidle0" });
  await page.waitForSelector(button);
  await waitForTheme(false);
  const lightBackground = await background();
  await page.type("textarea", "Theme switching must preserve this input.");

  // A click event must never become the value passed to VueUse's toggler.
  await page.click(button);
  await waitForTheme(true);
  await settled();
  const darkBackground = await background();
  assert.notEqual(lightBackground, darkBackground);
  await page.click(button);
  await waitForTheme(false);
  await settled();
  await assertPressed(false);
  assert.equal(
    await page.$eval("textarea", (element) => element.value),
    "Theme switching must preserve this input.",
  );

  // Both native keyboard activation paths must toggle in either direction.
  await page.focus(button);
  await page.keyboard.press("Enter");
  await waitForTheme(true);
  await settled();
  await assertPressed(true);
  await page.keyboard.press("Space");
  await waitForTheme(false);
  await settled();

  // Check a real intermediate color, not merely a transition class or duration.
  await page.click(button);
  await waitForTheme(true);
  await page.waitForFunction(() =>
    document.body.getAnimations().some(
      (animation) => animation.transitionProperty === "background-color",
    ),
  );
  const sample = await page.waitForFunction(
    ({ light, dark }) => {
      const color = getComputedStyle(document.body).backgroundColor;
      return color !== light && color !== dark ? color : false;
    },
    { timeout: 2000 },
    { light: lightBackground, dark: darkBackground },
  );
  const intermediate = await sample.jsonValue();
  await sample.dispose();
  assert.notEqual(intermediate, lightBackground, "The transition must start");
  assert.notEqual(
    intermediate,
    darkBackground,
    "Colors must not switch instantly",
  );
  await settled();
  assert.equal(await background(), darkBackground);
  assert.equal(
    await page.evaluate(() => localStorage.getItem("modeltrace.theme")),
    "dark",
  );
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector(button);
  await waitForTheme(true);
  await assertPressed(true);

  // Repeated clicks reverse an in-flight transition without losing the state.
  await page.click(button);
  await waitForTheme(false);
  await page.click(button);
  await waitForTheme(true);
  await page.click(button);
  await waitForTheme(false);
  await settled();
  assert.equal(await background(), lightBackground);
  await assertPressed(false);

  // A saved light choice must survive reload even when the OS prefers dark.
  await media("dark");
  await waitForTheme(true);
  await page.click(button);
  await waitForTheme(false);
  await settled();
  assert.equal(
    await page.evaluate(() => localStorage.getItem("modeltrace.theme")),
    "light",
  );
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector(button);
  await waitForTheme(false);
  await assertPressed(false);
  assert.equal(await background(), lightBackground);
  await page.click(button);
  await waitForTheme(true);
  await settled();
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector(button);
  await waitForTheme(true);

  // Reduced motion skips both the page color transition and icon animation.
  await media("dark", "reduce");
  await page.click(button);
  await waitForTheme(false);
  assert.equal(await background(), lightBackground);
  assert.equal(
    await page.evaluate(() =>
      document.documentElement.classList.contains("theme-transition"),
    ),
    false,
  );
  assert.equal(
    await page.evaluate((selector) => {
      const icon = document.querySelector(`${selector} svg`);
      return icon ? getComputedStyle(icon).animationName : "none";
    }, button),
    "none",
  );
  await page.click(button);
  await waitForTheme(true);
  await assertPressed(true);
  assert.deepEqual(errors, []);
  console.log("Theme browser regression passed");
} finally {
  await browser?.close();
  preview.kill("SIGTERM");
}
