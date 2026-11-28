export const MIN_QUEUE_CONCURRENCY = 1;
export const MAX_QUEUE_CONCURRENCY = 8;

function assertConcurrency(value: number) {
  if (
    !Number.isInteger(value) ||
    value < MIN_QUEUE_CONCURRENCY ||
    value > MAX_QUEUE_CONCURRENCY
  )
    throw new Error("Invalid concurrency");
}

/** One keyed queue for single-model and batch tests; duplicate clicks join a task. */
export function createTaskQueue<T>(initialConcurrency: number) {
  assertConcurrency(initialConcurrency);
  let concurrency = initialConcurrency;
  const pending: Array<() => void> = [];
  const tasks = new Map<string, Promise<T>>();
  let active = 0;

  function drain() {
    while (active < concurrency && pending.length) {
      active++;
      pending.shift()!();
    }
  }

  function enqueue(key: string, task: () => Promise<T>): Promise<T> {
    const existing = tasks.get(key);
    if (existing) return existing;
    let start!: () => void;
    const promise = new Promise<T>((resolve, reject) => {
      start = () => {
        const finish = () => {
          tasks.delete(key);
          active--;
          drain();
        };
        Promise.resolve()
          .then(task)
          .then(
            (value) => {
              finish();
              resolve(value);
            },
            (error) => {
              finish();
              reject(error);
            },
          );
      };
    });
    tasks.set(key, promise);
    pending.push(start);
    drain();
    return promise;
  }

  /** Raising the limit starts queued tasks now; lowering it never interrupts
   *  running tasks, new ones wait until enough of them finish. */
  function setConcurrency(value: number) {
    assertConcurrency(value);
    concurrency = value;
    drain();
  }

  return {
    enqueue,
    has: (key: string) => tasks.has(key),
    setConcurrency,
    concurrency: () => concurrency,
  };
}
