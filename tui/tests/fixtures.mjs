import { readFileSync } from "node:fs";
import { shallowRef } from "vue";
import { createService } from "../dist/service.mjs";
import { emptySettings } from "../dist/store.mjs";
export const bank = JSON.parse(
  readFileSync(
    new URL("../dist/data/unified_bank.json", import.meta.url),
    "utf8",
  ),
);
export const numbers = Array.from(
  { length: 310 },
  (_, i) => ((i * 73) % 355) + 1,
).join(" ");
export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export function settings() {
  return {
    ...emptySettings(),
    providers: [
      {
        id: "p",
        name: "服务商 Alpha",
        baseUrl: "https://api.example.com/v1",
        channels: ["premium", "budget"].map((id, i) => ({
          id,
          name: i ? "经济渠道" : "优质渠道",
          multiplier: i ? "0.5" : "1.25",
          apiKey: `test-secret-${id}`,
          models: [
            {
              id: "same",
              model: "shared-model",
              apiType: i ? "responses" : "chat",
              temperature: null,
            },
            {
              id: "other",
              model: "other-model",
              apiType: "chat",
              temperature: 0.7,
            },
          ],
        })),
      },
    ],
  };
}
export function fixture(options = {}) {
  const calls = [];
  const saves = [];
  let active = 0;
  let peak = 0;
  const service = createService(
    options.settings ?? settings(),
    {
      write: (value) => {
        if (options.writeFailure) throw new Error("disk full");
        saves.push(structuredClone(value));
      },
    },
    bank,
    {
      createModel: (target, proxy) => ({ target, proxy }),
      request: async (config) => {
        calls.push(config);
        active++;
        peak = Math.max(peak, active);
        try {
          if (options.request) return await options.request(config);
          await delay(5);
          return {
            text: config.prompt.startsWith("what is your juice")
              ? "I can't disclose this"
              : numbers,
          };
        } finally {
          active--;
        }
      },
    },
    options.workerProxy === undefined
      ? undefined
      : { workerProxy: options.workerProxy },
  );
  return { service, calls, saves, peak: () => peak };
}
export async function idle(service) {
  for (let i = 0; i < 400 && service.busy(); i++) await delay(10);
  if (service.busy()) throw new Error("runner did not settle");
}
