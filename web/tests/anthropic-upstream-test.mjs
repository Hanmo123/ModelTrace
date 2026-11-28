// Anthropic protocol support and upstream model listing, without network or browser.
import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { build } from "esbuild";
import worker from "../../worker/src/index.mjs";

async function moduleFrom(contents, stubs = {}) {
  const output = await build({
    stdin: { contents, resolveDir: process.cwd(), loader: "ts" },
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    plugins: [
      {
        name: "aliases",
        setup(build) {
          const names = Object.keys(stubs);
          if (names.length)
            build.onResolve(
              {
                filter: new RegExp(
                  `^(${names.map((n) => n.replace(/[/@]/g, "\\$&")).join("|")})$`,
                ),
              },
              (args) => ({ path: args.path, namespace: "stub" }),
            );
          build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents: stubs[args.path],
            loader: "js",
          }));
          build.onResolve({ filter: /^@\// }, (args) =>
            build.resolve(resolve("app", args.path.slice(2)), {
              kind: args.kind,
              resolveDir: args.resolveDir,
            }),
          );
        },
      },
    ],
  });
  return import(
    `data:text/javascript;base64,${Buffer.from(output.outputFiles[0].contents).toString("base64")}`
  );
}

const { listUpstreamModels, extractModelIds } = await moduleFrom(
  `export * from './app/lib/upstream-models';`,
);
const { decodePresets, encodePresets, API_TYPES } = await moduleFrom(
  `export * from './app/lib/providers';`,
);
const { decodeDirectFailures } = await moduleFrom(
  `export * from './app/lib/direct-routing';`,
);
const { terminalCommand, extractTerminalAnswer } = await moduleFrom(
  `export * from './app/lib/terminal-commands';`,
);

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
function recorder(responses) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), headers: { ...init.headers } });
    const next = responses.shift();
    return typeof next === "function" ? next() : json(next);
  };
  return { calls, fetch };
}

test("OpenAI-style listing uses Bearer auth, dedupes, filters and sorts IDs", async () => {
  const { calls, fetch } = recorder([
    {
      object: "list",
      data: [
        { id: "gpt-b" },
        { id: "gpt-a" },
        { id: "gpt-a" },
        { id: "has space" },
        { id: "" },
        { name: "no-id" },
        "plain-string",
      ],
    },
  ]);
  const ids = await listUpstreamModels({
    baseUrl: "https://api.vendor.com/v1/",
    apiKey: "sk-test",
    apiType: "chat",
    fetch,
  });
  assert.deepEqual(ids, ["gpt-a", "gpt-b", "plain-string"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.vendor.com/v1/models");
  assert.equal(calls[0].headers.Authorization, "Bearer sk-test");
  assert.equal(calls[0].headers["x-api-key"], undefined);
});

test("Anthropic listing sends x-api-key + version, never Bearer, and follows pagination", async () => {
  const { calls, fetch } = recorder([
    {
      data: [{ id: "claude-b", type: "model" }],
      has_more: true,
      last_id: "claude-b",
    },
    { data: [{ id: "claude-a", type: "model" }], has_more: false },
  ]);
  const ids = await listUpstreamModels({
    baseUrl: "https://api.anthropic.com/v1",
    apiKey: "sk-ant",
    apiType: "anthropic",
    fetch,
  });
  assert.deepEqual(ids, ["claude-a", "claude-b"]);
  assert.equal(calls.length, 2);
  assert.equal(
    calls[0].url,
    "https://api.anthropic.com/v1/models?limit=1000",
  );
  assert.equal(
    calls[1].url,
    "https://api.anthropic.com/v1/models?limit=1000&after_id=claude-b",
  );
  for (const call of calls) {
    assert.equal(call.headers["x-api-key"], "sk-ant");
    assert.equal(call.headers["anthropic-version"], "2023-06-01");
    assert.equal(
      call.headers["anthropic-dangerous-direct-browser-access"],
      "true",
    );
    assert.equal(call.headers.Authorization, undefined);
  }
});

test("Anthropic-compatible relays: /v1 appended, both auth headers, no official CORS header", async () => {
  for (const [baseUrl, expected] of [
    ["https://api.deepseek.com/anthropic", "https://api.deepseek.com/anthropic/v1/models?limit=1000"],
    ["https://relay.example/", "https://relay.example/v1/models?limit=1000"],
    ["https://relay.example/v1/", "https://relay.example/v1/models?limit=1000"],
  ]) {
    const { calls, fetch } = recorder([{ data: [{ id: "claude-x" }] }]);
    await listUpstreamModels({ baseUrl, apiKey: "sk-relay", apiType: "anthropic", fetch });
    assert.equal(calls[0].url, expected);
    assert.equal(calls[0].headers["x-api-key"], "sk-relay");
    assert.equal(calls[0].headers.Authorization, "Bearer sk-relay");
    assert.equal(calls[0].headers["anthropic-version"], "2023-06-01");
    assert.equal(
      calls[0].headers["anthropic-dangerous-direct-browser-access"],
      undefined,
    );
  }
  // OpenAI-style roots are never rewritten.
  const { calls, fetch } = recorder([{ data: [{ id: "m" }] }]);
  await listUpstreamModels({
    baseUrl: "https://api.deepseek.com",
    apiKey: "sk",
    apiType: "chat",
    fetch,
  });
  assert.equal(calls[0].url, "https://api.deepseek.com/models");
});

test("listing errors carry the HTTP status and never echo the key", async () => {
  const { fetch } = recorder([
    () => json({ error: { message: "invalid key sk-secret-1" } }, 401),
  ]);
  await assert.rejects(
    listUpstreamModels({
      baseUrl: "https://api.vendor.com/v1",
      apiKey: "sk-secret-1",
      apiType: "chat",
      fetch,
    }),
    (error) =>
      error.statusCode === 401 &&
      !error.message.includes("sk-secret-1") &&
      error.message.includes("[已隐藏密钥]"),
  );
  assert.throws(() => extractModelIds({ object: "error" }), /不是模型列表/);
});

test("proxy listing targets the Worker and names the real endpoint", async () => {
  const { calls, fetch } = recorder([{ data: [{ id: "m" }] }]);
  await listUpstreamModels({
    baseUrl: "https://api.vendor.com/v1",
    apiKey: "sk",
    apiType: "responses",
    proxyURL: "https://relay.example/v1",
    fetch,
  });
  assert.equal(calls[0].url, "https://relay.example/v1/models");
  assert.equal(
    calls[0].headers["X-ModelTrace-Endpoint"],
    "https://api.vendor.com/v1",
  );
});

test("anthropic models survive config decoding and direct-failure marks", () => {
  assert.deepEqual([...API_TYPES], ["chat", "responses", "anthropic"]);
  const presets = [
    {
      id: "p",
      name: "Anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      channels: [
        {
          id: "c",
          name: "默认渠道",
          multiplier: "1",
          apiKey: "sk-ant",
          models: [
            { id: "m", model: "claude-x", apiType: "anthropic", temperature: null },
            { id: "bad", model: "other", apiType: "gemini", temperature: null },
          ],
        },
      ],
    },
  ];
  const [decoded] = decodePresets(encodePresets(presets), 3);
  assert.deepEqual(
    decoded.channels[0].models.map((m) => [m.model, m.apiType]),
    [["claude-x", "anthropic"]],
  );
  const marks = decodeDirectFailures(
    JSON.stringify({
      version: 1,
      failures: {
        x: { baseUrl: "https://a.example/v1", model: "claude-x", apiType: "anthropic" },
      },
    }),
  );
  assert.equal(marks.x.apiType, "anthropic");
});

test("runner sends Anthropic Messages requests with max_tokens and browser header", async () => {
  const stubs = {
    "@/lib/fingerprint": `export function parseNumbers(text) { return text.split(' '); }
      export function analyzeGlobalOutputs() { return { probability: 1 }; }`,
  };
  const { createApiRunner } = await moduleFrom(
    `export { createApiRunner } from './app/lib/api-runner';`,
    stubs,
  );
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    return json({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-4-6",
      content: [{ type: "text", text: Array(320).fill("42").join(" ") }],
      stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  };
  try {
    const runner = createApiRunner({
      bank: { value: { models: [] } },
      state: (_key, init) => ({ value: init() }),
      reactive: (value) => value,
      routing: {
        isDirectBlocked: () => false,
        markDirectFailure: () => {},
        clearDirectFailures: () => {},
      },
    });
    const target = {
      id: "t",
      name: "Anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      apiKey: "sk-ant",
      model: "claude-sonnet-4-6",
      apiType: "anthropic",
      temperature: 0.5,
    };
    const state = await runner.runPreset(target);
    assert.equal(state.status, "success", state.message);
    assert.equal(calls.length, 1);
    const [call] = calls;
    assert.equal(call.url, "https://api.anthropic.com/v1/messages");
    const headers = Object.fromEntries(
      Object.entries(call.headers).map(([k, v]) => [k.toLowerCase(), v]),
    );
    assert.equal(headers["x-api-key"], "sk-ant");
    assert.equal(headers["anthropic-version"], "2023-06-01");
    assert.equal(headers["anthropic-dangerous-direct-browser-access"], "true");
    assert.equal(headers.authorization, undefined);
    assert.equal(call.body.max_tokens, 4096);
    assert.equal(call.body.temperature, 0.5);
    assert.equal(call.body.messages.length, 1);

    const lower = (h) =>
      Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));

    // Through a proxy the Worker receives the real endpoint header and no
    // browser opt-in header (the Worker is not a browser).
    calls.length = 0;
    await runner.runPreset({ ...target, id: "t2" }, "https://worker.example/v1");
    assert.equal(calls[0].url, "https://worker.example/v1/messages");
    assert.equal(
      lower(calls[0].headers)["x-modeltrace-endpoint"],
      "https://api.anthropic.com/v1",
    );
    assert.equal(
      lower(calls[0].headers)["anthropic-dangerous-direct-browser-access"],
      undefined,
    );

    // Third-party Anthropic-compatible provider whose documented base URL
    // has no /v1 segment: path completed, both auth headers, no opt-in header.
    const relay = {
      ...target,
      id: "t3",
      baseUrl: "https://api.deepseek.com/anthropic",
      apiKey: "sk-relay",
      model: "deepseek-chat",
      temperature: null,
    };
    calls.length = 0;
    assert.equal((await runner.runPreset(relay)).status, "success");
    let sent = lower(calls[0].headers);
    assert.equal(calls[0].url, "https://api.deepseek.com/anthropic/v1/messages");
    assert.equal(sent["x-api-key"], "sk-relay");
    assert.equal(sent.authorization, "Bearer sk-relay");
    assert.equal(sent["anthropic-version"], "2023-06-01");
    assert.equal(sent["anthropic-dangerous-direct-browser-access"], undefined);
    assert.equal(calls[0].body.max_tokens, 4096);

    // Proxied relay: the Worker is told the normalized /v1 root it requires.
    calls.length = 0;
    await runner.runPreset({ ...relay, id: "t4" }, "https://worker.example/v1");
    sent = lower(calls[0].headers);
    assert.equal(
      sent["x-modeltrace-endpoint"],
      "https://api.deepseek.com/anthropic/v1",
    );
    assert.equal(sent.authorization, "Bearer sk-relay");
  } finally {
    globalThis.fetch = original;
  }
});

test("terminal commands and pasted answers support Anthropic Messages", () => {
  const preset = {
    baseUrl: "https://api.anthropic.com/v1",
    model: "claude-test",
    apiType: "anthropic",
    temperature: null,
  };
  for (const shell of ["posix", "powershell"]) {
    const command = terminalCommand(preset, "请给出 1 到 355 的整数", shell);
    assert(command.includes("https://api.anthropic.com/v1/messages"), shell);
    assert(command.includes("x-api-key: $"), shell);
    assert(command.includes("anthropic-version: 2023-06-01"), shell);
    assert(!command.includes("Authorization"), shell);
    assert(command.includes('"max_tokens":4096'), shell);
    assert(!command.includes("dangerous"), shell);
    const relay = terminalCommand(
      { ...preset, baseUrl: "https://relay.example/claude" },
      "请给出 1 到 355 的整数",
      shell,
    );
    assert(relay.includes("https://relay.example/claude/v1/messages"), shell);
    assert(relay.includes("x-api-key: $"), shell);
    assert(relay.includes("Authorization: Bearer $"), shell);
    assert(!relay.includes("__MODELTRACE_KEY__"), shell);
  }
  assert.equal(
    extractTerminalAnswer(
      JSON.stringify({
        type: "message",
        content: [
          { type: "thinking", thinking: "hidden" },
          { type: "text", text: "1 2 3" },
        ],
      }),
    ),
    "1 2 3",
  );
});

test("Worker relays Anthropic challenges and read-only model lists", async () => {
  const env = {
    SITE_ORIGIN: "https://app.example",
    RATE_LIMITER: { limit: async () => ({ success: true }) },
  };
  const headers = (extra) => ({
    Origin: env.SITE_ORIGIN,
    "X-ModelTrace-Endpoint": "https://api.vendor.com/v1",
    "CF-Connecting-IP": "203.0.113.7",
    ...extra,
  });
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return json({ data: [{ id: "m" }] });
  };
  const prompt = "请给出 300 个 1 到 355 的整数";
  try {
    // Messages: string and single text-block content; extra fields dropped.
    for (const content of [prompt, [{ type: "text", text: prompt }]]) {
      const response = await worker.fetch(
        new Request("https://worker.example/v1/messages", {
          method: "POST",
          headers: headers({
            "x-api-key": "sk-ant",
            "anthropic-version": "2023-06-01",
            "Content-Type": "application/json",
          }),
          body: JSON.stringify({
            model: "claude-sonnet-4-6",
            max_tokens: 64000,
            system: "not forwarded",
            tools: [{ name: "x" }],
            messages: [{ role: "user", content }],
          }),
        }),
        env,
      );
      assert.equal(response.status, 200);
      const call = calls.at(-1);
      assert.equal(call.url, "https://api.vendor.com/v1/messages");
      assert.deepEqual(JSON.parse(call.init.body), {
        model: "claude-sonnet-4-6",
        messages: [{ role: "user", content: prompt }],
        stream: false,
        max_tokens: 4096,
      });
      assert.equal(call.init.headers["x-api-key"], "sk-ant");
      assert.equal(call.init.headers["anthropic-version"], "2023-06-01");
      assert.equal(call.init.headers.Authorization, undefined);
      assert.equal(call.init.redirect, "manual");
    }
    const before = calls.length;
    for (const body of [
      { model: "c", messages: [{ role: "user", content: "tell me a story please" }] },
      { model: "c", messages: [{ role: "user", content: [{ type: "image" }] }] },
    ]) {
      const response = await worker.fetch(
        new Request("https://worker.example/v1/messages", {
          method: "POST",
          headers: headers({ "x-api-key": "sk-ant", "Content-Type": "application/json" }),
          body: JSON.stringify(body),
        }),
        env,
      );
      assert.equal(response.status, 400);
    }
    // Credential headers must be well-formed and, when both are sent, equal.
    const messages = (extra) =>
      worker.fetch(
        new Request("https://worker.example/v1/messages", {
          method: "POST",
          headers: headers({ "Content-Type": "application/json", ...extra }),
          body: JSON.stringify({ model: "c", messages: [{ role: "user", content: prompt }] }),
        }),
        env,
      );
    for (const extra of [
      {},
      { "x-api-key": "sk-a", Authorization: "Bearer sk-b" },
      { Authorization: "Basic abc" },
      { "x-api-key": "has space" },
    ])
      assert.equal((await messages(extra)).status, 400, JSON.stringify(extra));
    assert.equal(calls.length, before);

    // Relays: Bearer-only and Bearer + x-api-key are both forwarded as sent.
    assert.equal((await messages({ Authorization: "Bearer sk-relay" })).status, 200);
    assert.deepEqual(
      { ...calls.at(-1).init.headers, "Content-Type": undefined },
      {
        Authorization: "Bearer sk-relay",
        "anthropic-version": "2023-06-01",
        "Content-Type": undefined,
        Accept: "application/json",
      },
    );
    assert.equal(
      (await messages({ Authorization: "Bearer sk-relay", "x-api-key": "sk-relay" })).status,
      200,
    );
    assert.equal(calls.at(-1).init.headers.Authorization, "Bearer sk-relay");
    assert.equal(calls.at(-1).init.headers["x-api-key"], "sk-relay");

    // Model list: Bearer for OpenAI-compatible, x-api-key for Anthropic.
    const list = await worker.fetch(
      new Request("https://worker.example/v1/models", {
        headers: headers({ Authorization: "Bearer sk-openai" }),
      }),
      env,
    );
    assert.equal(list.status, 200);
    assert.deepEqual(await list.json(), { data: [{ id: "m" }] });
    assert.equal(calls.at(-1).url, "https://api.vendor.com/v1/models");
    assert.equal(calls.at(-1).init.method, "GET");
    assert.deepEqual(calls.at(-1).init.headers, {
      Authorization: "Bearer sk-openai",
      Accept: "application/json",
    });
    await worker.fetch(
      new Request(
        "https://worker.example/v1/models?limit=1000&after_id=claude-b",
        { headers: headers({ "x-api-key": "sk-ant" }) },
      ),
      env,
    );
    assert.equal(
      calls.at(-1).url,
      "https://api.vendor.com/v1/models?limit=1000&after_id=claude-b",
    );
    assert.equal(calls.at(-1).init.headers["x-api-key"], "sk-ant");
    assert.equal(calls.at(-1).init.headers.Authorization, undefined);

    const count = calls.length;
    for (const [url, init, status] of [
      ["https://worker.example/v1/models?url=https://evil.example", {}, 400],
      ["https://worker.example/v1/models", { method: "POST", body: "{}" }, 405],
      ["https://worker.example/v1/files", {}, 405],
    ]) {
      const response = await worker.fetch(
        new Request(url, { ...init, headers: headers({ Authorization: "Bearer sk" }) }),
        env,
      );
      assert.equal(response.status, status, url);
    }
    assert.equal(calls.length, count);

    const preflight = await worker.fetch(
      new Request("https://worker.example/v1/models", {
        method: "OPTIONS",
        headers: { Origin: env.SITE_ORIGIN },
      }),
      env,
    );
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get("Access-Control-Allow-Methods"), /GET/);
    assert.match(
      preflight.headers.get("Access-Control-Allow-Headers"),
      /x-api-key.*anthropic-version/,
    );
  } finally {
    globalThis.fetch = original;
  }
});
