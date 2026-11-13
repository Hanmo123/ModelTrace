#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createApp } from "@vue-tui/runtime";
import { App } from "./app";
import { TUI_FEATURES } from "./features";
import { SettingsStore } from "./store";
import {
  createService,
  safeText,
  validateProvider,
  validateProxy,
} from "./service";
import type { UnifiedBank } from "../../web/app/lib/fingerprint";

const HELP = `ModelTrace TUI — 服务商 / 渠道 / 模型自动测试（无手动测试模式）

  npm start -- [--config-dir <独立配置目录>]
  npm start -- --check       校验本地配置和指纹库，不发出 API 请求
  npm start -- --help

Node >=22.19；交互模式需要 TTY。默认 ~/.config/modeltrace-tui（支持 XDG_CONFIG_HOME）。
首次启动按 n 配置，? 查看快捷键。密钥文件权限 600、目录 700，仍为明文。
${TUI_FEATURES.workerProxy ? "代理必须在界面配置并明确授权；没有默认代理或遥测。" : "测试直接请求服务商 Endpoint，不接入遥测。"}不要将 API Key 放在命令参数中。
`;
let store: SettingsStore | undefined;
let app: ReturnType<typeof createApp> | undefined;
let service: ReturnType<typeof createService> | undefined;
let stopping = false;
let renderFailed = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  try {
    await service?.stop();
  } finally {
    app?.unmount();
  }
}
try {
  const { values } = parseArgs({
    options: {
      "config-dir": { type: "string" },
      help: { type: "boolean" },
      check: { type: "boolean" },
      version: { type: "boolean" },
    },
    strict: true,
  });
  if (values.help) process.stdout.write(HELP);
  else if (values.version) process.stdout.write("modeltrace-tui 0.1.0\n");
  else {
    if (!values.check && (!process.stdin.isTTY || !process.stdout.isTTY))
      throw new Error(
        "交互模式需要终端 TTY；使用 --help 或 --check，管道输入不会触发测试",
      );
    store = new SettingsStore(values["config-dir"]);
    const data = store.open();
    data.providers.forEach(validateProvider);
    if (TUI_FEATURES.workerProxy)
      validateProxy(data.proxy.url, data.proxy.origin);
    let bank: UnifiedBank | null = null;
    try {
      const candidate = JSON.parse(
        readFileSync(
          new URL("./data/unified_bank.json", import.meta.url),
          "utf8",
        ),
      ) as UnifiedBank;
      if (
        candidate.models?.length &&
        candidate.robust?.hellinger &&
        candidate.calibration?.["3"]
      )
        bank = candidate;
    } catch {
      /* Configuration and binary diagnostics do not require a bank. */
    }
    if (values.check && !bank)
      throw new Error("随程序打包的指纹库无效，请重新构建");
    if (values.check)
      process.stdout.write(
        `配置有效：${data.providers.length} 个服务商；指纹库 ${bank!.models.length} 个候选。未发送请求。\n`,
      );
    else {
      // Vendor SDK warnings are not a safe terminal transport for untrusted content.
      Object.assign(globalThis, { AI_SDK_LOG_WARNINGS: false });
      service = createService(data, store, bank);
      app = createApp(App, { service });
      app.config.errorHandler = () => {
        renderFailed = true;
        void shutdown();
      };
      app.config.warnHandler = () => {};
      process.once("SIGTERM", shutdown);
      process.once("SIGINT", shutdown);
      app.mount({
        mode: "fullscreen",
        exitOnCtrlC: false,
        patchConsole: false,
      });
      process.stdin.once("end", shutdown);
      await app.waitUntilExit();
      await service.stop();
      if (renderFailed)
        throw new Error(
          "终端界面发生内部错误，已取消任务并恢复终端；请报告此问题",
        );
    }
  }
} catch (error) {
  await shutdown();
  const message = error instanceof Error ? error.message : "启动失败";
  process.stderr.write(
    `ModelTrace: ${service ? service.safe(message) : safeText(message)}\n`,
  );
  process.exitCode = 1;
} finally {
  process.removeListener("SIGTERM", shutdown);
  process.removeListener("SIGINT", shutdown);
  process.stdin.removeListener("end", shutdown);
  try {
    store?.close();
  } catch {
    process.exitCode = 1;
  }
}
