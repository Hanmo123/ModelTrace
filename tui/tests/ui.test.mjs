import test from "node:test";
import assert from "node:assert/strict";
import { render } from "@vue-tui/testing";
import { App, createController } from "../dist/app.mjs";
import { fixture, idle, delay, settings } from "./fixtures.mjs";
const modifiers = {
  shift: false,
  alt: false,
  ctrl: false,
  meta: false,
  super: false,
  hyper: false,
};
const key = (name, extra = {}) => ({
  type: "key",
  key: { ...modifiers, name, ...extra },
});
const text = (value) => ({ type: "text", text: value });
const ctrl = (character) => ({
  type: "key",
  key: { ...modifiers, ctrl: true, character },
});

test("controller forms: bulk channels/models, secrets, draft cancellation, validation and keyboard guards", () => {
  const f = fixture();
  const c = createController(f.service, () => {});
  c.input(text("n"));
  assert(c.form.value);
  const original = f.service.data.value.providers.length;
  c.input(text("新服务商"));
  c.input(key("tab"));
  c.input(text("https://new.example/v1"));
  c.input(key("tab"));
  c.input(ctrl("u"));
  c.input(text("新渠道"));
  c.input(key("tab"));
  c.input(ctrl("u"));
  c.input(text("0.125"));
  c.input(key("tab"));
  c.input(text("never-print-new-key"));
  c.input(key("tab"));
  c.input({ type: "paste", text: "alpha\nbeta,alpha" });
  c.input(ctrl("s"));
  assert.equal(c.form.value, null);
  assert.equal(f.service.data.value.providers.length, original + 1);
  const channel = f.service.data.value.providers.at(-1).channels[0];
  assert.equal(channel.multiplier, "0.125");
  assert.deepEqual(
    channel.models.map((m) => m.model),
    ["alpha", "beta"],
  );
  assert.equal(channel.apiKey, "never-print-new-key");
  c.input(text("n"));
  c.input(text("discard"));
  c.input(key("escape"));
  assert.equal(f.service.data.value.providers.length, original + 1);
  c.input(text("n"));
  c.input(ctrl("s"));
  assert.match(c.form.value.error, /名称/);
  c.input(key("escape"));
  const code = ["up", "up", "down", "down", "left", "right", "left", "right"];
  c.input(text("n"));
  for (const name of code) c.input(key(name));
  c.input(text("b"));
  c.input(text("a"));
  assert.equal(f.service.data.value.degradationEnabled, false);
  c.input(key("escape"));
  c.input({
    type: "paste",
    text: "\x1b[A\x1b[A\x1b[B\x1b[B\x1b[D\x1b[C\x1b[D\x1b[Cba",
  });
  assert.equal(f.service.data.value.degradationEnabled, false);
  for (const name of code) c.input(key(name));
  c.input(text("b"));
  c.input(text("a"));
  assert.equal(f.service.data.value.degradationEnabled, true);
  assert.equal(c.mode.value, "degradation");
  assert.equal(c.confirmation.value, null);
  assert.equal(f.calls.length, 0);
  c.input(text("M"));
  assert.equal(c.mode.value, "auto");
  c.input(text("x"));
  assert.equal(f.service.data.value.degradationEnabled, false);
});

test("terminal renderer: navigation, confirmation, progress, result views, resize, masked form and clean teardown", async () => {
  const f = fixture();
  const ui = await render(App, {
    props: { service: f.service },
    mode: "fullscreen",
    columns: 125,
    rows: 38,
    color: false,
  });
  try {
    assert.match(ui.lastFrame(), /ModelTrace TUI/);
    assert.match(ui.lastFrame(), /服务商 Alpha/);
    assert.match(ui.lastFrame(), /优质渠道/);
    assert.equal((await ui.screen()).activeBuffer, "alternate");
    assert(!ui.lastFrame().includes("test-secret"));
    await ui.stdin.write("\x1b[B");
    await ui.stdin.write("\x1b[B");
    await ui.stdin.write("t");
    assert.match(ui.lastFrame(), /确认开始测试/);
    assert.equal(f.calls.length, 0);
    await ui.stdin.write("\x1b[200~y\x1b[201~");
    assert.equal(f.calls.length, 0, "Pasted y must not authorize a request");
    await ui.stdin.write("n");
    await ui.stdin.write("t");
    await ui.stdin.write("y");
    await idle(f.service);
    await ui.waitUntilRenderFlush();
    assert(f.calls.length > 0);
    assert.match(ui.lastFrame(), /已完成/);
    assert.match(ui.lastFrame(), /归因/);
    await ui.stdin.write("2");
    await ui.waitUntilRenderFlush();
    assert.match(ui.lastFrame(), /挑战 2/);
    await ui.stdin.write("\x1b[6~");
    await ui.waitUntilRenderFlush();
    await ui.stdin.write("\t");
    await ui.stdin.write("e");
    assert.match(ui.lastFrame(), /编辑模型/);
    await ui.stdin.write("\x1b");
    await ui.stdin.write("\x1b[D");
    await ui.stdin.write("e");
    assert.match(ui.lastFrame(), /编辑渠道/);
    assert(!ui.lastFrame().includes("test-secret-premium"));
    await ui.stdin.write("\x1b");
    await ui.terminal.resize(72, 24);
    assert.match(ui.lastFrame(), /ModelTrace TUI/);
    assert(!ui.lastFrame().includes("test-secret"));
    await ui.terminal.resize(32, 10);
    assert.match(ui.lastFrame(), /至少/);
    const before = f.calls.length;
    await ui.stdin.write("ty");
    assert.equal(f.calls.length, before);
    await ui.terminal.resize(125, 38);
    await ui.stdin.write("?");
    assert.match(ui.lastFrame(), /导航/);
    await ui.stdin.write("\x1b[6~");
    await ui.stdin.write("\x1b");
    ui.unmount();
    assert.equal((await ui.screen()).activeBuffer, "normal");
    assert.equal(ui.terminal.rawMode.current, false);
  } finally {
    ui.dispose();
    await f.service.stop();
  }
});

test("default UI hides Worker controls, hints and legacy settings while retaining the gated UI", async () => {
  const data = settings();
  data.proxy = {
    url: "https://saved-worker.example/v1",
    origin: "https://site.example",
    consent: JSON.stringify([
      "https://saved-worker.example/v1",
      "https://site.example",
    ]),
  };
  const original = structuredClone(data.proxy);
  const f = fixture({ settings: data });
  const ui = await render(App, {
    props: { service: f.service },
    mode: "fullscreen",
    columns: 120,
    rows: 40,
    color: false,
  });
  const clean = () =>
    assert.doesNotMatch(
      ui.lastFrame(),
      /Worker|代理|Origin|SITE_ORIGIN|saved-worker|site\.example/,
    );
  try {
    clean();
    for (const key of ["o", "O", "u", "U"]) {
      await ui.stdin.write(key);
      clean();
      assert.doesNotMatch(ui.lastFrame(), /Ctrl\+S/);
    }
    await ui.stdin.write("?");
    clean();
    await ui.stdin.write("\x1b[6~");
    clean();
    await ui.stdin.write("\x1b");
    await ui.stdin.write("\x1b[B");
    await ui.stdin.write("\x1b[B");
    f.service.routing.markDirectFailure(f.service.allTargets()[0]);
    await ui.waitUntilRenderFlush();
    clean();
    await ui.stdin.write("t");
    clean();
    assert.match(ui.lastFrame(), /确认开始测试/);
    assert.doesNotMatch(ui.lastFrame(), /d 仅本次/);
    await ui.stdin.write("d");
    assert.equal(f.calls.length, 0);
    await ui.stdin.write("y");
    await idle(f.service);
    await ui.waitUntilRenderFlush();
    clean();
    assert(
      f.calls.length > 0 &&
        f.calls.every((call) => call.model.proxy === undefined),
    );
    await ui.stdin.write("i");
    clean();
    await ui.stdin.write("/tmp/not-opened.json");
    await ui.stdin.write("\x13");
    clean();
    await ui.stdin.write("n");
    assert.deepEqual(f.service.data.value.proxy, original);
    assert(
      ui.frames.every(
        (frame) =>
          !/Worker|代理|Origin|SITE_ORIGIN|saved-worker/.test(frame.dynamic),
      ),
    );
  } finally {
    ui.dispose();
    await f.service.stop();
  }
  const enabled = fixture({ workerProxy: true });
  const c = createController(enabled.service, () => {});
  c.input(text("o"));
  assert.match(c.form.value.title, /代理/);
  c.input(key("escape"));
});

test("fixed-question mode persists, renders only binary output and can be explicitly closed", async () => {
  const f = fixture();
  const ui = await render(App, {
    props: { service: f.service },
    mode: "fullscreen",
    columns: 110,
    rows: 36,
    color: false,
  });
  try {
    for (const code of [
      "\x1b[A",
      "\x1b[A",
      "\x1b[B",
      "\x1b[B",
      "\x1b[D",
      "\x1b[C",
      "\x1b[D",
      "\x1b[C",
      "b",
      "a",
    ])
      await ui.stdin.write(code);
    assert(f.service.data.value.degradationEnabled);
    assert.match(ui.lastFrame(), /降智检测/);
    assert.equal(f.calls.length, 0);
    // Search expands the tree regardless of navigation side effects during unlock.
    await ui.stdin.write("/");
    await ui.stdin.write("shared-model");
    await ui.stdin.write("\r");
    await ui.stdin.write("\x1b[H");
    await ui.stdin.write("\x1b[B");
    await ui.stdin.write("\x1b[B");
    await ui.stdin.write("t");
    await ui.stdin.write("y");
    await idle(f.service);
    await ui.waitUntilRenderFlush();
    assert.equal(f.calls.length, 1);
    assert.match(ui.lastFrame(), /未降智/);
    assert(!ui.lastFrame().includes("I can't disclose"));
    assert(f.saves.some((save) => save.degradationEnabled));
    await ui.stdin.write("x");
    assert.equal(f.service.data.value.degradationEnabled, false);
    assert.deepEqual(f.service.engine.degradationRuns.value, {});
  } finally {
    ui.dispose();
    await f.service.stop();
  }
});
