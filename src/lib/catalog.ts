import catalogJson from "../data/catalog.json";
import type { CardDef } from "./types";

const catalog = catalogJson as Record<string, CardDef>;

export function catalogLookup(name: string): CardDef | null {
  if (catalog[name]) return catalog[name];
  const front = name.split(" // ")[0];
  if (catalog[front]) return catalog[front];
  const lower = name.toLowerCase();
  for (const [key, def] of Object.entries(catalog)) {
    if (key.toLowerCase() === lower) return def;
  }
  return null;
}

export function allCatalogNames(): string[] {
  return Object.keys(catalog);
}
