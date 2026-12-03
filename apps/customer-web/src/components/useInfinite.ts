import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";

/** Loads `path` page by page (offset/limit) as a sentinel element scrolls into view. */
export function useInfinite<T>(path: string | null, key: "items" | "results", pageSize = 24) {
  const [items, setItems] = useState<T[] | null>(null);
  const [extra, setExtra] = useState<any>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const sentinel = useRef<HTMLDivElement | null>(null);

  const load = useCallback(
    async (offset: number) => {
      if (!path) return;
      const gen = generation.current;
      setLoading(true);
      try {
        const sep = path.includes("?") ? "&" : "?";
        const r = await api(`${path}${sep}offset=${offset}&limit=${pageSize}`);
        if (gen !== generation.current) return;
        setItems((prev) => (offset === 0 ? r[key] : [...(prev ?? []), ...r[key]]));
        setHasMore(Boolean(r.has_more));
        if (offset === 0) setExtra(r);
      } catch (e) {
        if (gen === generation.current) setError((e as Error).message);
      } finally {
        if (gen === generation.current) setLoading(false);
      }
    },
    [path, key, pageSize],
  );

  useEffect(() => {
    generation.current++;
    setItems(null);
    setHasMore(false);
    setError(null);
    load(0);
  }, [load]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore) return;
    const obs = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && !loading) load(items?.length ?? 0);
    }, { rootMargin: "600px" });
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasMore, loading, items, load]);

  return { items, extra, hasMore, loading, error, sentinel };
}
