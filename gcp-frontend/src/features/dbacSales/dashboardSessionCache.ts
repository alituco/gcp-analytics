type Loader<T> = (signal: AbortSignal) => Promise<T>;
export type ResourceSnapshot<T> = {
  data: T | null;
  loading: boolean;
  error: string;
};
type Entry<T> = ResourceSnapshot<T> & {
  loadedAt: number;
  version: number;
  listeners: Set<() => void>;
  loader?: Loader<T>;
  controller?: AbortController;
  promise?: Promise<T>;
  ttl: number;
};

/** Exists only while this dashboard is mounted; contains no persistent cache. */
export class DashboardSessionCache {
  private entries = new Map<string, Entry<unknown>>();

  private entry<T>(key: string): Entry<T> {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        data: null,
        loading: false,
        error: "",
        loadedAt: 0,
        version: 0,
        listeners: new Set(),
        ttl: 60_000,
      };
      this.entries.set(key, entry);
    }
    return entry as Entry<T>;
  }

  peek<T>(key: string): T | null {
    return this.entry<T>(key).data;
  }

  isFresh(key: string, ttl = 60_000) {
    const entry = this.entry(key);
    return (
      entry.data !== null &&
      entry.loadedAt > 0 &&
      Date.now() - entry.loadedAt < ttl
    );
  }

  snapshot<T>(key: string): ResourceSnapshot<T> {
    const { data, loading, error } = this.entry<T>(key);
    return { data, loading, error };
  }

  subscribe(key: string, listener: () => void) {
    const entry = this.entry(key);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }

  read<T>(key: string, loader: Loader<T>, ttl = 60_000): Promise<T> {
    const entry = this.entry<T>(key);
    entry.loader = loader;
    entry.ttl = ttl;
    if (entry.promise) return entry.promise;
    if (entry.data !== null && this.isFresh(key, ttl))
      return Promise.resolve(entry.data);
    const controller = new AbortController();
    const version = entry.version;
    entry.controller = controller;
    entry.loading = true;
    entry.error = "";
    const promise = Promise.resolve()
      .then(() => loader(controller.signal))
      .then((data) => {
        if (!controller.signal.aborted && entry.version === version) {
          entry.data = data;
          entry.loadedAt = Date.now();
        }
        return data;
      })
      .catch((caught) => {
        if (!controller.signal.aborted && entry.version === version)
          entry.error =
            caught instanceof Error ? caught.message : "Unable to load data.";
        throw caught;
      })
      .finally(() => {
        if (entry.promise !== promise) return;
        entry.promise = undefined;
        entry.controller = undefined;
        entry.loading = false;
        this.notify(entry);
      });
    entry.promise = promise;
    this.notify(entry);
    return promise;
  }

  invalidatePrefixes(...prefixes: string[]) {
    for (const [key, entry] of this.entries) {
      if (!prefixes.some((prefix) => key.startsWith(prefix))) continue;
      entry.version += 1;
      entry.controller?.abort();
      entry.controller = undefined;
      entry.promise = undefined;
      entry.loadedAt = 0;
      entry.loading = false;
      entry.error = "";
      this.notify(entry);
      if (entry.listeners.size && entry.loader)
        void this.read(key, entry.loader, entry.ttl).catch(() => undefined);
    }
  }

  clear() {
    for (const entry of this.entries.values()) {
      entry.version += 1;
      entry.controller?.abort();
      entry.data = null;
      entry.promise = undefined;
      entry.loading = false;
      entry.error = "";
      entry.loadedAt = 0;
      this.notify(entry);
    }
    this.entries.clear();
  }

  private notify(entry: Entry<unknown>) {
    for (const listener of entry.listeners) listener();
  }
}
