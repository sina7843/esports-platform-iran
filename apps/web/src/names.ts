import { reactive, watch } from 'vue';
import { esp02, type NameRow } from './api/esp02';
import { session } from './session';

/**
 * Display names for internal ids. `nameOf(id)` may be called while rendering: unknown ids are collected, asked for in
 * one request and filled in reactively. null means the server does not name this id for the viewer.
 */
const known = reactive(new Map<string, NameRow | null>());
const wanted = new Set<string>();
const asked = new Set<string>();
const BATCH = 50; // server limit per request
let timer: ReturnType<typeof setTimeout> | undefined;

async function flush(): Promise<void> {
  timer = undefined;
  const ids = [...wanted];
  wanted.clear();
  // visitors may only ask for games, which the public catalogue already names
  const lookup = session.me
    ? (chunk: string[]) => esp02.names(chunk)
    : async () => ({ items: (await esp02.games({})).items.map((g) => ({ id: g.id, label: g.title, href: `/games/${g.id}` })) });
  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH);
    const rows = await lookup(chunk).then((r) => r.items, () => []);
    for (const id of chunk) known.set(id, rows.find((r) => r.id === id) ?? null);
  }
}

export function nameOf(id: string | null | undefined): NameRow | null {
  if (!id) return null;
  const row = known.get(id);
  if (row === undefined && !asked.has(id) && /^(usr|team|org|game|evt|mch|reg)_/.test(id)) {
    asked.add(id);
    wanted.add(id);
    timer ??= setTimeout(() => void flush(), 10);
  }
  return row ?? null;
}

/** For places that only take a string (titles, select labels); falls back to the id itself. */
export const labelOf = (id: string | null | undefined): string => nameOf(id)?.label ?? id ?? '—';

export function resetNames(): void {
  known.clear();
  asked.clear();
  wanted.clear();
}
// what a person may see named changes with the signed-in account
watch(() => session.me?.principal.id, resetNames);
