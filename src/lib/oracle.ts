import type { CardDef, Color, GameState, PlayerState, Seat } from "./types";

export type UnlessCheck =
  | { kind: "basicLands"; count: number }
  | { kind: "otherLandsAtLeast"; count: number }
  | { kind: "otherLandsAtMost"; count: number }
  | { kind: "opponents"; count: number }
  | { kind: "opponentLands"; count: number }
  | { kind: "landTypes"; types: string[]; otherOnly?: boolean; count?: number };

export type EnterReplacement =
  | { kind: "always" }
  | { kind: "unless"; check: UnlessCheck }
  | { kind: "ifOtherLands"; count: number }
  | { kind: "payLife"; life: number }
  | { kind: "reveal"; types: string[] };

export type SpellEffect =
  | { kind: "draw"; count: number; who: "you" | "targetPlayer" }
  | { kind: "gainLife"; count: number }
  | { kind: "loseLife"; count: number; who: "you" | "targetPlayer" }
  | { kind: "damageAny"; amount: number }
  | { kind: "damageCreature"; amount: number }
  | { kind: "destroyCreature" }
  | { kind: "exileCreature" }
  | { kind: "counterSpell"; noncreatureOnly?: boolean }
  | { kind: "scry"; count: number }
  | { kind: "search"; search: SearchSpec };

export type SearchFilter = {
  basicLand?: boolean;
  land?: boolean;
  landTypes?: string[];
  basicTypes?: string[];
  gate?: boolean;
  anyCard?: boolean;
};

export type SearchSpec = {
  max: number;
  filter: SearchFilter;
  toBattlefield: number;
  toHand: number;
  tapped: boolean;
  optional: boolean;
  shareType: boolean;
  untapIfLandsAtLeast?: number;
  prompt: string;
};

export type ActivatedAbility = {
  id: string;
  label: string;
  manaCost: string;
  tap: boolean;
  sacrificeSelf: boolean;
  fromHand?: boolean;
  search: SearchSpec;
};

export type ParsedOracle = {
  text: string;
  enterTapped: EnterReplacement | null;
  enterCounters: Array<{ counter: string; count: number }>;
  etb: SpellEffect[];
  spell: SpellEffect[];
  activated: ActivatedAbility[];
  needsTarget: "any" | "creature" | "player" | "spell" | null;
};

const BASIC_TYPES = ["Plains", "Island", "Swamp", "Mountain", "Forest"];
const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

export function oracleText(def: CardDef | null): string {
  if (!def) return "";
  return `${def.oracle_text ?? ""}\n${(def.card_faces ?? []).map((face) => face.oracle_text).join("\n")}`.trim();
}

function parseCount(raw: string): number | null {
  if (/^\d+$/.test(raw)) return Number(raw);
  return NUMBER_WORDS[raw.toLowerCase()] ?? null;
}

function landTypesIn(text: string): string[] {
  return BASIC_TYPES.filter((type) => new RegExp(`\\b${type}\\b`, "i").test(text));
}

export function parseEnterTapped(text: string): EnterReplacement | null {
  if (!/enters(?: the battlefield)? tapped/i.test(text) && !/enters tapped/i.test(text)) return null;
  const pay = text.match(/you may pay (\d+) life\. If you don't, it enters tapped/i);
  if (pay) return { kind: "payLife", life: Number(pay[1]) };
  const reveal = text.match(/you may reveal (?:a |an )?(.+?) card from your hand\. If you don't, (?:this land|it) enters tapped/i);
  if (reveal) return { kind: "reveal", types: landTypesIn(reveal[1]).length ? landTypesIn(reveal[1]) : reveal[1].split(/\s+or\s+/i).map((part) => part.replace(/ card$/i, "").trim()) };
  if (/enters tapped unless you control two or more basic lands/i.test(text)) {
    return { kind: "unless", check: { kind: "basicLands", count: 2 } };
  }
  if (/enters tapped unless you control two or more other lands/i.test(text)) {
    return { kind: "unless", check: { kind: "otherLandsAtLeast", count: 2 } };
  }
  if (/enters tapped unless you control two or fewer other lands/i.test(text)) {
    return { kind: "unless", check: { kind: "otherLandsAtMost", count: 2 } };
  }
  if (/enters tapped unless you have two or more opponents/i.test(text)) {
    return { kind: "unless", check: { kind: "opponents", count: 2 } };
  }
  if (/enters tapped unless your opponents control eight or more lands/i.test(text)) {
    return { kind: "unless", check: { kind: "opponentLands", count: 8 } };
  }
  const three = text.match(/enters tapped unless you control three or more other (Plains|Island|Swamp|Mountain|Forest)s/i);
  if (three) return { kind: "unless", check: { kind: "landTypes", types: [three[1]], otherOnly: true, count: 3 } };
  const unlessTypes = text.match(/enters tapped unless you control (?:a |an )?([^.]+)/i);
  if (unlessTypes) {
    const types = landTypesIn(unlessTypes[1]);
    if (types.length) return { kind: "unless", check: { kind: "landTypes", types } };
  }
  const inverted = text.match(/If you control two or more other lands, this land enters tapped/i);
  if (inverted) return { kind: "ifOtherLands", count: 2 };
  return { kind: "always" };
}

function parseEffects(text: string): SpellEffect[] {
  const effects: SpellEffect[] = [];
  const drawYou = text.match(/\b(?:You )?draw (a|one|two|three|four|five|\d+) cards?\b/i);
  if (drawYou && !/target player draws/i.test(text) && !/target opponent draws/i.test(text)) {
    const count = parseCount(drawYou[1]);
    if (count) effects.push({ kind: "draw", count, who: "you" });
  }
  const drawTarget = text.match(/Target player draws (a|one|two|three|\d+) cards?/i);
  if (drawTarget) {
    const count = parseCount(drawTarget[1]);
    if (count) effects.push({ kind: "draw", count, who: "targetPlayer" });
  }
  const gain = text.match(/You gain (\d+) life/i);
  if (gain) effects.push({ kind: "gainLife", count: Number(gain[1]) });
  if (/you lose (\d+) life/i.test(text) && !/target player/i.test(text)) {
    const lose = text.match(/you lose (\d+) life/i);
    if (lose) effects.push({ kind: "loseLife", count: Number(lose[1]), who: "you" });
  }
  const loseTarget = text.match(/Target player draws .+ and loses (\d+) life/i);
  if (loseTarget) effects.push({ kind: "loseLife", count: Number(loseTarget[1]), who: "targetPlayer" });
  const any = text.match(/deals (\d+) damage to any target/i);
  if (any) effects.push({ kind: "damageAny", amount: Number(any[1]) });
  const creatureDmg = text.match(/deals (\d+) damage to target creature/i);
  if (creatureDmg && !any) effects.push({ kind: "damageCreature", amount: Number(creatureDmg[1]) });
  if (/Destroy target creature/i.test(text) && !/Destroy target creature or/i.test(text)) effects.push({ kind: "destroyCreature" });
  if (/Exile target creature/i.test(text) && !/Exile target creature card/i.test(text)) effects.push({ kind: "exileCreature" });
  if (/Counter target spell\./i.test(text)) effects.push({ kind: "counterSpell" });
  if (/Counter target noncreature spell/i.test(text)) effects.push({ kind: "counterSpell", noncreatureOnly: true });
  const scry = text.match(/\bScry (\d+)/i);
  if (scry) effects.push({ kind: "scry", count: Number(scry[1]) });
  const search = parseSearch(text);
  if (search) effects.push({ kind: "search", search });
  return effects;
}

function parseMax(text: string): number {
  const upTo = text.match(/up to (a|one|two|three|four|\d+)/i);
  if (upTo) return parseCount(upTo[1]) ?? 1;
  if (/\ba card\b/i.test(text) || /\ba basic land card\b/i.test(text) || /\ba land card\b/i.test(text)) return 1;
  const n = text.match(/for (a|one|two|three|\d+)/i);
  return n ? parseCount(n[1]) ?? 1 : 1;
}

export function parseSearch(text: string): SearchSpec | null {
  if (!/search your library/i.test(text)) return null;
  const clause = text.slice(text.toLowerCase().indexOf("search your library"));
  const optional = /you may search your library/i.test(text);
  const max = parseMax(clause);
  const filter: SearchFilter = {};
  if (/search your library for (?:up to \w+ )?basic land cards?/i.test(clause) || /basic land card/i.test(clause)) {
    filter.basicLand = true;
  }
  if (/\bbasic\b/i.test(clause)) {
    const basicTypes = landTypesIn(clause);
    filter.basicLand = true;
    if (basicTypes.length) filter.basicTypes = basicTypes;
  }
  const typed = landTypesIn(clause);
  if (!filter.basicLand && typed.length && /card/i.test(clause)) filter.landTypes = typed;
  if (/Gate cards?/i.test(clause)) filter.gate = true;
  if (/land cards?/i.test(clause) && !filter.basicLand && !filter.landTypes) filter.land = true;
  if (/search your library for a card\b/i.test(clause)) filter.anyCard = true;
  if (!filter.basicLand && !filter.land && !filter.landTypes && !filter.gate && !filter.anyCard) filter.land = true;

  let toBattlefield = 0;
  let toHand = 0;
  const tapped = /battlefield tapped/i.test(clause);
  if (/put one onto the battlefield(?: tapped)? and the other into your hand/i.test(clause)) {
    toBattlefield = 1;
    toHand = 1;
  } else if (/onto the battlefield/i.test(clause)) {
    toBattlefield = max;
  } else if (/into your hand/i.test(clause)) {
    toHand = max;
  } else {
    toHand = max;
  }
  const shareType = /share a land type/i.test(clause);
  const fabled = clause.match(/if you control (\w+|\d+) or more lands, untap that land/i);
  const promptBits = [
    `Search for up to ${max}`,
    filter.basicLand ? "basic land" : filter.landTypes?.length ? filter.landTypes.join(" or ") : filter.land ? "land" : filter.gate ? "Gate" : "card",
    toBattlefield && toHand ? "and put one onto the battlefield and the rest into your hand" : toBattlefield ? `and put ${toBattlefield === 1 ? "it" : "them"} onto the battlefield${tapped ? " tapped" : ""}` : "and put into your hand",
  ];
  return {
    max,
    filter,
    toBattlefield,
    toHand,
    tapped,
    optional,
    shareType,
    untapIfLandsAtLeast: fabled ? parseCount(fabled[1]) ?? 4 : undefined,
    prompt: promptBits.join(" "),
  };
}

export function parseActivated(def: CardDef | null): ActivatedAbility[] {
  const text = oracleText(def);
  const abilities: ActivatedAbility[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const cycling = line.match(/^(?:Basic landcycling|Plainscycling|Islandcycling|Swampcycling|Mountaincycling|Forestcycling|Landcycling) ([^ ]+)/i);
    if (cycling || /Discard this card: Search your library/i.test(line)) {
      const search = parseSearch(line);
      if (search) {
        abilities.push({
          id: `cycle-${abilities.length}`,
          label: line,
          manaCost: cycling?.[1] ?? (line.match(/\{[^}]+\}/g) ?? []).join(""),
          tap: false,
          sacrificeSelf: false,
          fromHand: true,
          search,
        });
      }
      continue;
    }
    if (!/Search your library/i.test(line) || !/:/.test(line)) continue;
    if (/^(When|Whenever|At )/i.test(line)) continue;
    const search = parseSearch(line);
    if (!search) continue;
    const cost = line.split(":")[0] ?? "";
    abilities.push({
      id: `act-${abilities.length}`,
      label: line,
      manaCost: (cost.match(/\{[^}]+\}/g) ?? []).filter((sym) => sym.toUpperCase() !== "{T}").join(""),
      tap: /\{T\}/.test(cost),
      sacrificeSelf: /Sacrifice this/i.test(cost),
      search,
    });
  }
  return abilities;
}

export function cardMatchesSearch(def: CardDef | null, filter: SearchFilter): boolean {
  if (!def) return false;
  const type = `${def.type_line} ${(def.card_faces ?? []).map((face) => face.type_line).join(" ")}`;
  if (filter.anyCard) return true;
  if (filter.basicLand) {
    if (!(/\bBasic\b/.test(type) && /\bLand\b/.test(type))) return false;
    if (filter.basicTypes?.length) return filter.basicTypes.some((basic) => new RegExp(`\\b${basic}\\b`).test(type));
    return true;
  }
  if (filter.landTypes?.length) return filter.landTypes.some((landType) => new RegExp(`\\b${landType}\\b`).test(type));
  if (filter.gate && /\bGate\b/.test(type)) return true;
  if (filter.land) return /\bLand\b/.test(type);
  if (filter.gate) return false;
  return false;
}

export function parseOracle(def: CardDef | null): ParsedOracle {
  const text = oracleText(def);
  const enterTapped = parseEnterTapped(text);
  const enterCounters: Array<{ counter: string; count: number }> = [];
  const charge = text.match(/enters tapped with ([a-z]+|\d+) charge counters?/i);
  if (charge) {
    const count = parseCount(charge[1]);
    if (count) enterCounters.push({ counter: "charge", count });
  }
  const etbLines = text
    .split("\n")
    .filter((line) => /^(When|Whenever) (this|~).+enters/i.test(line) || /^When this land enters/i.test(line));
  const etb = parseEffects(etbLines.join("\n"));
  const isSpell = !!def && /\b(Instant|Sorcery)\b/.test(def.type_line);
  const spell = isSpell ? parseEffects(text) : [];
  const activated = parseActivated(def);
  let needsTarget: ParsedOracle["needsTarget"] = null;
  if (spell.some((effect) => effect.kind === "damageAny")) needsTarget = "any";
  else if (spell.some((effect) => effect.kind === "damageCreature" || effect.kind === "destroyCreature" || effect.kind === "exileCreature")) needsTarget = "creature";
  else if (spell.some((effect) => effect.kind === "counterSpell")) needsTarget = "spell";
  else if (spell.some((effect) => (effect.kind === "draw" || effect.kind === "loseLife") && effect.who === "targetPlayer")) needsTarget = "player";
  return { text, enterTapped, enterCounters, etb, spell, activated, needsTarget };
}

function isLandCard(state: GameState, name: string): boolean {
  const def = state.defs[name] ?? state.defs[name.split(" // ")[0]];
  return !!def && /\bLand\b/.test(def.type_line);
}

function landHasType(state: GameState, name: string, type: string): boolean {
  const def = state.defs[name] ?? state.defs[name.split(" // ")[0]];
  return !!def && new RegExp(`\\b${type}\\b`).test(def.type_line);
}

function unlessHolds(state: GameState, seat: Seat, cardId: string, check: UnlessCheck): boolean {
  const me = state.players[seat];
  const lands = me.battlefield.filter((card) => isLandCard(state, card.name) && card.id !== cardId);
  if (check.kind === "basicLands") {
    return me.battlefield.filter((card) => /\bBasic\b/.test((state.defs[card.name] ?? state.defs[card.name.split(" // ")[0]])?.type_line ?? "")).length >= check.count;
  }
  if (check.kind === "otherLandsAtLeast") return lands.length >= check.count;
  if (check.kind === "otherLandsAtMost") return lands.length <= check.count;
  if (check.kind === "opponents") return state.players.filter((p) => p.seat !== seat && !p.lost).length >= check.count;
  if (check.kind === "opponentLands") {
    return state.players.filter((p) => p.seat !== seat && !p.lost).reduce((sum, p) => sum + p.battlefield.filter((card) => isLandCard(state, card.name)).length, 0) >= check.count;
  }
  const pool = check.otherOnly ? lands : me.battlefield.filter((card) => isLandCard(state, card.name) && card.id !== cardId);
  const matches = pool.filter((card) => check.types.some((type) => landHasType(state, card.name, type)));
  return matches.length >= (check.count ?? 1);
}

export function shouldEnterTapped(
  state: GameState,
  seat: Seat,
  cardId: string,
  replacement: EnterReplacement | null,
): boolean | "choice" {
  if (!replacement) return false;
  if (replacement.kind === "always") return true;
  if (replacement.kind === "unless") return !unlessHolds(state, seat, cardId, replacement.check);
  if (replacement.kind === "ifOtherLands") {
    const others = state.players[seat].battlefield.filter((card) => isLandCard(state, card.name) && card.id !== cardId);
    return others.length >= replacement.count;
  }
  return "choice";
}

export function handMatchesReveal(player: PlayerState, types: string[], defs: GameState["defs"]): boolean {
  return player.hand.some((card) => {
    const def = defs[card.name] ?? defs[card.name.split(" // ")[0]];
    const text = `${card.name} ${def?.type_line ?? ""}`;
    return types.some((type) => new RegExp(`\\b${type}\\b`, "i").test(text));
  });
}

export function isBasicLand(def: CardDef | null): boolean {
  return !!def && /\bBasic\b/.test(def.type_line) && /\bLand\b/.test(def.type_line);
}

export const BASIC_LAND_TYPES = BASIC_TYPES;
export type { Color };
