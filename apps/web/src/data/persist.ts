import type { PersistedClient, Persister, PersistQueryClientOptions } from '@tanstack/react-query-persist-client';
import { storedSession } from '@/supabase';

/** The snapshot keeps positions in a Map, which JSON can't hold on its own. */
function replacer(_key: string, value: unknown) {
  return value instanceof Map ? { __map: [...value.entries()] } : value;
}

function reviver(_key: string, value: unknown) {
  return value && typeof value === 'object' && '__map' in value ? new Map((value as { __map: [unknown, unknown][] }).__map) : value;
}

const LEGACY_CACHE_KEY = 'board-cache';

let persistUserId: string | null = storedSession()?.userId ?? null;

export function boardCacheKey(userId: string): string {
  return `${LEGACY_CACHE_KEY}:${userId}`;
}

/** Whose board is kept in localStorage. Null while nobody is signed in. */
export function setBoardCacheUser(userId: string | null): void {
  persistUserId = userId;
}

function cacheKeys(): string[] {
  const keys: string[] = [];
  for (let i = 0; i < window.localStorage.length; i++) {
    const key = window.localStorage.key(i);
    if (key === LEGACY_CACHE_KEY || key?.startsWith(`${LEGACY_CACHE_KEY}:`)) keys.push(key);
  }
  return keys;
}

/** Drops every saved board, including the old unscoped key. */
export function clearPersistedBoardCache(): void {
  for (const key of cacheKeys()) window.localStorage.removeItem(key);
}

function activeCacheKey(): string | null {
  const userId = persistUserId ?? storedSession()?.userId ?? null;
  return userId ? boardCacheKey(userId) : null;
}

function scopedPersister(): Persister {
  return {
    persistClient: async (client: PersistedClient) => {
      const key = activeCacheKey();
      if (!key) return;
      window.localStorage.removeItem(LEGACY_CACHE_KEY);
      window.localStorage.setItem(key, JSON.stringify(client, replacer));
    },
    restoreClient: async () => {
      const key = activeCacheKey();
      if (!key) return undefined;
      const text = window.localStorage.getItem(key);
      if (!text) return undefined;
      return JSON.parse(text, reviver) as PersistedClient;
    },
    removeClient: async () => {
      const key = activeCacheKey();
      if (key) window.localStorage.removeItem(key);
      window.localStorage.removeItem(LEGACY_CACHE_KEY);
    },
  };
}

/**
 * Keeps the last-loaded board in localStorage, so the installed app opens with it at once and
 * still shows it offline. Search results aren't kept. The copy is stored per signed-in user.
 */
export const persistOptions: Omit<PersistQueryClientOptions, 'queryClient'> = {
  persister: scopedPersister(),
  // Also the query gcTime, so it has to stay under setTimeout's limit of about 24.8 days.
  maxAge: 1000 * 60 * 60 * 24 * 7,
  buster: 'v4',
  dehydrateOptions: {
    shouldDehydrateQuery: (query) => query.queryKey[0] === 'snapshot' && query.state.status === 'success' && query.queryKey[1] === persistUserId,
  },
};
