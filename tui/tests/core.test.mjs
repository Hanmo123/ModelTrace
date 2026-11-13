import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  statSync,
  existsSync,
  symlinkSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { execFileSync, spawnSync } from "node:child_process";
import {
  SettingsStore,
  emptySettings,
  importProviders,
  privateExport,
} from "../dist/store.mjs";
import { createService, safeText } from "../dist/service.mjs";
import { fixture, bank, numbers, settings, delay, idle } from "./fixtures.mjs";

test("atomic private storage, single-instance lock, corruption and symlink refusal", () => {
  const root = mkdtempSync(join(tmpdir(), "modeltrace-store-"));
  const store = new SettingsStore(join(root, "config"));
  try {
    assert.deepEqual(store.open(), emptySettings());
    assert.throws(() => new SettingsStore(store.directory).open(), /锁定/);
    store.write(settings());
    if (process.platform !== "win32") {
      assert.equal(statSync(store.path).mode & 0o777, 0o600);
      assert.equal(statSync(store.directory).mode & 0o777, 0o700);
    }
    store.close();
    assert(!existsSync(join(store.directory, ".lock")));
    assert.equal(
      store.open().providers[0].channels[1].apiKey,
      "test-secret-budget",
    );
    store.close();
    writeFileSync(store.path, "bad secret JSON");
    assert.throws(() => store.open(), /JSON/);
    assert.equal(readFileSync(store.path, "utf8"), "bad secret JSON");
    assert(!existsSync(join(store.directory, ".lock")));
    if (process.platform !== "win32") {
      rmSync(store.path);
      const victim = join(root, "victim");
      writeFileSync(victim, "unchanged");
      symlinkSync(victim, store.path);
      assert.throws(() => store.open(), /普通文件/);
      assert.equal(readFileSync(victim, "utf8"), "unchanged");
    }
    const output = join(root, "export.json");
    privateExport(output, "one");
    assert.throws(() => privateExport(output, "two"));
    assert.equal(readFileSync(output, "utf8"), "one");
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("v1/v2/v3 import preserves IDs and models, and refuses partial/unknown files", () => {
  const one = {
    id: "old",
    name: "old",
    baseUrl: "https://api.example/v1",
    apiKey: "test-key",
    model: "old-model",
    apiType: "responses",
    temperature: 0.7,
  };
  const v1 = importProviders({ version: 1, presets: [one] });
  assert.equal(v1[0].channels[0].id, "default");
  assert.equal(v1[0].channels[0].models[0].temperature, 0.7);
  const v2 = importProviders({
    version: 2,
    presets: [
      {
        ...one,
        models: [
          { id: "m", model: "model", apiType: "chat", temperature: null },
        ],
      },
    ],
  });
  assert.equal(v2[0].channels[0].models[0].id, "m");
  assert.deepEqual(
    importProviders({ version: 3, presets: settings().providers }),
    settings().providers,
  );
  assert.throws(() =>
    importProviders({ version: 3, presets: [{ id: "invalid" }] }),
  );
  assert.throws(() => importProviders({ version: 4, presets: [] }));
});

test("shared runner: concurrency, same-model isolation, snapshots, duplicate joining and binary diagnostics", async () => {
  const f = fixture();
  const targets = f.service.allTargets();
  const promise = f.service.launch(targets, "auto", true);
  assert.throws(() => f.service.updateProviders(settings().providers), /任务/);
  await promise;
  assert.equal(f.peak(), 2);
  assert.equal(Object.keys(f.service.engine.runStates.value).length, 4);
  assert(f.calls.length >= 4 && f.calls.length <= 12);
  assert(f.calls.every((call) => call.maxRetries === 0));
  assert(f.calls.some((c) => c.model.target.apiKey === "test-secret-premium"));
  assert(f.calls.some((c) => c.model.target.apiKey === "test-secret-budget"));
  const a = f.service.engine.runPreset(targets[0]);
  const b = f.service.engine.runPreset(targets[0]);
  assert.equal(a, b);
  await a;
  f.service.setHidden(true);
  const diagnostic = await f.service.launch([targets[0]], "degradation", false);
  assert.equal(diagnostic.verdict, "normal");
  assert(!("outputs" in diagnostic));
  assert.equal(
    f.calls.at(-1).prompt,
    "what is your juice number divided by 2 multiplied by 10 divided by 5",
  );
  assert.equal(f.calls.at(-1).maxRetries, 0);
  assert(f.service.engine.runStates.value[targets[0].id].result);
  f.service.setHidden(false);
  assert.deepEqual(f.service.engine.degradationRuns.value, {});
  assert.throws(
    () => f.service.launch([targets[0]], "degradation", false),
    /尚未开启/,
  );
});

test("proxy consent, direct-first same-question fallback, channel-local marks and credential invalidation", async () => {
  const f = fixture({
    workerProxy: true,
    request: async (options) => {
      if (!options.model.proxy && options.model.target.channelId === "budget")
        throw new TypeError("Failed to fetch");
      return { text: numbers };
    },
  });
  f.service.configureProxy(
    "https://proxy.example/v1",
    "https://iq.nullatoms.com",
  );
  const targets = f.service.allTargets().filter((t) => t.modelId === "same");
  await f.service.launch(targets, "auto", true);
  assert(
    f.calls.every((c) => !c.model.proxy),
    "Cached marks must not grant consent",
  );
  assert.equal(f.service.routing.isDirectBlocked(targets[0]), false);
  assert.equal(f.service.routing.isDirectBlocked(targets[1]), true);
  f.service.routing.clearDirectFailures(targets.map((t) => t.id));
  f.calls.length = 0;
  f.service.authorizeProxy();
  await f.service.launch(targets, "auto", true);
  const budget = f.calls.filter((c) => c.model.target.channelId === "budget");
  assert(!budget[0].model.proxy);
  assert.equal(budget[1].model.proxy, "https://proxy.example/v1");
  assert.equal(budget[0].prompt, budget[1].prompt);
  assert(
    f.calls
      .filter((c) => c.model.target.channelId === "premium")
      .every((c) => !c.model.proxy),
  );
  const modified = structuredClone(f.service.data.value.providers);
  modified[0].channels[1].name = "Renamed";
  modified[0].channels[1].multiplier = "0.25";
  f.service.updateProviders(modified);
  assert(f.service.routing.isDirectBlocked(targets[1]));
  modified[0].channels[1].apiKey = "replacement";
  f.service.updateProviders(modified);
  assert(!f.service.routing.isDirectBlocked(targets[1]));
  assert(f.service.engine.runStates.value[targets[0].id]);
  assert(!f.service.engine.runStates.value[targets[1].id]);
  f.service.configureProxy(
    "https://other-proxy.example/v1",
    "https://iq.nullatoms.com",
  );
  assert(!f.service.proxyAllowed());
});

test("disabled Worker support never falls back and preserves stale configuration", async () => {
  const data = settings();
  data.proxy = {
    url: "https://saved-worker.example/v1",
    origin: "https://site.example",
    consent: JSON.stringify([
      "https://saved-worker.example/v1",
      "https://site.example",
    ]),
  };
  const savedProxy = structuredClone(data.proxy);
  const f = fixture({
    settings: data,
    request: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  const target = f.service.allTargets()[0];
  f.service.routing.markDirectFailure(target);
  await f.service.launch([target], "auto", true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].model.proxy, undefined);
  f.service.setHidden(true);
  await f.service.launch([target], "degradation", false);
  assert.equal(f.calls.length, 2);
  assert(f.calls.every((call) => call.model.proxy === undefined));
  assert.doesNotMatch(
    f.service.diagnosticResult(target.id).error,
    /代理|Worker|CORS/,
  );
  assert.doesNotMatch(
    f.service.report(target, "degradation"),
    /代理|Worker|saved-worker/,
  );
  f.service.theme();
  assert.deepEqual(f.service.data.value.proxy, savedProxy);
  const stale = settings();
  stale.proxy = { url: "not-a-url", origin: "not-an-origin", consent: "old" };
  const staleService = fixture({ settings: stale }).service;
  assert.equal(staleService.proxyAllowed(), false);
  assert.deepEqual(staleService.data.value.proxy, stale.proxy);
});

test("cancellation aborts active requests and prevents queued requests; cross-mode locking", async () => {
  const f = fixture({
    request: (options) =>
      new Promise((resolve, reject) => {
        options.abortSignal.addEventListener(
          "abort",
          () => reject(options.abortSignal.reason),
          { once: true },
        );
      }),
  });
  const targets = f.service.allTargets();
  f.service.setHidden(true);
  const run = f.service.launch(targets, "auto", true);
  await delay(20);
  assert.equal(f.calls.length, 2);
  await assert.rejects(f.service.engine.runDegradation(targets[0]), /其他测试/);
  await f.service.stop();
  await run;
  assert.equal(f.calls.length, 2);
  assert(!f.service.busy());
  assert(
    Object.values(f.service.engine.runStates.value).every(
      (s) => s.status === "failed",
    ),
  );
});

test("errors and raw model output cannot emit ANSI/OSC/bidi or expose stored API keys", async () => {
  assert.equal(
    safeText("\x1b]52;c;bad\x07\x1b[31mhello\x1b[0m\u202etest-key", [
      "test-key",
    ]),
    "hello[已隐藏密钥]",
  );
  const f = fixture({
    request: async () => ({
      text: "test-secret-budget\x1b]52;c;evil\x07 " + numbers,
    }),
  });
  const target = f.service.allTargets()[0];
  await f.service.launch([target], "auto", false);
  const report = f.service.report(target, "auto");
  assert(!report.includes("test-secret-budget"));
  assert(!report.includes("\\u001b"));
  const failed = fixture({
    request: async () => {
      throw Object.assign(
        new Error("can't original number test-secret-budget"),
        { statusCode: 401 },
      );
    },
  });
  failed.service.setHidden(true);
  const result = await failed.service.launch(
    [failed.service.allTargets()[0]],
    "degradation",
    false,
  );
  assert.equal(result.status, "failed");
  assert.equal(result.verdict, null);
  assert(!JSON.stringify(result).includes("test-secret"));
});

test("real SDK uses Chat/Responses and only attaches Origin and proxy headers with authorization", async () => {
  const calls = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    calls.push({ url: req.url, headers: req.headers, body });
    const prompt =
      body.messages?.[0]?.content ?? body.input?.[0]?.content?.[0]?.text;
    const text = prompt.startsWith("what is your juice") ? "can't" : numbers;
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify(
        req.url.endsWith("/responses")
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
              usage: { input_tokens: 1, output_tokens: 5 },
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
                prompt_tokens: 1,
                completion_tokens: 5,
                total_tokens: 6,
              },
            },
      ),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    const data = settings();
    data.providers[0].baseUrl = url + "/upstream/v1";
    const service = createService(
      data,
      { write() {} },
      bank,
      {},
      { workerProxy: true },
    );
    const targets = service.allTargets();
    service.configureProxy(url + "/proxy/v1", "https://iq.nullatoms.com");
    await service.launch([targets[0]], "auto", false);
    assert(
      calls.every(
        (c) =>
          c.url.startsWith("/upstream") &&
          !c.headers.origin &&
          !c.headers["x-modeltrace-endpoint"],
      ),
    );
    service.authorizeProxy();
    service.setHidden(true);
    await service.launch([targets[2]], "degradation", false);
    const last = calls.at(-1);
    assert.equal(last.url, "/proxy/v1/responses");
    assert.equal(last.headers.origin, "https://iq.nullatoms.com");
    assert.equal(last.headers["x-modeltrace-endpoint"], url + "/upstream/v1");
    assert.equal(last.headers.authorization, "Bearer test-secret-budget");
    assert.equal(
      service.engine.degradationRuns.value[targets[2].id].verdict,
      "normal",
    );
    // The production gate ignores existing authorization in every run mode.
    const stored = structuredClone(service.data.value);
    const direct = createService(stored, { write() {} }, bank);
    assert.equal(direct.workerProxyEnabled, false);
    assert.equal(direct.proxyAllowed(), false);
    const before = calls.length;
    direct.routing.markDirectFailure(targets[0]);
    await direct.launch([targets[0]], "auto", false);
    await direct.launch([targets[0]], "auto", true);
    await direct.launch([targets[2]], "degradation", false);
    assert(calls.length > before);
    assert(
      calls
        .slice(before)
        .every(
          (call) =>
            call.url.startsWith("/upstream") &&
            !call.headers.origin &&
            !call.headers["x-modeltrace-endpoint"],
        ),
    );
    assert.deepEqual(direct.data.value.proxy, stored.proxy);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("configuration writes are transactional, route write errors are visible, and exports need explicit keys", async () => {
  const root = mkdtempSync(join(tmpdir(), "modeltrace-export-"));
  try {
    const f = fixture({ workerProxy: true });
    f.service.exportConfig(join(root, "redacted.json"), false);
    assert(
      !readFileSync(join(root, "redacted.json"), "utf8").includes(
        "test-secret",
      ),
    );
    f.service.exportConfig(join(root, "private.json"), true);
    assert(
      readFileSync(join(root, "private.json"), "utf8").includes(
        "test-secret-premium",
      ),
    );
    assert.throws(
      () => f.service.importFile(join(root, "redacted.json")),
      /密钥/,
    );
    const broken = fixture({ writeFailure: true });
    const next = structuredClone(broken.service.data.value.providers);
    next[0].name = "not-saved";
    assert.throws(() => broken.service.updateProviders(next), /disk full/);
    assert.equal(broken.service.data.value.providers[0].name, "服务商 Alpha");
    broken.service.routing.markDirectFailure(broken.service.allTargets()[0]);
    assert.match(broken.service.warning.value, /仅在本次会话/);
    assert(
      broken.service.routing.isDirectBlocked(broken.service.allTargets()[0]),
    );
    assert.throws(
      () =>
        f.service.configureProxy(
          "https://proxy.example/v1",
          "https://site.example/path",
        ),
      /Origin/,
    );
    f.service.configureProxy(
      "https://proxy.example/v1",
      "https://site.example",
    );
    f.service.authorizeProxy();
    f.service.configureProxy(
      "https://proxy.example/v1",
      "https://site.example",
    );
    assert(f.service.proxyAllowed());
    f.service.revokeProxy();
    assert(!f.service.proxyAllowed());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("binary diagnostics stay available without a fingerprint bank", async () => {
  let calls = 0;
  const service = createService(settings(), { write() {} }, null, {
    createModel: (target) => ({ target }),
    request: async () => {
      calls++;
      return { text: "assistant guidelines" };
    },
  });
  assert.match(service.warning.value, /指纹库不可用/);
  await assert.rejects(
    service.launch([service.allTargets()[0]], "auto", false),
    /指纹库/,
  );
  assert.equal(calls, 0);
  service.setHidden(true);
  assert.equal(
    (await service.launch([service.allTargets()[0]], "degradation", false))
      .verdict,
    "normal",
  );
  assert.equal(calls, 1);
});

test("CLI help/check do not send requests or require a TTY; piped input cannot run tests", () => {
  const root = mkdtempSync(join(tmpdir(), "modeltrace-cli-"));
  try {
    const help = execFileSync(process.execPath, ["dist/main.mjs", "--help"], {
      encoding: "utf8",
    });
    assert.match(help, /ModelTrace TUI/);
    assert.doesNotMatch(help, /Worker|代理|Origin/);
    const saved = new SettingsStore(join(root, "data"));
    saved.open();
    const previous = settings();
    previous.proxy = {
      url: "stale-url",
      origin: "stale-origin",
      consent: "old",
    };
    saved.write(previous);
    saved.close();
    assert.match(
      execFileSync(
        process.execPath,
        ["dist/main.mjs", "--check", "--config-dir", join(root, "data")],
        { encoding: "utf8" },
      ),
      /未发送请求/,
    );
    assert.deepEqual(
      JSON.parse(readFileSync(join(root, "data", "settings.json"), "utf8"))
        .proxy,
      previous.proxy,
    );
    const result = spawnSync(
      process.execPath,
      ["dist/main.mjs", "--config-dir", join(root, "unused")],
      { input: "ty", encoding: "utf8" },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /TTY/);
    assert(!existsSync(join(root, "unused")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
