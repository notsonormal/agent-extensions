// The prompt cache length of a sub-agent's requests. No pi imports, so plain
// `node --test` can load it.
//
// A shell may export PI_CACHE_RETENTION=long for the main agent, which waits on
// the person between turns. A sub-agent has no long pauses, so the dearer 1-hour
// cache write never pays for itself: its requests ask for the 5-minute cache.
// pi reads the request option before the environment variable. An option that is
// already set wins (compaction sends "none").

export const CHILD_CACHE_RETENTION = "short";

export function childRequestOptions<T extends { cacheRetention?: string }>(options: T | undefined): T {
  return { ...options, cacheRetention: options?.cacheRetention ?? CHILD_CACHE_RETENTION } as T;
}
