// Browser regression: fetch upstream models, batch-select them and test an
// Anthropic Messages model. Only a local mock API is used.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { useLowConfidenceBank } from "./browser-bank-fixture.mjs";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const calls = [];
const numbers = Array.from(
  { length: 310 },
  (_, i) => ((i * 73) % 355) + 1,
).join(" ");
const openaiModels = [
  "gpt-alpha",
  "gpt-beta",
  "gpt-gamma",
  "text-embedding-x",
  "claude-relay",
];
const anthropicPages = {
  "": { data: [{ id: "claude-two" }], has_more: true, last_id: "claude-two" },
  "claude-two": { data: [{ id: "claude-one" }], has_more: false },
};
const mock = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  // A typical relay allowlist: it does NOT include the official-only
  // anthropic-dangerous-direct-browser-access header.
  res.setHeader(
    "Access-Control-Allow-Headers",
    "authorization,content-type,x-api-key,anthropic-version",
  );
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  if (req.method === "OPTIONS") return res.writeHead(204).end();
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const url = new URL(req.url, "http://mock");
  calls.push({
    method: req.method,
    path: url.pathname,
    search: url.search,
    auth: req.headers.authorization,
    key: req.headers["x-api-key"],
    version: req.headers["anthropic-version"],
    body: raw ? JSON.parse(raw) : null,
  });
  res.setHeader("Content-Type", "application/json");
  // A separate OpenAI-style root, like a vendor's /v1 next to its /anthropic.
  if (req.method === "GET" && url.pathname === "/alt/v1/models")
    return res.end(JSON.stringify({ data: [{ id: "alt-model" }] }));
  if (req.method === "GET" && url.pathname === "/v1/models") {
    // Like vendor Anthropic-compatible roots that have no model list.
    if (req.headers["x-api-key"] === "sk-404")
      return res
        .writeHead(404)
        .end(JSON.stringify({ error: { message: "not found" } }));
    if (req.headers["x-api-key"])
      return res.end(
        JSON.stringify(anthropicPages[url.searchParams.get("after_id") ?? ""]),
      );
    if (req.headers.authorization !== "Bearer sk-up")
      return res
        .writeHead(401)
        .end(JSON.stringify({ error: { message: "bad key sk-wrong" } }));
    return res.end(
      JSON.stringify({ object: "list", data: openaiModels.map((id) => ({ id })) }),
    );
  }
  if (req.method === "POST" && url.pathname === "/v1/messages") {
    const body = JSON.parse(raw);
    return res.end(
      JSON.stringify({
        id: "msg_mock",
        type: "message",
        role: "assistant",
        model: body.model,
        content: [{ type: "text", text: numbers }],
        stop_reason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 1000 },
      }),
    );
  }
  res.writeHead(404).end(JSON.stringify({ error: { message: "unexpected" } }));
});
await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
const api = `http://127.0.0.1:${mock.address().port}/v1`;
const reserve = http.createServer();
await new Promise((resolve) => reserve.listen(0, "127.0.0.1", resolve));
const port = reserve.address().port;
await new Promise((resolve) => reserve.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const preview = spawn(process.execPath, [".output/server/index.mjs"], {
  cwd: fileURLToPath(new URL("../", import.meta.url)),
  env: {
    ...process.env,
    PORT: String(port),
    HOST: "127.0.0.1",
    NUXT_PUBLIC_PROXY_URL: "",
  },
  stdio: "ignore",
});
let browser;
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(origin)).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(100);
  }
  assert(ready, "Build the app before running test:upstream");
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
    args: ["--no-sandbox"],
  });
  const page = await browser.newPage();
  await useLowConfidenceBank(page);
  await page.setViewport({ width: 1400, height: 950 });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(origin, { waitUntil: "networkidle0" });

  async function click(text, selector = "button") {
    await delay(120);
    const node = await page.evaluateHandle(
      (text, selector) =>
        [...document.querySelectorAll(selector)].find(
          (node) =>
            node.textContent.trim() === text &&
            node.getBoundingClientRect().height,
        ),
      text,
      selector,
    );
    assert(node.asElement(), `Missing ${selector}: ${text}`);
    await node.asElement().click();
    await node.dispose();
    await delay(200);
  }
  const fill = (selector, value) =>
    page.$eval(
      selector,
      (element, value) => {
        element.value = value;
        element.dispatchEvent(new Event("input", { bubbles: true }));
      },
      value,
    );
  const listed = () =>
    page.$$eval('[aria-label="上游模型列表"] label', (rows) =>
      rows.map((row) => ({
        id: row.querySelector("span").textContent.trim(),
        checked: row.querySelector("input").checked,
        disabled: row.querySelector("input").disabled,
      })),
    );
  const modelInputs = () =>
    page.$$eval('[aria-label="模型配置列表"] input', (inputs) =>
      inputs.map((input) => input.value),
    );
  const panelText = () =>
    page.$eval("#upstream-model-panel", (node) => node.textContent);
  const saved = () =>
    page.evaluate(() =>
      JSON.parse(localStorage.getItem("modeltrace.presets.v3")),
    );

  await click("自动测试", "[role=tab]");
  await click("添加服务商");
  await page.waitForSelector("#preset-name");
  await fill("#preset-name", "Upstream");
  await click("从上游获取");
  await page.waitForSelector("#upstream-model-panel");

  // Inputs are validated before any request.
  await click("获取模型列表");
  assert.match(await panelText(), /请先填写有效的 Endpoint/);
  await fill("#preset-base-url", api);
  await click("获取模型列表");
  assert.match(await panelText(), /请先填写此渠道的 API Key/);
  assert.equal(calls.length, 0);

  // HTTP errors are shown with the status and without the key.
  await fill("#preset-api-key", "sk-wrong");
  await click("获取模型列表");
  await page.waitForFunction(() =>
    document.querySelector("#upstream-model-panel")?.textContent.includes("HTTP 401"),
  );
  assert(!(await panelText()).includes("sk-wrong"), "Key must be redacted");

  await fill("#preset-api-key", "sk-up");
  await click("获取模型列表");
  await page.waitForSelector('[aria-label="上游模型列表"]');
  assert.deepEqual(
    calls.at(-1),
    {
      method: "GET",
      path: "/v1/models",
      search: "",
      auth: "Bearer sk-up",
      key: undefined,
      version: undefined,
      body: null,
    },
  );
  assert.deepEqual(
    (await listed()).map((row) => row.id),
    [...openaiModels].sort(),
  );
  assert.match(await panelText(), /共 5 个/);

  // Filter, select all matches, then deselect one.
  await fill('input[aria-label="筛选上游模型"]', "gpt");
  assert.deepEqual(
    (await listed()).map((row) => row.id),
    ["gpt-alpha", "gpt-beta", "gpt-gamma"],
  );
  await click("全选筛选结果");
  assert((await listed()).every((row) => row.checked));
  await page.click('[aria-label="上游模型列表"] li:nth-child(2) input');
  assert.match(await panelText(), /已选 2/);
  await click("加入所选（2）");
  // The initially empty first row is filled, not left blank.
  assert.deepEqual(await modelInputs(), ["gpt-alpha", "gpt-gamma"]);

  // Already-added models stay checked and disabled.
  await fill('input[aria-label="筛选上游模型"]', "");
  const rows = await listed();
  for (const id of ["gpt-alpha", "gpt-gamma"])
    assert.deepEqual(
      rows.find((row) => row.id === id),
      { id, checked: true, disabled: true },
    );
  assert.match(await panelText(), /还可添加 48/);

  // A relay's OpenAI-style list mixes vendors: add a Claude ID from the same
  // list as Anthropic Messages, without refetching.
  const listingCalls = calls.length;
  await fill('input[aria-label="筛选上游模型"]', "claude");
  await page.click('[aria-label="上游模型列表"] li:nth-child(1) input');
  await page.click("#upstream-add-as");
  await click("Anthropic Messages", "[role=option]");
  await click("加入所选（1）");
  assert.equal(calls.length, listingCalls, "Changing add-as must not refetch");
  assert.deepEqual(await modelInputs(), ["gpt-alpha", "gpt-gamma", "claude-relay"]);
  await fill('input[aria-label="筛选上游模型"]', "");

  // Anthropic list interface: a missing /models explains what to do next.
  await page.click("#upstream-list-style");
  await click("Anthropic（x-api-key）", "[role=option]");
  assert.match(await panelText(), /\/v1\/models/);
  await fill("#preset-api-key", "sk-404");
  await click("重新获取");
  await page.waitForFunction(() =>
    document.querySelector("#upstream-model-panel")?.textContent.includes("不提供模型列表"),
  );
  assert.match(await panelText(), /切换为「OpenAI 兼容」重试/);
  assert.match(await panelText(), /列表地址/);
  await fill("#preset-api-key", "sk-up");

  // List endpoint override: only the listing uses it; validated first.
  const mockRoot = api.replace(/\/v1$/, "");
  await page.click("#upstream-list-style");
  await click("OpenAI 兼容（Bearer）", "[role=option]");
  const beforeOverride = calls.length;
  await fill("#upstream-list-endpoint", `${mockRoot}/alt/v1/models`);
  await click("重新获取");
  assert.match(await panelText(), /不要包含 \/models/);
  await fill("#upstream-list-endpoint", `${mockRoot}/alt/v1?x=1`);
  await click("重新获取");
  assert.match(await panelText(), /列表地址需为有效/);
  assert.equal(calls.length, beforeOverride, "Invalid override must not request");
  await fill("#upstream-list-endpoint", `${mockRoot}/alt/v1/`);
  assert.match(await panelText(), new RegExp(`${mockRoot}/alt/v1/models`));
  await click("重新获取");
  await page.waitForFunction(() =>
    document.querySelector("#upstream-model-panel")?.textContent.includes("共 1 个"),
  );
  assert.deepEqual(
    [calls.at(-1).path, calls.at(-1).auth, calls.at(-1).key],
    ["/alt/v1/models", "Bearer sk-up", undefined],
  );
  assert.deepEqual((await listed()).map((row) => row.id), ["alt-model"]);
  await fill("#upstream-list-endpoint", "");
  await page.click("#upstream-list-style");
  await click("Anthropic（x-api-key）", "[role=option]");

  // Anthropic list interface: x-api-key + Bearer, pagination, and add-as
  // follows it to Anthropic Messages automatically.
  await click("重新获取");
  await page.waitForFunction(() =>
    document.querySelector("#upstream-model-panel")?.textContent.includes("共 2 个"),
  );
  const listing = calls.slice(-2);
  assert.deepEqual(
    listing.map((call) => [call.search, call.key, call.version, call.auth]),
    [
      ["?limit=1000", "sk-up", "2023-06-01", "Bearer sk-up"],
      ["?limit=1000&after_id=claude-two", "sk-up", "2023-06-01", "Bearer sk-up"],
    ],
  );
  await page.click('[aria-label="上游模型列表"] li:nth-child(1) input');
  await click("加入所选（1）");
  assert.deepEqual(await modelInputs(), [
    "gpt-alpha",
    "gpt-gamma",
    "claude-relay",
    "claude-one",
  ]);
  await click("保存", "[role=dialog] button");
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
  const models = (await saved()).presets[0].channels[0].models;
  assert.deepEqual(
    models.map((model) => [model.model, model.apiType]),
    [
      ["gpt-alpha", "chat"],
      ["gpt-gamma", "chat"],
      ["claude-relay", "anthropic"],
      ["claude-one", "anthropic"],
    ],
  );

  // Run the Anthropic model end to end in the browser (CORS + headers).
  const before = calls.length;
  await page.click('button[aria-label="查看服务商 Upstream"]');
  await page.waitForSelector('[aria-label="服务商测试详情"]');
  await delay(250);
  await page.click('button[aria-label="选择 Upstream · 默认渠道 · claude-one"]');
  await delay(250);
  assert.match(
    await page.$eval('[aria-label="服务商测试详情"]', (n) => n.textContent),
    /Anthropic Messages/,
  );
  await click("开始测试");
  await page.waitForFunction(
    (before) => !document.querySelector('[aria-label="此服务商有测试任务"]'),
    { timeout: 30000 },
    before,
  );
  const runs = calls.slice(before);
  assert(runs.length >= 1, "Anthropic test must send requests");
  for (const call of runs) {
    assert.equal(call.method, "POST");
    assert.equal(call.path, "/v1/messages");
    assert.equal(call.key, "sk-up");
    assert.equal(call.version, "2023-06-01");
    assert.equal(call.auth, "Bearer sk-up");
    assert.equal(call.body.model, "claude-one");
    assert.equal(call.body.max_tokens, 4096);
  }
  assert.match(
    await page.$eval(
      'button[aria-label="选择 Upstream · 默认渠道 · claude-one"]',
      (element) => element.closest("[data-model-id]").textContent,
    ),
    /已完成/,
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS upstream model listing (validation, redacted errors, filter/select/dedupe, Anthropic pagination) and browser Anthropic Messages test",
  );
} finally {
  await browser?.close();
  preview.kill();
  await new Promise((resolve) => mock.close(resolve));
}
