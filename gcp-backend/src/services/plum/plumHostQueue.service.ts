export type PlumHostQueuePriority = "production" | "dry_run";

type QueueEntry<T> = {
  id: number;
  label: string;
  priority: PlumHostQueuePriority;
  task: () => Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
  timeout: NodeJS.Timeout;
};

type EnqueueInput<T> = {
  label: string;
  priority: PlumHostQueuePriority;
  waitTimeoutMs: number;
  task: () => Promise<T>;
};

const PRIORITY_ORDER: Record<PlumHostQueuePriority, number> = {
  production: 0,
  dry_run: 1,
};

export class PlumHostQueueWaitTimeoutError extends Error {
  constructor(
    readonly label: string,
    readonly waitTimeoutMs: number,
  ) {
    super(
      `Plum host queue wait timed out after ${waitTimeoutMs}ms for ${label}`,
    );
    this.name = "PlumHostQueueWaitTimeoutError";
  }
}

export class PlumHostRequestQueue {
  private entries: Array<QueueEntry<unknown>> = [];
  private nextId = 1;
  private active = false;

  enqueue<T>(input: EnqueueInput<T>): Promise<T> {
    const waitTimeoutMs = Math.max(1, Math.floor(input.waitTimeoutMs));

    return new Promise<T>((resolve, reject) => {
      const id = this.nextId;
      this.nextId += 1;

      const timeout = setTimeout(() => {
        const index = this.entries.findIndex((entry) => entry.id === id);
        if (index < 0) return;
        this.entries.splice(index, 1);
        reject(new PlumHostQueueWaitTimeoutError(input.label, waitTimeoutMs));
      }, waitTimeoutMs);

      this.entries.push({
        id,
        label: input.label,
        priority: input.priority,
        task: input.task,
        resolve,
        reject,
        timeout,
      } as QueueEntry<unknown>);
      this.drain();
    });
  }

  private takeNext(): QueueEntry<unknown> | null {
    if (this.entries.length === 0) return null;

    let nextIndex = 0;
    for (let index = 1; index < this.entries.length; index += 1) {
      const candidate = this.entries[index];
      const current = this.entries[nextIndex];
      const candidatePriority = PRIORITY_ORDER[candidate.priority];
      const currentPriority = PRIORITY_ORDER[current.priority];
      if (
        candidatePriority < currentPriority ||
        (candidatePriority === currentPriority && candidate.id < current.id)
      ) {
        nextIndex = index;
      }
    }

    const [entry] = this.entries.splice(nextIndex, 1);
    return entry ?? null;
  }

  private drain(): void {
    if (this.active) return;

    const entry = this.takeNext();
    if (!entry) return;

    this.active = true;
    clearTimeout(entry.timeout);

    void Promise.resolve()
      .then(entry.task)
      .then(entry.resolve, entry.reject)
      .finally(() => {
        this.active = false;
        this.drain();
      });
  }
}

const sharedPlumHostQueue = new PlumHostRequestQueue();

export function enqueuePlumHostRequest<T>(input: EnqueueInput<T>): Promise<T> {
  return sharedPlumHostQueue.enqueue(input);
}
