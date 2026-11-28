import { createApiRunner, type ModelRunState } from "../lib/api-runner";
import {
  createTaskQueue,
  MAX_QUEUE_CONCURRENCY,
  MIN_QUEUE_CONCURRENCY,
} from "../lib/task-queue";
import { useDirectRouting } from "./useDirectRouting";

export type {
  StepState,
  RunStatus,
  PresetRunState,
  DegradationRunState,
} from "../lib/api-runner";

const DEFAULT_CONCURRENCY = 2;
const CONCURRENCY_STORAGE_KEY = "modeltrace.test-concurrency.v1";
const PARALLEL_CHALLENGES_STORAGE_KEY = "modeltrace.parallel-challenges.v1";
export const CONCURRENCY_OPTIONS = [1, 2, 3, 4, 6, 8] as const;

// All Nuxt composable consumers share the same queue and keyed state.
const queue = createTaskQueue<ModelRunState>(DEFAULT_CONCURRENCY);
export function useApiTest() {
  return createApiRunner({
    bank: useBank().bank,
    state: useState,
    reactive: (value) => reactive(value) as typeof value,
    routing: useDirectRouting(),
    queue,
    parallelChallenges: useParallelChallenges().enabled,
  });
}

/** Send a model's three challenges at once instead of one after another.
 *  Faster, but early stopping can then only cancel requests in flight. */
export function useParallelChallenges() {
  const enabled = useState<boolean>("modeltrace:parallel-challenges", () => {
    if (import.meta.client) {
      try {
        return localStorage.getItem(PARALLEL_CHALLENGES_STORAGE_KEY) === "true";
      } catch {
        // Storage can be unavailable; default to sequential challenges.
      }
    }
    return false;
  });

  function setEnabled(value: boolean) {
    enabled.value = value;
    try {
      if (value) localStorage.setItem(PARALLEL_CHALLENGES_STORAGE_KEY, "true");
      else localStorage.removeItem(PARALLEL_CHALLENGES_STORAGE_KEY);
    } catch {
      // Keep the in-memory setting for this session.
    }
  }

  return { enabled, setEnabled };
}

function validConcurrency(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_QUEUE_CONCURRENCY &&
    value <= MAX_QUEUE_CONCURRENCY
  );
}

/** How many models are tested at once. Each model still sends its challenges
 *  one after another so early stopping keeps saving requests. */
export function useTestConcurrency() {
  const concurrency = useState<number>("modeltrace:test-concurrency", () => {
    if (import.meta.client) {
      try {
        const saved = Number(localStorage.getItem(CONCURRENCY_STORAGE_KEY));
        if (validConcurrency(saved)) return saved;
      } catch {
        // Storage can be unavailable; fall back to the default.
      }
    }
    return DEFAULT_CONCURRENCY;
  });
  queue.setConcurrency(concurrency.value);

  function setConcurrency(value: number) {
    if (!validConcurrency(value)) return;
    concurrency.value = value;
    queue.setConcurrency(value);
    try {
      localStorage.setItem(CONCURRENCY_STORAGE_KEY, String(value));
    } catch {
      // Keep the in-memory setting for this session.
    }
  }

  return { concurrency, setConcurrency };
}
