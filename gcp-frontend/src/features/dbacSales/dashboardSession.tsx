import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  DashboardSessionCache,
  type ResourceSnapshot,
} from "./dashboardSessionCache";

const DashboardSessionContext = createContext<DashboardSessionCache | null>(
  null,
);

export function DashboardSessionProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [cache] = useState(() => new DashboardSessionCache());
  useEffect(() => () => cache.clear(), [cache]);
  return (
    <DashboardSessionContext.Provider value={cache}>
      {children}
    </DashboardSessionContext.Provider>
  );
}

export function useDashboardSession() {
  const cache = useContext(DashboardSessionContext);
  if (!cache) throw new Error("Shopify dashboard cache is unavailable.");
  return cache;
}

export function useDashboardResource<T>(
  key: string,
  loader: (signal: AbortSignal) => Promise<T>,
  { enabled = true, ttl = 60_000 }: { enabled?: boolean; ttl?: number } = {},
) {
  const cache = useDashboardSession();
  const loaderRef = useRef({ key, loader });
  loaderRef.current = { key, loader };
  const [state, setState] = useState<{
    key: string;
    snapshot: ResourceSnapshot<T>;
  }>(() => ({ key, snapshot: cache.snapshot<T>(key) }));
  const snapshot = state.key === key ? state.snapshot : cache.snapshot<T>(key);
  const stale = enabled && snapshot.data !== null && !cache.isFresh(key, ttl);
  useEffect(() => {
    if (!enabled) return;
    const update = () => setState({ key, snapshot: cache.snapshot<T>(key) });
    const unsubscribe = cache.subscribe(key, update);
    update();
    const subscribedLoader = loaderRef.current.loader;
    void cache
      .read(
        key,
        (signal) =>
          (loaderRef.current.key === key
            ? loaderRef.current.loader
            : subscribedLoader)(signal),
        ttl,
      )
      .catch(() => undefined);
    return unsubscribe;
  }, [cache, key, enabled, ttl, stale]);
  return {
    ...snapshot,
    loading: enabled && snapshot.data === null && !snapshot.error,
    refreshing: enabled && snapshot.loading && snapshot.data !== null,
    stale,
    refresh: () => cache.invalidatePrefixes(key),
  };
}
