import { BASIC_LANDS, type CardDef } from "./types";
import { canBeCommander, legalPartnerPair } from "./mana";
import { resolveCards } from "./scryfall";
import banned from "../data/banned.json";

const BANNED = new Set([...(banned.names as string[]), ...(banned.fronts as string[])]);
const BASIC_TYPES: Record<string, string> = {
  Plains: "W",
  Island: "U",
  Swamp: "B",
  Mountain: "R",
  Forest: "G",
};

export type DeckEntry = { name: string; count: number };

export type ParsedDeck = {
  commanders: string[];
  cards: DeckEntry[];
};

export type DeckValidation = {
  ok: boolean;
  errors: string[];
  warnings: string[];
  commanders: string[];
  cards: DeckEntry[];
  total: number;
  colorIdentity: string[];
  defs: Record<string, CardDef>;
};

const LINE = /^(?:SB:\s*)?(?:(\d+)\s*[xX]?\s+)?(.+?)(?:\s+\*[^*]+\*)?$/;

export function parseDecklist(text: string): ParsedDeck {
  const commanders: string[] = [];
  const counts = new Map<string, number>();
  let section: "main" | "commander" | "side" = "main";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("//")) continue;
    const header = line.toLowerCase().replace(/:$/, "");
    if (header === "commander" || header === "commanders") {
      section = "commander";
      continue;
    }
    if (header === "deck" || header === "main" || header === "mainboard") {
      section = "main";
      continue;
    }
    if (header === "sideboard" || header === "maybeboard") {
      section = "side";
      continue;
    }
    if (section === "side") continue;
    const marked = /\*(?:cmdr|commander)\*/i.test(line) || /\((?:cmdr|commander)\)/i.test(line);
    const cleaned = line.replace(/\s+\*(?:cmdr|commander)\*/gi, "").replace(/\s+\((?:cmdr|commander)\)/gi, "");
    const match = cleaned.match(LINE);
    if (!match) continue;
    const count = match[1] ? Number(match[1]) : 1;
    const name = match[2].replace(/\s+\[[^\]]+\]\s*\w*$/, "").replace(/\s+\([A-Z0-9]{3,5}\)\s*\w*$/, "").trim();
    if (!name) continue;
    if (section === "commander" || marked) {
      if (!commanders.includes(name)) commanders.push(name);
    }
    counts.set(name, (counts.get(name) ?? 0) + count);
  }
  return {
    commanders,
    cards: [...counts.entries()].map(([name, count]) => ({ name, count })),
  };
}

export async function validateDeck(input: {
  commanders?: string[];
  cards: DeckEntry[];
}): Promise<DeckValidation> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const names = [...new Set(input.cards.map((c) => c.name))];
  const { found, missing } = await resolveCards(names);
  if (missing.length) errors.push(`Unknown cards: ${missing.join(", ")}`);

  const defs: Record<string, CardDef> = {};
  for (const [name, def] of found) defs[name] = def;

  let commanders = (input.commanders ?? []).filter(Boolean);
  if (!commanders.length) {
    const legendaries = input.cards
      .map((c) => found.get(c.name))
      .filter((d): d is CardDef => !!d && canBeCommander(d));
    if (legendaries.length === 1) commanders = [legendaries[0].name];
  }
  if (!commanders.length) errors.push("Choose a commander. A Commander deck needs a legendary creature, or a card that says it can be your commander.");
  if (commanders.length > 2) errors.push("A Commander deck can have at most two commanders.");
  if (commanders.length === 2) {
    const a = found.get(commanders[0]) ?? [...found.values()].find((d) => d.name === commanders[0]);
    const b = found.get(commanders[1]) ?? [...found.values()].find((d) => d.name === commanders[1]);
    if (a && b && !legalPartnerPair(a, b)) {
      errors.push(`${a.name} and ${b.name} are not a legal partner pairing.`);
    }
  }

  for (const name of commanders) {
    const def = found.get(name) ?? [...found.values()].find((d) => d.name === name);
    if (!def) errors.push(`Commander not found: ${name}`);
    else if (!canBeCommander(def)) errors.push(`${def.name} cannot be a commander.`);
    if (!input.cards.some((c) => c.name === name || found.get(c.name)?.name === def?.name)) {
      errors.push(`${name} must be in the decklist.`);
    }
  }

  const total = input.cards.reduce((sum, c) => sum + c.count, 0);
  if (total !== 100) errors.push(`A Commander deck must have 100 cards, including the commander. This list has ${total}.`);

  for (const entry of input.cards) {
    const def = found.get(entry.name);
    const cardName = def?.name ?? entry.name;
    if (entry.count < 1) errors.push(`${cardName} has an invalid count.`);
    if (entry.count > 1 && !BASIC_LANDS.has(cardName) && !BASIC_LANDS.has(entry.name)) {
      errors.push(`${cardName} is not a basic land, so Commander allows only one copy. This list has ${entry.count}.`);
    }
    if (def?.legal_commander === "banned" || BANNED.has(cardName) || BANNED.has(entry.name)) {
      errors.push(`${cardName} is banned in Commander.`);
    }
  }

  const identity = new Set<string>();
  for (const name of commanders) {
    const def = found.get(name) ?? [...found.values()].find((d) => d.name === name);
    for (const c of def?.color_identity ?? []) identity.add(c);
  }
  for (const entry of input.cards) {
    const def = found.get(entry.name);
    if (!def) continue;
    const extra = def.color_identity.filter((c) => !identity.has(c));
    if (extra.length) {
      errors.push(`${def.name} is outside the commander's color identity (${[...identity].join("") || "colorless"}).`);
    }
    for (const [basic, color] of Object.entries(BASIC_TYPES)) {
      if (new RegExp(`\\b${basic}\\b`).test(def.type_line) && !identity.has(color) && !BASIC_LANDS.has(def.name)) {
        errors.push(`${def.name} has the ${basic} land type, so it needs ${color} in the commander's color identity.`);
      }
      if (BASIC_LANDS.has(def.name) && BASIC_TYPES[def.name.replace("Snow-Covered ", "")] && !identity.has(BASIC_TYPES[def.name.replace("Snow-Covered ", "")])) {
        errors.push(`${def.name} is outside the commander's color identity.`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    commanders,
    cards: input.cards,
    total,
    colorIdentity: [...identity],
    defs,
  };
}
