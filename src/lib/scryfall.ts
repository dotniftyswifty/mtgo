import { catalogLookup } from "./catalog";
import { sql } from "./db";
import type { CardDef } from "./types";

const memory = new Map<string, CardDef>();

function imagePng(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const png = (value as { png?: unknown }).png;
  return typeof png === "string" && png.startsWith("https://") ? png : null;
}

function compact(card: Record<string, unknown>): CardDef {
  const facesRaw = Array.isArray(card.card_faces) ? (card.card_faces as Record<string, unknown>[]) : [];
  const faces = facesRaw.map((f) => ({
    name: String(f.name ?? ""),
    mana_cost: String(f.mana_cost ?? ""),
    type_line: String(f.type_line ?? ""),
    oracle_text: String(f.oracle_text ?? ""),
    colors: Array.isArray(f.colors) ? (f.colors as string[]) : [],
    power: (f.power as string | null) ?? null,
    toughness: (f.toughness as string | null) ?? null,
    loyalty: (f.loyalty as string | null) ?? null,
    image_png: imagePng(f.image_uris),
  }));
  const legalities = (card.legalities ?? {}) as Record<string, string>;
  return {
    name: String(card.name ?? ""),
    mana_cost: String(card.mana_cost ?? faces[0]?.mana_cost ?? ""),
    cmc: Number(card.cmc ?? 0),
    type_line: String(card.type_line ?? faces[0]?.type_line ?? ""),
    oracle_text: String(card.oracle_text ?? faces[0]?.oracle_text ?? ""),
    colors: Array.isArray(card.colors) ? (card.colors as string[]) : faces[0]?.colors ?? [],
    color_identity: Array.isArray(card.color_identity) ? (card.color_identity as string[]) : [],
    power: (card.power as string | null) ?? faces[0]?.power ?? null,
    toughness: (card.toughness as string | null) ?? faces[0]?.toughness ?? null,
    loyalty: (card.loyalty as string | null) ?? faces[0]?.loyalty ?? null,
    keywords: Array.isArray(card.keywords) ? (card.keywords as string[]) : [],
    produced_mana: Array.isArray(card.produced_mana) ? (card.produced_mana as string[]) : [],
    layout: (card.layout as string | null) ?? null,
    image_png: imagePng(card.image_uris) ?? faces[0]?.image_png ?? null,
    image_png_back: faces[1]?.image_png ?? null,
    card_faces: faces.length ? faces : null,
    legal_commander: legalities.commander,
  };
}

function hasCardImage(def: CardDef | null | undefined): def is CardDef {
  return Boolean(def?.image_png);
}

async function cacheGet(name: string): Promise<CardDef | null> {
  const mem = memory.get(name.toLowerCase());
  if (mem) return mem;
  const local = catalogLookup(name);
  if (local) {
    memory.set(name.toLowerCase(), local);
    return local;
  }
  try {
    const rows = await sql<{ data: CardDef }>("select data from card_cache where lower(name) = lower($1)", [name]);
    if (rows[0]?.data) {
      memory.set(name.toLowerCase(), rows[0].data);
      return rows[0].data;
    }
  } catch {
    // Cache table may not exist yet during first boot.
  }
  return null;
}

async function cachePut(def: CardDef): Promise<void> {
  memory.set(def.name.toLowerCase(), def);
  try {
    await sql(
      "insert into card_cache (name, data) values ($1, $2::jsonb) on conflict (name) do update set data = excluded.data, updated_at = now()",
      [def.name, JSON.stringify(def)],
    );
  } catch {
    // Ignore cache write failures; the in-memory copy still works for this process.
  }
}

async function scryfallFetch(url: string, init?: RequestInit): Promise<Response> {
  return fetch(url, {
    ...init,
    headers: {
      "User-Agent": "CommanderTable/1.0 (Grok Build play app)",
      Accept: "application/json",
      ...(init?.headers ?? {}),
    },
  });
}

export async function resolveCard(name: string): Promise<CardDef | null> {
  const cached = await cacheGet(name);
  if (hasCardImage(cached)) return cached;
  const exact = await scryfallFetch(`https://api.scryfall.com/cards/named?exact=${encodeURIComponent(name)}`);
  if (exact.ok) {
    const def = compact((await exact.json()) as Record<string, unknown>);
    await cachePut(def);
    return def;
  }
  const fuzzy = await scryfallFetch(`https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(name)}`);
  if (fuzzy.ok) {
    const def = compact((await fuzzy.json()) as Record<string, unknown>);
    await cachePut(def);
    return def;
  }
  return cached;
}

export async function resolveCards(names: string[]): Promise<{ found: Map<string, CardDef>; missing: string[] }> {
  const found = new Map<string, CardDef>();
  const missing: string[] = [];
  const need: string[] = [];
  for (const name of names) {
    const cached = await cacheGet(name);
    if (hasCardImage(cached)) found.set(name, cached);
    else need.push(name);
  }
  for (let i = 0; i < need.length; i += 75) {
    const batch = need.slice(i, i + 75);
    const res = await scryfallFetch("https://api.scryfall.com/cards/collection", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifiers: batch.map((name) => ({ name })) }),
    });
    if (!res.ok) {
      for (const name of batch) {
        const one = await resolveCard(name);
        if (one) found.set(name, one);
        else missing.push(name);
      }
      continue;
    }
    const data = (await res.json()) as { data?: Record<string, unknown>[]; not_found?: Array<{ name?: string }> };
    for (const card of data.data ?? []) {
      const def = compact(card);
      await cachePut(def);
      found.set(def.name, def);
      const front = def.name.split(" // ")[0];
      found.set(front, def);
    }
    for (const name of batch) {
      if (found.has(name)) continue;
      const frontHit = [...found.values()].find((d) => d.name === name || d.name.startsWith(`${name} //`));
      if (frontHit) found.set(name, frontHit);
    }
    for (const nf of data.not_found ?? []) {
      const name = nf.name ?? "";
      if (!name || found.has(name)) continue;
      const one = await resolveCard(name);
      if (one) found.set(name, one);
      else missing.push(name);
    }
  }
  return { found, missing };
}

export async function searchCards(query: string): Promise<CardDef[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const local = Object.values(
    Object.fromEntries(
      (await import("./catalog")).allCatalogNames()
        .filter((n) => n.toLowerCase().includes(q.toLowerCase()))
        .slice(0, 12)
        .map((n) => [n, catalogLookup(n)]),
    ),
  ).filter(Boolean) as CardDef[];
  const res = await scryfallFetch(
    `https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&unique=cards`,
  );
  if (!res.ok) return local;
  const data = (await res.json()) as { data?: Record<string, unknown>[] };
  const remote = (data.data ?? []).slice(0, 12).map(compact);
  for (const def of remote) await cachePut(def);
  const seen = new Set<string>();
  const out: CardDef[] = [];
  for (const def of [...remote, ...local]) {
    if (seen.has(def.name)) continue;
    seen.add(def.name);
    out.push(def);
  }
  return out.slice(0, 12);
}

export function getDef(name: string, extras?: Map<string, CardDef>): CardDef | null {
  return extras?.get(name) ?? catalogLookup(name) ?? memory.get(name.toLowerCase()) ?? null;
}

export async function resolveCardImage(name: string, face: "front" | "back" = "front"): Promise<string | null> {
  const def = await resolveCard(name);
  if (!def) return null;
  if (face === "back") return def.image_png_back ?? def.image_png ?? null;
  return def.image_png ?? null;
}

export async function resolveCardImages(names: string[]): Promise<Map<string, string>> {
  const { found } = await resolveCards(names);
  const images = new Map<string, string>();
  for (const name of names) {
    const def = found.get(name) ?? found.get(name.split(" // ")[0]);
    if (def?.image_png) images.set(name, def.image_png);
  }
  return images;
}
