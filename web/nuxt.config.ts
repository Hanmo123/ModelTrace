import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { BANK_ENCODINGS, packBank, parseBankManifest, type BankEncoding } from "./app/lib/bank-format.ts";

export default defineNuxtConfig({
  ssr: false,
  devtools: { enabled: false },
  devServer: { port: 4200 },
  runtimeConfig: {
    public: { proxyUrl: process.env.NUXT_PUBLIC_PROXY_URL || "" },
  },
  modules: [
    "@nuxtjs/tailwindcss",
    "shadcn-nuxt",
    "nuxt-gtag",
    (_options, nuxt) => {
      nuxt.hook("nitro:config", async (config) => {
        const source = await readFile(
          resolve(nuxt.options.rootDir, "../data/unified_bank.json"), "utf8",
        );
        const encoding = process.env.MODELTRACE_BANK_ENCODING ?? "float32";
        if (!BANK_ENCODINGS.some((codec) => codec === encoding)) {
          throw new Error(`Unsupported MODELTRACE_BANK_ENCODING: ${encoding}`);
        }
        const { manifest, buffer } = packBank(JSON.parse(source), encoding as BankEncoding);
        const vectors = Buffer.from(buffer);
        const name = `bank-${createHash("sha256").update(vectors).digest("hex")}.bin`;
        const metadata = JSON.stringify(parseBankManifest({ ...manifest, vectors: name }));
        // Nuxt can clear buildDir after initializing Nitro; keep these inputs outside it.
        const dir = resolve(
          nuxt.options.rootDir, "node_modules/.cache/modeltrace-bank",
          createHash("sha256").update(metadata).digest("hex"),
        );
        await mkdir(dir, { recursive: true });
        await Promise.all([
          writeFile(resolve(dir, name), vectors),
          writeFile(resolve(dir, "bank-manifest.json"), metadata),
        ]);
        config.publicAssets ??= [];
        config.publicAssets.push({ dir, baseURL: "/data", maxAge: 0 });
      });
    },
  ],
  gtag: {
    enabled:
      process.env.NODE_ENV === "production" &&
      process.env.NUXT_PUBLIC_GTAG_ENABLED !== "false",
    id: process.env.NUXT_PUBLIC_GTAG_ID || "G-R374H35YTH",
    // The client plugin excludes local previews before loading Google's script.
    initMode: "manual",
    config: {
      // Send one sanitized page_view from the client plugin, without duplicates.
      send_page_view: false,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
    },
  },
  css: ["~/assets/css/tailwind.css"],
  app: {
    baseURL: process.env.NUXT_APP_BASE_URL || '/',
    head: {
      htmlAttrs: { lang: "zh-CN" },
      title: "ModelTrace",
      meta: [
        { charset: "utf-8" },
        { name: "viewport", content: "width=device-width, initial-scale=1" },
        {
          name: "description",
          content: "在浏览器本地运行的语言模型指纹归因工具",
        },
      ],
    },
  },
  shadcn: {
    prefix: "",
    componentDir: "@/components/ui",
  },
  tailwindcss: {
    cssPath: "~/assets/css/tailwind.css",
    configPath: "tailwind.config.js",
  },
  compatibilityDate: "2025-01-01",
});
