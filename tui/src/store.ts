import {
  constants,
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import {
  decodePresets,
  type ProviderPreset,
} from "../../web/app/lib/providers";
import {
  decodeDirectFailures,
  type DirectFailure,
} from "../../web/app/lib/direct-routing";

export interface Settings {
  version: 1;
  providers: ProviderPreset[];
  failures: Record<string, DirectFailure>;
  proxy: { url: string; origin: string; consent: string | null };
  degradationEnabled: boolean;
  theme: "dark" | "light";
}
export const emptySettings = (): Settings => ({
  version: 1,
  providers: [],
  failures: {},
  proxy: { url: "", origin: "", consent: null },
  degradationEnabled: false,
  theme: "dark",
});
export const defaultDirectory = () =>
  join(
    process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
    "modeltrace-tui",
  );
const MAX_BYTES = 4 * 1024 * 1024;
export function readJson(path: string): unknown {
  if (lstatSync(path).size > MAX_BYTES)
    throw new Error("配置文件过大（最多 4 MiB）");
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("配置 JSON 无效；原始文件未覆盖");
  }
}
export function importProviders(value: unknown): ProviderPreset[] {
  if (!value || typeof value !== "object")
    throw new Error("需要 Web v1/v2/v3 配置 JSON");
  const data = value as { version?: unknown; presets?: unknown[] };
  if (![1, 2, 3].includes(Number(data.version)) || !Array.isArray(data.presets))
    throw new Error("需要 Web v1/v2/v3 配置 JSON");
  for (const provider of data.presets as any[]) {
    if (!provider || typeof provider !== "object")
      throw new Error("无效服务商条目，已取消导入");
    const channels =
      data.version === 3
        ? provider.channels
        : [{ models: data.version === 1 ? [provider] : provider.models }];
    if (!Array.isArray(channels)) throw new Error("渠道列表无效，已取消导入");
    for (const channel of channels) {
      if (!channel || !Array.isArray(channel.models))
        throw new Error("模型列表无效，已取消导入");
      for (const model of channel.models)
        if (
          !model ||
          (model.temperature != null &&
            (typeof model.temperature !== "number" ||
              !Number.isFinite(model.temperature)))
        )
          throw new Error("模型采样参数无效，已取消导入");
    }
  }
  const result = decodePresets(
    JSON.stringify(value),
    data.version as 1 | 2 | 3,
  );
  // Unlike tolerant browser recovery, importing a file must never silently lose entries.
  const originalModels = data.presets.reduce(
    (sum, p: any) =>
      sum +
      (data.version === 1
        ? 1
        : data.version === 2
          ? (p?.models?.length ?? 0)
          : (p?.channels?.reduce(
              (n: number, c: any) => n + (c?.models?.length ?? 0),
              0,
            ) ?? 0)),
    0,
  );
  const originalChannels =
    data.version === 3
      ? data.presets.reduce((sum, p: any) => sum + p.channels.length, 0)
      : data.presets.length;
  if (
    result.reduce((sum, p) => sum + p.channels.length, 0) !==
      originalChannels ||
    result.length !== data.presets.length ||
    result.flatMap((p) => p.channels.flatMap((c) => c.models)).length !==
      originalModels
  )
    throw new Error("配置中存在无效或重复条目，已取消导入，未丢弃任何条目");
  return result;
}
export function decodeSettings(value: unknown): Settings {
  const data = value as Settings;
  if (
    !data ||
    data.version !== 1 ||
    !Array.isArray(data.providers) ||
    !data.proxy ||
    typeof data.proxy.url !== "string" ||
    typeof data.proxy.origin !== "string"
  )
    throw new Error("TUI 配置格式错误，未覆盖原文件");
  return {
    version: 1,
    providers: importProviders({ version: 3, presets: data.providers }),
    failures: decodeDirectFailures(
      JSON.stringify({ version: 1, failures: data.failures }),
    ),
    proxy: {
      url: data.proxy.url,
      origin: data.proxy.origin,
      consent:
        typeof data.proxy.consent === "string" ? data.proxy.consent : null,
    },
    degradationEnabled: data.degradationEnabled === true,
    theme: data.theme === "light" ? "light" : "dark",
  };
}
/** Atomic owner-only files. Refuse symlink destinations; never overwrite exports. */
export function privateExport(path: string, contents: string) {
  const fd = openSync(
    path,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeFileSync(fd, contents);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
export class SettingsStore {
  readonly directory: string;
  readonly path: string;
  private unlock: (() => void) | undefined;
  constructor(directory = defaultDirectory()) {
    this.directory = resolve(directory);
    this.path = join(this.directory, "settings.json");
  }
  open(): Settings {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const stat = lstatSync(this.directory);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error("配置目录必须是普通目录，不接受符号链接");
    if (
      process.platform !== "win32" &&
      ((stat.mode & 0o777) !== 0o700 || stat.uid !== process.getuid?.())
    )
      throw new Error("配置目录必须属于当前用户且权限为 700；请先检查目录权限");
    const lock = join(this.directory, ".lock");
    let fd: number;
    try {
      fd = openSync(
        lock,
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          constants.O_NOFOLLOW,
        0o600,
      );
    } catch {
      throw new Error(
        `配置目录已锁定。若上次异常退出，确认没有其他实例后手动移除 ${lock}`,
      );
    }
    try {
      writeFileSync(fd, `${process.pid}\n`);
    } finally {
      closeSync(fd);
    }
    this.unlock = () => {
      unlinkSync(lock);
    };
    try {
      if (!existsSync(this.path)) return emptySettings();
      const file = lstatSync(this.path);
      if (!file.isFile() || file.isSymbolicLink())
        throw new Error("配置文件不是普通文件");
      if (process.platform !== "win32" && file.uid !== process.getuid?.())
        throw new Error("配置文件必须属于当前用户");
      chmodSync(this.path, 0o600);
      return decodeSettings(readJson(this.path));
    } catch (error) {
      this.close();
      throw error;
    }
  }
  write(data: Settings) {
    if (!this.unlock) throw new Error("配置存储尚未锁定");
    const encoded = JSON.stringify(data, null, 2) + "\n";
    if (Buffer.byteLength(encoded) > MAX_BYTES)
      throw new Error("配置超过 4 MiB，未写入");
    if (existsSync(this.path) && lstatSync(this.path).isSymbolicLink())
      throw new Error("拒绝覆盖符号链接");
    const temporary = join(
      this.directory,
      `settings-${crypto.randomUUID()}.tmp`,
    );
    try {
      privateExport(temporary, encoded);
      renameSync(temporary, this.path);
    } finally {
      if (existsSync(temporary)) unlinkSync(temporary);
    }
  }
  close() {
    const release = this.unlock;
    this.unlock = undefined;
    release?.();
  }
}
