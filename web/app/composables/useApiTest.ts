import { createApiRunner, type ModelRunState } from "../lib/api-runner";
import { createTaskQueue } from "../lib/task-queue";
import { useDirectRouting } from "./useDirectRouting";

export type {
  StepState,
  RunStatus,
  PresetRunState,
  DegradationRunState,
} from "../lib/api-runner";

// All Nuxt composable consumers share the same queue and keyed state.
const queue = createTaskQueue<ModelRunState>(2);
export function useApiTest() {
  return createApiRunner({
    bank: useBank().bank,
    state: useState,
    reactive: (value) => reactive(value) as typeof value,
    routing: useDirectRouting(),
    queue,
  });
}
