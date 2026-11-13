import { build } from "esbuild";
import { cp, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../../", import.meta.url));
await build({
  entryPoints: ["src/main.ts", "src/app.ts", "src/service.ts", "src/store.ts"],
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  tsconfigRaw: { compilerOptions: {} },
  alias: { "@": root + "web/app" },
  sourcemap: true,
});
await mkdir("dist/data", { recursive: true });
await cp("../web/public/data/unified_bank.json", "dist/data/unified_bank.json");
