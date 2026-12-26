import type { CardDef, Color, ManaPool } from "./types";

export const COLORS: Color[] = ["W", "U", "B", "R", "G", "C"];

export function emptyMana(): ManaPool {
  return { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
}

export function cloneMana(pool: ManaPool): ManaPool {
  return { ...pool };
}

export function manaTotal(pool: ManaPool): number {
  return COLORS.reduce((sum, c) => sum + pool[c], 0);
}

export type ManaNeed = {
  generic: number;
  colored: Partial<Record<Color, number>>;
  hybrid: Array<[Color, Color]>;
  xCount: number;
};

export function parseManaCost(cost: string, xValue = 0): ManaNeed {
  const need: ManaNeed = { generic: 0, colored: {}, hybrid: [], xCount: 0 };
  const symbols = cost.match(/\{[^}]+\}/g) ?? [];
  for (const raw of symbols) {
    const s = raw.slice(1, -1).toUpperCase();
    if (s === "X") {
      need.generic += xValue;
      need.xCount += 1;
    } else if (/^\d+$/.test(s)) {
      need.generic += Number(s);
    } else if (s === "W" || s === "U" || s === "B" || s === "R" || s === "G" || s === "C") {
      need.colored[s] = (need.colored[s] ?? 0) + 1;
    } else if (s.includes("/")) {
      const [a, b] = s.split("/");
      if (isColor(a) && isColor(b)) need.hybrid.push([a, b]);
      else if (isColor(a) && /^\d+$/.test(b)) {
        need.hybrid.push([a, "C"]);
        need.generic += 0;
      } else need.generic += 1;
    } else {
      need.generic += 1;
    }
  }
  return need;
}

function isColor(s: string): s is Color {
  return s === "W" || s === "U" || s === "B" || s === "R" || s === "G" || s === "C";
}

export function canPay(pool: ManaPool, cost: string, xValue = 0): boolean {
  return payMana(cloneMana(pool), cost, xValue) !== null;
}

export function payMana(pool: ManaPool, cost: string, xValue = 0): ManaPool | null {
  const need = parseManaCost(cost, xValue);
  const next = cloneMana(pool);
  for (const color of COLORS) {
    const n = need.colored[color] ?? 0;
    if (next[color] < n) return null;
    next[color] -= n;
  }
  for (const [a, b] of need.hybrid) {
    if (next[a] > 0) next[a] -= 1;
    else if (next[b] > 0) next[b] -= 1;
    else return null;
  }
  let generic = need.generic;
  for (const color of ["C", "W", "U", "B", "R", "G"] as Color[]) {
    const use = Math.min(next[color], generic);
    next[color] -= use;
    generic -= use;
  }
  if (generic > 0) return null;
  return next;
}

export type ManaAbility = {
  produce: Partial<Record<Color, number>>;
  choose?: Color[];
  anyCommander?: boolean;
  label: string;
};

export function manaAbilities(def: CardDef | null, commanderIdentity: string[]): ManaAbility[] {
  if (!def) return [];
  const text = `${def.oracle_text}\n${(def.card_faces ?? []).map((f) => f.oracle_text).join("\n")}`;
  const abilities: ManaAbility[] = [];
  const lines = text.split("\n");
  for (const line of lines) {
    if (!/\{T\}:/.test(line) || !/Add /.test(line)) continue;
    if (/Spend this mana only/.test(line)) continue;
    if (/any color in your commander.?s color identity/i.test(line)) {
      const choose = (commanderIdentity.length ? commanderIdentity : ["W", "U", "B", "R", "G"]).filter(isColor);
      abilities.push({ produce: {}, choose: choose as Color[], anyCommander: true, label: line.trim() });
      continue;
    }
    if (/one mana of any color/i.test(line) || /any color/i.test(line)) {
      abilities.push({ produce: {}, choose: ["W", "U", "B", "R", "G"], label: line.trim() });
      continue;
    }
    const add = line.split("Add ")[1] ?? "";
    const orMatch = add.match(/\{([WUBRGC])\} or \{([WUBRGC])\}/i);
    if (orMatch) {
      abilities.push({
        produce: {},
        choose: [orMatch[1].toUpperCase() as Color, orMatch[2].toUpperCase() as Color],
        label: line.trim(),
      });
      continue;
    }
    const symbols = add.match(/\{[WUBRGC0-9]+\}/gi) ?? [];
    if (symbols.length) {
      const produce: Partial<Record<Color, number>> = {};
      for (const sym of symbols) {
        const inner = sym.slice(1, -1).toUpperCase();
        if (/^\d+$/.test(inner)) produce.C = (produce.C ?? 0) + Number(inner);
        else if (isColor(inner)) produce[inner] = (produce[inner] ?? 0) + 1;
      }
      abilities.push({ produce, label: line.trim() });
    }
  }
  if (!abilities.length && /Land/i.test(def.type_line) && def.produced_mana.length) {
    const colors = def.produced_mana.filter(isColor) as Color[];
    if (colors.length === 1) abilities.push({ produce: { [colors[0]]: 1 }, label: `Add {${colors[0]}}` });
    else if (colors.length > 1) abilities.push({ produce: {}, choose: colors, label: "Add one mana this land produces" });
  }
  return abilities;
}

export function printedPower(def: CardDef | null): number {
  const raw = def?.power ?? def?.card_faces?.[0]?.power ?? "0";
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

export function printedToughness(def: CardDef | null): number {
  const raw = def?.toughness ?? def?.card_faces?.[0]?.toughness ?? "0";
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

export function isLand(def: CardDef | null): boolean {
  return !!def && /\bLand\b/.test(def.type_line);
}

export function isCreature(def: CardDef | null): boolean {
  return !!def && /\bCreature\b/.test(def.type_line);
}

export function isInstant(def: CardDef | null): boolean {
  return !!def && /\bInstant\b/.test(def.type_line);
}

export function isSorcery(def: CardDef | null): boolean {
  return !!def && /\bSorcery\b/.test(def.type_line);
}

export function isPermanent(def: CardDef | null): boolean {
  if (!def) return false;
  return /\b(Creature|Artifact|Enchantment|Planeswalker|Land|Battle)\b/.test(def.type_line);
}

export function hasKeyword(def: CardDef | null, keyword: string): boolean {
  if (!def) return false;
  if (def.keywords.some((k) => k.toLowerCase() === keyword.toLowerCase())) return true;
  const texts = [def.oracle_text, ...(def.card_faces ?? []).map((face) => face.oracle_text)];
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const ability = new RegExp(`(?:^|[\\n,])\\s*${escaped}\\b`, "i");
  const granted = new RegExp(`\\b(?:has|have|gains?)\\s+${escaped}\\b`, "i");
  return texts.some((text) => ability.test(text ?? "") || granted.test(text ?? ""));
}

export function cantBeBlocked(def: CardDef | null): boolean {
  if (!def) return false;
  const text = `${def.oracle_text}\n${(def.card_faces ?? []).map((face) => face.oracle_text).join("\n")}`;
  return /can't be blocked/i.test(text);
}

export function canBlockAttacker(blocker: CardDef | null, attacker: CardDef | null): string | null {
  if (!isCreature(blocker)) return "Only creatures can block.";
  if (cantBeBlocked(attacker)) return `${attacker?.name ?? "That creature"} can't be blocked.`;
  if (hasKeyword(attacker, "Flying") && !hasKeyword(blocker, "Flying") && !hasKeyword(blocker, "Reach")) {
    return `${blocker?.name ?? "That creature"} cannot block ${attacker?.name ?? "that creature"} because it has flying.`;
  }
  return null;
}

export function canBeCommander(def: CardDef | null): boolean {
  if (!def) return false;
  const text = `${def.oracle_text}\n${(def.card_faces ?? []).map((f) => f.oracle_text).join("\n")}`;
  const type = `${def.type_line} ${(def.card_faces ?? []).map((f) => f.type_line).join(" ")}`;
  if (/can be your commander/i.test(text)) return true;
  if (/\bLegendary\b/.test(type) && /\bCreature\b/.test(type)) return true;
  if (/\bLegendary\b/.test(type) && /\bVehicle\b/.test(type)) return true;
  if (/\bLegendary\b/.test(type) && /\bSpacecraft\b/.test(type) && def.power && def.toughness) return true;
  return false;
}

export function partnerKind(def: CardDef | null): string | null {
  if (!def) return null;
  const text = `${def.oracle_text}\n${(def.card_faces ?? []).map((f) => f.oracle_text).join("\n")}`;
  if (/Partner with /i.test(text)) {
    const m = text.match(/Partner with ([^\n(]+)/i);
    return m ? `with:${m[1].trim()}` : "with";
  }
  if (/Friends forever/i.test(text)) return "friends";
  if (/Choose a Background/i.test(text)) return "background-chooser";
  if (/\bBackground\b/.test(def.type_line) && /\bLegendary\b/.test(def.type_line)) return "background";
  if (/Doctor's companion/i.test(text)) return "doctors-companion";
  if (/\bTime Lord Doctor\b/.test(def.type_line)) return "doctor";
  if (/\bPartner\b/i.test(text)) return "partner";
  return null;
}

export function legalPartnerPair(a: CardDef, b: CardDef): boolean {
  const ka = partnerKind(a);
  const kb = partnerKind(b);
  if (!ka || !kb) return false;
  if (ka === "partner" && kb === "partner") return true;
  if (ka === "friends" && kb === "friends") return true;
  if (ka.startsWith("with:") && kb.startsWith("with:")) {
    return ka.slice(5) === b.name || kb.slice(5) === a.name;
  }
  if ((ka === "background-chooser" && kb === "background") || (kb === "background-chooser" && ka === "background")) return true;
  if ((ka === "doctors-companion" && kb === "doctor") || (kb === "doctors-companion" && ka === "doctor")) return true;
  return false;
}
