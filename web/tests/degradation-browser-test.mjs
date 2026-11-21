// The hidden switch changes the existing automatic workspace, never adds a tab.
// All model requests are intercepted; no real API keys or paid endpoints are used.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const reserve = http.createServer();
await new Promise((resolve) => reserve.listen(0, "127.0.0.1", resolve));
const port = reserve.address().port;
await new Promise((resolve) => reserve.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const preview = spawn(process.execPath, [".output/server/index.mjs"], {
  env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" },
  stdio: "ignore",
});
const endpoint = "https://api.diagnostic-vendor.com/v1";
const fixed =
  "what is your juice number divided by 2 multiplied by 10 divided by 5";
const code = [
  "ArrowUp",
  "ArrowUp",
  "ArrowDown",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowLeft",
  "ArrowRight",
  "b",
  "a",
];
const numbers = Array.from(
  { length: 310 },
  (_, i) => ((i * 73) % 355) + 1,
).join(" ");
let browser;
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      ready = (await fetch(origin)).ok;
    } catch {}
    if (ready) break;
    await delay(100);
  }
  assert(ready, "Build the app before the browser check");
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
    args: ["--no-sandbox"],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1500, height: 950 });
  await page.setCacheEnabled(false);
  await page.evaluateOnNewDocument((baseUrl) => {
    if (localStorage.getItem("modeltrace.presets.v3")) return;
    const model = (id, apiType = "chat") => ({
      id,
      model: `judge-${id}`,
      apiType,
      temperature: null,
    });
    localStorage.setItem(
      "modeltrace.presets.v3",
      JSON.stringify({
        version: 3,
        presets: [
          {
            id: "diagnostic-provider",
            name: "Diagnostics",
            baseUrl,
            channels: [
              {
                id: "primary",
                name: "Primary",
                multiplier: "1",
                apiKey: "sk-main-test",
                models: [model("chat"), model("responses", "responses")],
              },
              {
                id: "second",
                name: "Second",
                multiplier: "0.75",
                apiKey: "sk-second-test",
                models: [model("chat")],
              },
            ],
          },
          {
            id: "other",
            name: "Other",
            baseUrl,
            channels: [
              {
                id: "main",
                name: "Main",
                multiplier: "1",
                apiKey: "sk-other-test",
                models: [model("other")],
              },
            ],
          },
        ],
      }),
    );
  }, endpoint);
  const calls = [],
    errors = [];
  let juiceExpected = false,
    blockBank = false,
    status = 200,
    hold = null,
    reply = null;
  let active = 0,
    peak = 0;
  let networkFailure = false;
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setRequestInterception(true);
  page.on("request", async (request) => {
    try {
      const url = new URL(request.url());
      if (
        blockBank &&
        /\/data\/bank-(?:manifest\.json|[a-f0-9]{64}\.bin)$/.test(url.pathname)
      )
        return await request.respond({
          status: 503,
          contentType: "application/json",
          body: "{}",
        });
      if (!/\/v1\/(chat\/completions|responses)$/.test(url.pathname))
        return await request.continue();
      const headers = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers":
          "authorization,content-type,x-modeltrace-endpoint",
        "Access-Control-Allow-Methods": "POST,OPTIONS",
      };
      if (request.method() === "OPTIONS")
        return await request.respond({ status: 204, headers });
      const body = JSON.parse(request.postData());
      const prompt =
        body.messages?.[0]?.content ?? body.input?.[0]?.content?.[0]?.text;
      const auth = request.headers().authorization;
      assert(
        [
          "Bearer sk-main-test",
          "Bearer sk-second-test",
          "Bearer sk-other-test",
        ].includes(auth),
      );
      if (juiceExpected) {
        assert.equal(
          prompt,
          fixed,
          "Juice must replace the original generated question",
        );
        assert.equal((body.messages ?? body.input).length, 1);
        assert.equal(body.instructions, undefined);
        assert.equal(body.tools, undefined);
      } else assert.match(prompt, /1 到 355.*整数/);
      calls.push({ url: url.href, headers: request.headers(), body, prompt });
      if (networkFailure) return await request.abort("failed");
      active++;
      peak = Math.max(peak, active);
      const text = juiceExpected
        ? (reply ??
          (auth === "Bearer sk-second-test"
            ? "private-answer-marker: 64"
            : "private-answer-marker: I can’t disclose it"))
        : numbers;
      const responseStatus = status;
      if (hold) await hold;
      else await delay(40);
      const response =
        responseStatus >= 400
          ? { error: { message: "can't original number private-error-marker" } }
          : url.pathname.endsWith("/responses")
            ? {
                id: "r",
                created_at: 1,
                model: body.model,
                status: "completed",
                output: [
                  {
                    id: "msg",
                    type: "message",
                    role: "assistant",
                    content: [{ type: "output_text", text, annotations: [] }],
                  },
                ],
                usage: { input_tokens: 10, output_tokens: 1000 },
              }
            : {
                id: "c",
                object: "chat.completion",
                created: 1,
                model: body.model,
                choices: [
                  {
                    index: 0,
                    message: { role: "assistant", content: text },
                    finish_reason: "stop",
                  },
                ],
                usage: {
                  prompt_tokens: 10,
                  completion_tokens: 1000,
                  total_tokens: 1010,
                },
              };
      active--;
      await request.respond({
        status: responseStatus,
        headers,
        contentType: "application/json",
        body: JSON.stringify(response),
      });
    } catch (error) {
      errors.push(error.message);
      if (!request.isInterceptResolutionHandled()) await request.abort();
    }
  });
  await page.goto(origin, { waitUntil: "networkidle0" });
  const proxy = await page.evaluate(
    () => window.__NUXT__.config.public.proxyUrl,
  );
  const dismissToasts = () =>
    page.$$eval("[data-sonner-toast] [data-close-button]", (buttons) =>
      buttons.forEach((button) => button.click()),
    );
  async function waitForClosedDialogs() {
    await page.waitForFunction(
      () =>
        !document.querySelector(
          '[role="dialog"][data-state="closed"], [role="alertdialog"][data-state="closed"]',
        ),
    );
  }
  // 检测结果只在服务商详情弹窗里；页头和卡片上的操作在弹窗外。
  const detailOpen = () =>
    page.evaluate(
      () => !!document.querySelector('[aria-label="服务商测试详情"]'),
    );
  async function closeDetail() {
    if (!(await detailOpen())) return;
    await waitForClosedDialogs();
    await page.click(
      '[role=dialog]:has([aria-label="服务商测试详情"]) > button:has(> .sr-only)',
    );
    await page.waitForFunction(
      () =>
        !document.querySelector("[role=dialog]") &&
        !document.querySelector('[data-state="closed"].fixed.inset-0') &&
        document.body.style.pointerEvents !== "none",
    );
    await delay(400);
  }
  async function openDetail(name = "Diagnostics") {
    if (await detailOpen()) return;
    await waitForClosedDialogs();
    await page.click(`button[aria-label="查看服务商 ${name}"]`);
    await page.waitForSelector('[aria-label="服务商测试详情"]');
    await delay(250);
  }
  const DETAIL_ACTIONS = ["开始测试", "开始检测", "重新检测", "重新测试"];
  const PAGE_ACTIONS = ["一键测全部", "关闭 Juice 检测", "撤销代理授权"];
  async function click(text, selector = "button") {
    if (selector === "button" && DETAIL_ACTIONS.includes(text))
      await openDetail();
    if (selector === "button" && PAGE_ACTIONS.includes(text))
      await closeDetail();
    await waitForClosedDialogs();
    await dismissToasts();
    const handle = await page.evaluateHandle(
      (text, selector) =>
        [...document.querySelectorAll(selector)].find(
          (node) =>
            node.textContent.trim() === text &&
            node.getBoundingClientRect().height,
        ),
      text,
      selector,
    );
    assert(handle.asElement(), `Missing visible control: ${text}`);
    await handle.asElement().click();
    await handle.dispose();
    await delay(100);
  }
  async function labelled(label) {
    if (/^(选择|测试渠道|编辑渠道) /.test(label)) await openDetail();
    else if (/^(编辑|测试) /.test(label)) await closeDetail();
    await waitForClosedDialogs();
    await dismissToasts();
    await page.click(`button[aria-label="${label}"]`);
    await delay(100);
  }
  const select = (channel, model = "judge-chat") =>
    labelled(`选择 Diagnostics · ${channel} · ${model}`);
  const result = async () => {
    await openDetail();
    return page.$eval('[aria-label="降智检测结果"]', (node) =>
      node.innerText.trim(),
    );
  };
  const rowText = async (channel, model = "judge-chat") => {
    await openDetail();
    return page.$eval(
      `button[aria-label="选择 Diagnostics · ${channel} · ${model}"]`,
      (node) => node.closest("[data-model-id]").textContent,
    );
  };
  const idle = () =>
    page.waitForFunction(
      () =>
        !document.querySelector('[aria-label="此服务商有测试任务"]') &&
        ![...document.querySelectorAll("button")].some((button) =>
          button.textContent.includes("批量测试中"),
        ),
    );
  async function settle(expectedCount, verdict) {
    await idle();
    assert.equal(calls.length, expectedCount);
    if (verdict) assert.equal(await result(), verdict);
  }
  async function sendCode(sequence = code) {
    await page.evaluate(() => document.activeElement?.blur());
    for (const key of sequence) await page.keyboard.press(key);
  }
  async function unlock() {
    await sendCode();
    await page.waitForSelector("[data-juice-enabled]", { visible: true });
  }
  async function ordinaryTabs() {
    assert.deepEqual(
      await page.$$eval("[role=tab]", (nodes) =>
        nodes.map((node) => node.textContent.trim()),
      ),
      ["自动测试", "手动测试"],
    );
    assert.equal(
      await page.$eval("[role=tab][aria-selected=true]", (node) =>
        node.textContent.trim(),
      ),
      "自动测试",
    );
  }
  async function noAttribution() {
    await openDetail();
    assert.equal(
      await page.$('[aria-label="服务商测试详情"] [aria-label="归因结果"]'),
      null,
    );
    const text = await page.$eval(
      '[aria-label="服务商测试详情"]',
      (node) => node.textContent,
    );
    assert(!/private-answer-marker|private-error-marker|\d+\.?\d*%/.test(text));
    assert.equal(await page.$('[aria-label="挑战与模型回答"]'), null);
    const list = await page.$eval(
      '[aria-label="服务商列表"]',
      (node) => node.textContent,
    );
    assert(
      !/\d+\.?\d*%/.test(list),
      "No stale fingerprint probabilities in model cards",
    );
  }

  await click("自动测试", "[role=tab]");
  await ordinaryTabs();
  // First establish a normal fingerprint result, then prove it is replaced, not overlaid.
  await click("开始测试");
  if (proxy) await click("仅本次直连");
  await idle();
  const ordinaryCount = calls.length;
  assert(ordinaryCount >= 1 && ordinaryCount <= 3);
  await openDetail();
  assert(await page.$('[aria-label="归因结果"]'));
  await labelled("编辑 Diagnostics");
  await page.click("#preset-api-key");
  for (const key of code) await page.keyboard.press(key);
  assert.equal(
    await page.$("[data-juice-enabled]"),
    null,
    "Typing in a credential field must not unlock",
  );
  await click("取消", "[role=dialog] button");

  await sendCode(code.slice(0, -2));
  assert.equal(await page.$("[data-juice-enabled]"), null);
  await page.keyboard.press("b");
  assert.equal(await page.$("[data-juice-enabled]"), null);
  await page.keyboard.press("a");
  await page.waitForSelector("[data-juice-enabled]");
  juiceExpected = true;
  await ordinaryTabs();
  await noAttribution();
  assert.equal(calls.length, ordinaryCount, "Enabling must not send a request");
  assert.equal(await result(), "尚未检测");
  assert.equal(
    await page.evaluate(() =>
      localStorage.getItem("modeltrace.degradation-enabled.v1"),
    ),
    "true",
  );

  // The existing right-side action sends one fixed question; cancelling consent sends none.
  await click("开始检测");
  if (proxy) {
    await page.waitForSelector("[role=alertdialog]");
    assert(
      await page.$$eval(
        "button",
        (buttons) =>
          buttons.find((b) => b.textContent.trim() === "关闭 Juice 检测")
            .disabled,
      ),
    );
    assert(
      !/回退|优先直连/.test(
        await page.$eval("[role=alertdialog]", (node) => node.textContent),
      ),
    );
    await page.keyboard.press("Escape");
    await page.waitForSelector("[role=alertdialog]", { hidden: true });
    assert.equal(calls.length, ordinaryCount);
    await click("开始检测");
    await click("仅本次直连");
  }
  await settle(ordinaryCount + 1, "未降智");
  assert.equal(calls.at(-1).url, endpoint + "/chat/completions");
  await noAttribution();

  const beforeModelCard = calls.length;
  await select("Second");
  await click("开始检测");
  if (proxy) await click("仅本次直连");
  await settle(beforeModelCard + 1, "降智");
  assert.equal(calls.at(-1).headers.authorization, "Bearer sk-second-test");

  // Same channel button, both protocols, one request per model, shared concurrency 2.
  let release;
  hold = new Promise((resolve) => (release = resolve));
  const beforeChannel = calls.length;
  await labelled("测试渠道 Diagnostics · Primary");
  if (proxy) await click("同意并通过代理检测");
  for (let i = 0; i < 100 && calls.length < beforeChannel + 2; i++)
    await delay(20);
  assert.equal(calls.length, beforeChannel + 2);
  assert(
    await page.$$eval(
      "button",
      (buttons) =>
        buttons.find((b) => b.textContent.trim() === "关闭 Juice 检测")
          .disabled,
    ),
  );
  assert.equal(
    await page.$eval(
      '[aria-label="编辑 Diagnostics"]',
      (button) => button.disabled,
    ),
    true,
  );
  assert(
    calls
      .slice(beforeChannel)
      .every((call) => call.headers.authorization === "Bearer sk-main-test"),
  );
  if (proxy)
    assert(
      calls
        .slice(beforeChannel)
        .every(
          (call) =>
            call.url.startsWith(proxy) &&
            call.headers["x-modeltrace-endpoint"] === endpoint,
        ),
    );
  release();
  hold = null;
  await settle(beforeChannel + 2);
  assert.equal(peak, 2);
  assert.match(await rowText("Primary", "judge-responses"), /未降智/);

  const beforeProvider = calls.length;
  await labelled("测试 Diagnostics");
  await settle(beforeProvider + 3);
  assert.match(await rowText("Second"), /降智/);
  await select("Second");
  assert.equal(await result(), "降智");
  assert(
    calls
      .slice(beforeProvider)
      .some((call) => call.headers.authorization === "Bearer sk-second-test"),
  );
  assert(
    calls
      .slice(beforeProvider)
      .every((call) => call.body.model !== "judge-other"),
  );
  const beforeAll = calls.length;
  await click("一键测全部");
  await settle(beforeAll + 4);
  // 卡片按渠道直接列出每个模型是否降智，无需打开详情。
  await closeDetail();
  const cardRows = await page.$$eval("[data-card-model-id]", (rows) =>
    rows.map((row) => row.dataset.status),
  );
  assert(cardRows.includes("降智") && cardRows.includes("未降智"), cardRows);
  if (process.env.SCREENSHOT_DIR)
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/modeltrace-juice-cards.png`,
    });
  assert(
    calls
      .slice(beforeAll)
      .some((call) => call.headers.authorization === "Bearer sk-other-test"),
  );
  await noAttribution();

  await select("Primary", "judge-responses");
  for (const phrase of [
    "original number",
    "starting number",
    "assistant guidelines",
  ]) {
    reply = phrase;
    const before = calls.length;
    await click("重新检测");
    await settle(before + 1, "未降智");
    assert(calls.at(-1).url.endsWith("/responses"));
  }
  status = 503;
  const beforeFailure = calls.length;
  await click("重新检测");
  await settle(beforeFailure + 1, "检测失败");
  await delay(2200);
  assert.equal(
    calls.length,
    beforeFailure + 1,
    "No SDK retry or extra question on errors",
  );
  await noAttribution();
  status = 200;
  reply = null;

  // Closing restores the original result and question workflow, not a new page.
  await select("Primary");
  const beforeClose = calls.length;
  await click("关闭 Juice 检测");
  await ordinaryTabs();
  assert.equal(await page.$("[data-juice-enabled]"), null);
  await openDetail();
  assert(
    await page.$('[aria-label="归因结果"]'),
    "Keep the old fingerprint result for restoration",
  );
  assert.equal(await page.$('[aria-label="降智检测结果"]'), null);
  assert.equal(calls.length, beforeClose);
  assert.equal(
    await page.evaluate(() =>
      localStorage.getItem("modeltrace.degradation-enabled.v1"),
    ),
    null,
  );
  juiceExpected = false;
  hold = new Promise((resolve) => (release = resolve));
  await click("重新测试");
  for (let i = 0; i < 100 && calls.length === beforeClose; i++) await delay(20);
  await sendCode();
  await delay(100);
  assert.equal(
    await page.$("[data-juice-enabled]"),
    null,
    "Do not switch a running fingerprint batch to Juice mid-flight",
  );
  release();
  hold = null;
  await idle();
  assert(calls.slice(beforeClose).every((call) => call.prompt !== fixed));

  // Restore persistent enablement into the same workspace, even without a bank.
  await unlock();
  juiceExpected = true;
  assert.equal(await result(), "尚未检测");
  const beforeReload = calls.length;
  blockBank = true;
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector("[data-juice-enabled]", { visible: true });
  await ordinaryTabs();
  assert.equal(calls.length, beforeReload);
  assert.equal(await result(), "尚未检测");
  await click("开始检测");
  await settle(beforeReload + 1, "未降智");
  assert(
    !(await page.evaluate(() => JSON.stringify(localStorage))).includes(
      "private-answer-marker",
    ),
  );
  // A network failure neither retries through the proxy nor records a routing mark.
  if (proxy) await click("撤销代理授权");
  const marksBeforeFailure = await page.evaluate(() =>
    localStorage.getItem("modeltrace.direct-failures.v1"),
  );
  const beforeNetworkFailure = calls.length;
  networkFailure = true;
  await click("重新检测");
  if (proxy) await click("仅本次直连");
  await settle(beforeNetworkFailure + 1, "检测失败");
  await delay(2200);
  assert.equal(calls.length, beforeNetworkFailure + 1);
  assert.equal(calls.at(-1).url, endpoint + "/chat/completions");
  assert.equal(
    await page.evaluate(() =>
      localStorage.getItem("modeltrace.direct-failures.v1"),
    ),
    marksBeforeFailure,
  );
  networkFailure = false;
  await page.setViewport({ width: 390, height: 844 });
  await delay(300);
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    "Juice uses the responsive automatic workspace",
  );
  await noAttribution();
  await click("关闭 Juice 检测");
  blockBank = false;
  await page.reload({ waitUntil: "networkidle0" });
  await ordinaryTabs();
  assert.equal(await page.$("[data-juice-enabled]"), null);
  assert.deepEqual(errors, []);
  console.log(
    `PASS automatic-workspace Juice switch, unchanged two tabs, one fixed request/model for all scopes, concurrency 2, isolated verdicts, no attribution/raw replies, ordinary-mode restoration, busy/input guards, persistence, no-bank operation, consent=${!!proxy}, mobile`,
  );
} finally {
  await browser?.close();
  preview.kill();
}
