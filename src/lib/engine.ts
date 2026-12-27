import {
  canBlockAttacker,
  canPay,
  emptyMana,
  hasKeyword,
  isCreature,
  isInstant,
  isLand,
  isPermanent,
  manaAbilities,
  payMana,
  printedPower,
  printedToughness,
} from "./mana";
import {
  cardMatchesSearch,
  handMatchesReveal,
  parseOracle,
  shouldEnterTapped,
} from "./oracle";
import type { SearchSpec } from "./oracle";
import type {
  Action,
  ActionResult,
  CardDef,
  CardInst,
  Color,
  GameState,
  Phase,
  PlayerState,
  Seat,
  SpellTarget,
  StackItem,
  ZoneName,
} from "./types";
import { PHASES } from "./types";

let seq = 1;
function uid(prefix: string): string {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq}-${Math.random().toString(36).slice(2, 7)}`;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function log(state: GameState, text: string): void {
  state.log.push({ t: Date.now(), text });
  if (state.log.length > 200) state.log.splice(0, state.log.length - 200);
}

function living(state: GameState): PlayerState[] {
  return state.players.filter((p) => !p.lost);
}

function nextLiving(state: GameState, from: Seat): Seat {
  const n = state.players.length;
  for (let i = 1; i <= n; i++) {
    const seat = (from + i) % n;
    if (!state.players[seat]?.lost) return seat;
  }
  return from;
}

function defOf(state: GameState, name: string): CardDef | null {
  return state.defs[name] ?? state.defs[name.split(" // ")[0]] ?? null;
}

function player(state: GameState, seat: Seat): PlayerState {
  const p = state.players[seat];
  if (!p) throw new Error("Unknown seat");
  return p;
}

function zones(p: PlayerState): Array<[ZoneName, CardInst[]]> {
  return [
    ["library", p.library],
    ["hand", p.hand],
    ["battlefield", p.battlefield],
    ["graveyard", p.graveyard],
    ["exile", p.exile],
    ["command", p.command],
  ];
}

function findCard(state: GameState, cardId: string): { card: CardInst; owner: PlayerState; zone: ZoneName; index: number } | null {
  for (const p of state.players) {
    for (const [zone, list] of zones(p)) {
      const index = list.findIndex((c) => c.id === cardId);
      if (index >= 0) return { card: list[index], owner: p, zone, index };
    }
  }
  for (const item of state.stack) {
    if (item.card.id === cardId) return { card: item.card, owner: player(state, item.card.owner), zone: "exile", index: -1 };
  }
  return null;
}

function removeFromZone(p: PlayerState, zone: ZoneName, index: number): CardInst {
  const list = p[zone];
  const [card] = list.splice(index, 1);
  return card;
}

function commanderIdentity(state: GameState, seat: Seat): string[] {
  const ids = new Set<string>();
  for (const key of player(state, seat).commanderKeys) {
    const name = key.split(":")[1] ?? key;
    for (const c of defOf(state, name)?.color_identity ?? []) ids.add(c);
  }
  return [...ids];
}

const HOST_ACTIONS = new Set<Action["type"]>([]);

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

function ensureCard(card: CardInst): CardInst {
  if (!card.counters) card.counters = {};
  return card;
}

function ensurePlayer(p: PlayerState): PlayerState {
  if (!p.counters) p.counters = {};
  for (const zone of [p.library, p.hand, p.battlefield, p.graveyard, p.exile, p.command]) {
    for (const card of zone) ensureCard(card);
  }
  return p;
}

function normalizeState(state: GameState): void {
  for (const p of state.players) ensurePlayer(p);
  for (const item of state.stack) {
    ensureCard(item.card);
    if (!item.targets) item.targets = [];
  }
  if (state.pendingEnter === undefined) state.pendingEnter = null;
  if (state.pendingScry === undefined) state.pendingScry = null;
  if (state.pendingSearch === undefined) state.pendingSearch = null;
  if (state.pendingLook === undefined) state.pendingLook = null;
  if (state.pendingSurveil === undefined) state.pendingSurveil = null;
  for (const p of state.players) {
    if (!p.revealed) p.revealed = [];
    for (const zone of [p.library, p.hand, p.battlefield, p.graveyard, p.exile, p.command]) {
      for (const card of zone) if (card.transformed === undefined) card.transformed = false;
    }
  }
}

function counterCount(card: CardInst, kind: string): number {
  return ensureCard(card).counters[kind] ?? 0;
}

function playerHasCounters(p: PlayerState): boolean {
  if (p.poison > 0) return true;
  return Object.values(p.counters ?? {}).some((n) => n > 0);
}

function cardHasCounters(card: CardInst): boolean {
  return Object.values(ensureCard(card).counters).some((n) => n > 0);
}

function cancelPlusMinus(card: CardInst): void {
  ensureCard(card);
  const plus = card.counters["+1/+1"] ?? 0;
  const minus = card.counters["-1/-1"] ?? 0;
  const cancel = Math.min(plus, minus);
  if (!cancel) return;
  card.counters["+1/+1"] = plus - cancel;
  card.counters["-1/-1"] = minus - cancel;
  if (!card.counters["+1/+1"]) delete card.counters["+1/+1"];
  if (!card.counters["-1/-1"]) delete card.counters["-1/-1"];
}

function addCardCounters(card: CardInst, kind: string, amount: number): void {
  ensureCard(card);
  const next = Math.max(0, (card.counters[kind] ?? 0) + amount);
  if (next) card.counters[kind] = next;
  else delete card.counters[kind];
  if (kind === "+1/+1" || kind === "-1/-1") cancelPlusMinus(card);
}

function currentPower(state: GameState, card: CardInst): number {
  return printedPower(defOf(state, card.name)) + card.powerMod + counterCount(card, "+1/+1") - counterCount(card, "-1/-1");
}

function currentToughness(state: GameState, card: CardInst): number {
  return printedToughness(defOf(state, card.name)) + card.toughnessMod + counterCount(card, "+1/+1") - counterCount(card, "-1/-1");
}

function parseCount(raw: string): number | null {
  if (/^\d+$/.test(raw)) return Number(raw);
  return NUMBER_WORDS[raw.toLowerCase()] ?? null;
}

function applyEntersWithCounters(state: GameState, card: CardInst): void {
  const def = defOf(state, card.name);
  if (!def) return;
  ensureCard(card);
  const text = `${def.oracle_text}\n${(def.card_faces ?? []).map((face) => face.oracle_text).join("\n")}`;
  const plus = text.match(/enters(?: the battlefield)?(?: tapped)? with ([a-z]+|\d+) \+1\/\+1 counters?/i);
  if (plus) {
    const n = parseCount(plus[1]);
    if (n) addCardCounters(card, "+1/+1", n);
  }
  const minus = text.match(/enters(?: the battlefield)?(?: tapped)? with ([a-z]+|\d+) -1\/-1 counters?/i);
  if (minus) {
    const n = parseCount(minus[1]);
    if (n) addCardCounters(card, "-1/-1", n);
  }
  if (/\bPlaneswalker\b/.test(def.type_line) && def.loyalty && /^\d+$/.test(def.loyalty)) {
    addCardCounters(card, "loyalty", Number(def.loyalty));
  }
  for (const extra of parseOracle(def).enterCounters) addCardCounters(card, extra.counter, extra.count);
}

function applyEnterReplacement(state: GameState, card: CardInst, seat: Seat): void {
  const parsed = parseOracle(defOf(state, card.name));
  const tapped = shouldEnterTapped(state, seat, card.id, parsed.enterTapped);
  if (tapped === "choice" && parsed.enterTapped && (parsed.enterTapped.kind === "payLife" || parsed.enterTapped.kind === "reveal")) {
    card.tapped = true;
    if (parsed.enterTapped.kind === "reveal" && !handMatchesReveal(player(state, seat), parsed.enterTapped.types, state.defs)) {
      log(state, `${card.name} enters tapped.`);
      return;
    }
    state.pendingEnter = {
      seat,
      cardId: card.id,
      kind: parsed.enterTapped.kind,
      life: parsed.enterTapped.kind === "payLife" ? parsed.enterTapped.life : undefined,
      types: parsed.enterTapped.kind === "reveal" ? parsed.enterTapped.types : undefined,
    };
    log(state, `${card.name} needs an as-enters choice.`);
    return;
  }
  card.tapped = tapped === true;
  if (card.tapped) log(state, `${card.name} enters tapped.`);
}

function beginScry(state: GameState, seat: Seat, count: number): void {
  const top = player(state, seat).library.slice(0, count);
  if (!top.length) return;
  state.pendingScry = { seat, cardIds: top.map((card) => card.id) };
  log(state, `${player(state, seat).name} scries ${top.length}.`);
}

function applyEffects(
  state: GameState,
  seat: Seat,
  effects: ReturnType<typeof parseOracle>["spell"],
  targets: SpellTarget[],
): void {
  const me = player(state, seat);
  for (const effect of effects) {
    if (effect.kind === "draw") {
      const who = effect.who === "targetPlayer" ? targets.find((t) => t.kind === "player") : { kind: "player" as const, seat };
      if (who?.kind === "player") drawCards(state, who.seat, effect.count);
    }
    if (effect.kind === "gainLife") {
      me.life += effect.count;
      log(state, `${me.name} gains ${effect.count} life.`);
    }
    if (effect.kind === "loseLife") {
      const who = effect.who === "targetPlayer" ? targets.find((t) => t.kind === "player") : { kind: "player" as const, seat };
      if (who?.kind === "player") {
        player(state, who.seat).life -= effect.count;
        log(state, `${player(state, who.seat).name} loses ${effect.count} life.`);
      }
    }
    if (effect.kind === "damageAny" || effect.kind === "damageCreature") {
      const target = targets[0];
      if (target?.kind === "player") {
        player(state, target.seat).life -= effect.amount;
        log(state, `${player(state, target.seat).name} is dealt ${effect.amount} damage.`);
      } else if (target?.kind === "card") {
        const found = findCard(state, target.cardId);
        if (found && found.zone === "battlefield") {
          found.card.damage += effect.amount;
          log(state, `${found.card.name} is dealt ${effect.amount} damage.`);
        }
      }
    }
    if (effect.kind === "destroyCreature" || effect.kind === "exileCreature") {
      const target = targets.find((t) => t.kind === "card");
      if (target?.kind === "card") {
        const found = findCard(state, target.cardId);
        moveCardInternal(state, target.cardId, effect.kind === "exileCreature" ? "exile" : "graveyard");
        if (found) log(state, `${found.card.name} is ${effect.kind === "exileCreature" ? "exiled" : "destroyed"}.`);
      }
    }
    if (effect.kind === "counterSpell") {
      const target = targets.find((t) => t.kind === "spell");
      if (target?.kind === "spell") {
        const idx = state.stack.findIndex((item) => item.id === target.stackId);
        if (idx >= 0) {
          const [item] = state.stack.splice(idx, 1);
          player(state, item.controller).graveyard.push(item.card);
          log(state, `${item.card.name} is countered.`);
        }
      }
    }
    if (effect.kind === "scry") beginScry(state, seat, effect.count);
    if (effect.kind === "search") beginSearch(state, seat, effect.search);
  }
}

function beginSearch(state: GameState, seat: Seat, search: SearchSpec): void {
  state.pendingSearch = { seat, ...search };
  log(state, `${player(state, seat).name} searches their library. ${search.prompt}.`);
}

function applyEtb(state: GameState, card: CardInst, seat: Seat): void {
  const parsed = parseOracle(defOf(state, card.name));
  if (/When this land enters, sacrifice it/i.test(parsed.text)) {
    moveCardInternal(state, card.id, "graveyard");
    log(state, `${card.name} enters and is sacrificed.`);
  }
  applyEffects(state, seat, parsed.etb, []);
}

function landTypesOf(state: GameState, name: string): string[] {
  const type = defOf(state, name)?.type_line ?? "";
  return ["Plains", "Island", "Swamp", "Mountain", "Forest"].filter((landType) => new RegExp(`\\b${landType}\\b`).test(type));
}

function legalTargets(state: GameState, seat: Seat, need: ReturnType<typeof parseOracle>["needsTarget"], targets: SpellTarget[]): string | null {
  if (!need) return targets.length ? "This spell does not use targets." : null;
  if (targets.length !== 1) return "Choose one target.";
  const target = targets[0];
  if (need === "player") return target.kind === "player" && state.players[target.seat] && !state.players[target.seat].lost ? null : "Choose a living player.";
  if (need === "spell") {
    if (target.kind !== "spell") return "Choose a spell on the stack.";
    return state.stack.some((item) => item.id === target.stackId) ? null : "That spell is not on the stack.";
  }
  if (need === "creature") {
    if (target.kind !== "card") return "Choose a creature.";
    const found = findCard(state, target.cardId);
    if (!found || found.zone !== "battlefield" || !isCreature(defOf(state, found.card.name))) return "Choose a creature on the battlefield.";
    return null;
  }
  if (target.kind === "player") return state.players[target.seat] && !state.players[target.seat].lost ? null : "Choose a living player.";
  if (target.kind === "card") {
    const found = findCard(state, target.cardId);
    if (!found || found.zone !== "battlefield") return "Choose a permanent or player.";
    return null;
  }
  return "Choose a target.";
}

function shuffle<T>(list: T[]): T[] {
  const next = [...list];
  for (let i = next.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [next[i], next[j]] = [next[j], next[i]];
  }
  return next;
}

function emptyPools(state: GameState): void {
  for (const p of state.players) p.mana = emptyMana();
}

function leaveGame(state: GameState, seat: Seat): void {
  const leaver = player(state, seat);
  const owned = new Set<string>();
  for (const [, list] of zones(leaver)) {
    for (const card of list) owned.add(card.id);
  }
  leaver.library = [];
  leaver.hand = [];
  leaver.battlefield = [];
  leaver.graveyard = [];
  leaver.exile = [];
  leaver.command = [];
  for (const p of state.players) {
    if (p.seat === seat) continue;
    p.battlefield = p.battlefield.filter((c) => c.owner !== seat);
    p.graveyard = p.graveyard.filter((c) => c.owner !== seat);
    p.exile = p.exile.filter((c) => c.owner !== seat);
    p.hand = p.hand.filter((c) => c.owner !== seat);
    p.library = p.library.filter((c) => c.owner !== seat);
    p.command = p.command.filter((c) => c.owner !== seat);
  }
  state.stack = state.stack.filter((item) => item.controller !== seat && item.card.owner !== seat);
  void owned;
}

function lose(state: GameState, seat: Seat, reason: string): void {
  const p = player(state, seat);
  if (p.lost) return;
  p.lost = true;
  p.lossReason = reason;
  log(state, `${p.name} loses: ${reason}`);
  if (state.startingPlayerCount > 2) leaveGame(state, seat);
  const alive = living(state);
  if (alive.length === 0) {
    state.status = "finished";
    state.drawn = true;
    state.winner = null;
    log(state, "The game is a draw.");
  } else if (alive.length === 1) {
    state.status = "finished";
    state.winner = alive[0].seat;
    log(state, `${alive[0].name} wins the game.`);
  } else if (state.priority === seat || state.active === seat) {
    state.priority = nextLiving(state, seat);
  }
}

function checkStateBased(state: GameState): void {
  for (const p of state.players) {
    if (p.lost) continue;
    if (p.life <= 0) lose(state, p.seat, "life total is 0 or less");
    if (p.poison >= 10) lose(state, p.seat, "10 or more poison counters");
    for (const [key, dmg] of Object.entries(p.commanderDamage)) {
      if (dmg >= 21) lose(state, p.seat, `21 commander damage from ${key.split(":")[1] ?? key}`);
    }
    for (const card of [...p.battlefield]) {
      const def = defOf(state, card.name);
      if (!isCreature(def)) continue;
      const tough = currentToughness(state, card);
      if (tough <= 0 || card.damage >= tough || (card.damage > 0 && hasKeyword(def, "Deathtouch"))) {
        moveCardInternal(state, card.id, "graveyard");
        log(state, `${card.name} dies.`);
      }
    }
    const legends = new Map<string, CardInst[]>();
    for (const card of p.battlefield) {
      const def = defOf(state, card.name);
      if (def && /\bLegendary\b/.test(def.type_line)) {
        const list = legends.get(card.name) ?? [];
        list.push(card);
        legends.set(card.name, list);
      }
    }
    for (const group of legends.values()) {
      if (group.length > 1 && !state.pendingLegend) {
        state.pendingLegend = { seat: p.seat, cardIds: group.map((c) => c.id) };
      }
    }
  }
  offerCommanderReturn(state);
}

function offerCommanderReturn(state: GameState): void {
  if (state.pendingCommander) return;
  for (const p of state.players) {
    if (p.lost) continue;
    for (const zone of [p.graveyard, p.exile, p.hand, p.library]) {
      const card = zone.find((c) => c.isCommander && c.owner === p.seat);
      if (card) {
        state.pendingCommander = { seat: p.seat, cardId: card.id };
        return;
      }
    }
  }
}

function moveCardInternal(state: GameState, cardId: string, to: ZoneName, toSeat?: Seat): CardInst | null {
  const found = findCard(state, cardId);
  if (!found || found.index < 0) return null;
  const card = removeFromZone(found.owner, found.zone, found.index);
  const destSeat = toSeat ?? card.owner;
  const dest = player(state, destSeat);
  card.controller = destSeat;
  card.tapped = false;
  card.damage = 0;
  card.attacking = null;
  card.blocking = null;
  card.powerMod = 0;
  card.toughnessMod = 0;
  card.counters = {};
  if (to === "battlefield") {
    card.summoningSick = isCreature(defOf(state, card.name));
    dest.battlefield.push(card);
    applyEntersWithCounters(state, card);
    applyEnterReplacement(state, card, destSeat);
    applyEtb(state, card, destSeat);
  } else {
    card.summoningSick = false;
    dest[to].push(card);
  }
  if (card.isCommander && (to === "graveyard" || to === "exile" || to === "hand" || to === "library")) {
    // Leave it there until the owner chooses the command-zone replacement.
  }
  return card;
}

function givePriority(state: GameState, seat: Seat): void {
  state.priority = seat;
  state.consecutivePasses = 0;
}

function drawCards(state: GameState, seat: Seat, count: number): string | null {
  const p = player(state, seat);
  for (let i = 0; i < count; i++) {
    if (p.library.length === 0) {
      lose(state, seat, "drew from an empty library");
      return `${p.name} tried to draw from an empty library.`;
    }
    const card = p.library.shift()!;
    p.hand.push(card);
  }
  return null;
}

function enterPhase(state: GameState, phase: Phase): void {
  emptyPools(state);
  state.phase = phase;
  state.attackersDeclared = phase === "attackers" ? false : state.attackersDeclared;
  if (phase === "untap") {
    const active = player(state, state.active);
    for (const card of active.battlefield) {
      card.tapped = false;
      card.summoningSick = false;
      card.damage = 0;
    }
    active.landsPlayed = 0;
    log(state, `${active.name}'s untap step.`);
    enterPhase(state, "upkeep");
    return;
  }
  if (phase === "draw") {
    const skip = state.startingPlayerCount === 2 && state.turn === 1 && state.active === state.firstPlayer;
    if (skip) log(state, `${player(state, state.active).name} skips the first draw.`);
    else {
      drawCards(state, state.active, 1);
      log(state, `${player(state, state.active).name} draws for turn.`);
    }
  }
  if (phase === "attackers") {
    state.attackersDeclared = false;
    for (const p of state.players) {
      for (const c of p.battlefield) {
        c.attacking = null;
        c.blocking = null;
      }
    }
  }
  if (phase === "blockers") {
    const defenders = new Set<Seat>();
    for (const c of player(state, state.active).battlefield) {
      if (c.attacking !== null) defenders.add(c.attacking);
    }
    const ordered: Seat[] = [];
    let cursor = state.active;
    for (let i = 0; i < state.players.length; i++) {
      cursor = nextLiving(state, cursor);
      if (defenders.has(cursor) && !ordered.includes(cursor)) ordered.push(cursor);
    }
    state.blockersNeeded = ordered;
    state.blockersDone = [];
    if (!defenders.size) {
      enterPhase(state, "endCombat");
      return;
    }
  }
  if (phase === "firstStrike") {
    const combatants = combatCreatures(state);
    const any = combatants.some((c) => {
      const d = defOf(state, c.name);
      return hasKeyword(d, "First strike") || hasKeyword(d, "Double strike");
    });
    if (!any) {
      enterPhase(state, "damage");
      return;
    }
    dealCombatDamage(state, true);
  }
  if (phase === "damage") {
    dealCombatDamage(state, false);
  }
  if (phase === "cleanup") {
    for (const p of state.players) {
      for (const c of p.battlefield) {
        c.damage = 0;
        c.powerMod = 0;
        c.toughnessMod = 0;
        c.attacking = null;
        c.blocking = null;
      }
    }
    const active = player(state, state.active);
    while (active.hand.length > 7) {
      const extra = active.hand.pop();
      if (extra) active.graveyard.push(extra);
    }
    beginNextTurn(state);
    return;
  }
  givePriority(state, state.active);
  log(state, `${player(state, state.active).name}: ${phase}.`);
}

function beginNextTurn(state: GameState): void {
  if (state.status !== "playing") return;
  state.active = nextLiving(state, state.active);
  state.turn += 1;
  state.firstStrikeDone = false;
  enterPhase(state, "untap");
}

function combatCreatures(state: GameState): CardInst[] {
  const out: CardInst[] = [];
  for (const p of state.players) {
    for (const c of p.battlefield) {
      if (c.attacking !== null || c.blocking) out.push(c);
    }
  }
  return out;
}

function dealCombatDamage(state: GameState, firstStrike: boolean): void {
  const attackers = player(state, state.active).battlefield.filter((c) => c.attacking !== null);
  for (const attacker of attackers) {
    const aDef = defOf(state, attacker.name);
    const aFirst = hasKeyword(aDef, "First strike") || hasKeyword(aDef, "Double strike");
    const aDeals = firstStrike ? aFirst : !hasKeyword(aDef, "First strike") || hasKeyword(aDef, "Double strike");
    const blockers = state.players.flatMap((p) => p.battlefield.filter((b) => b.blocking === attacker.id));
    const power = Math.max(0, currentPower(state, attacker));
    if (aDeals) {
      if (!blockers.length) {
        const defender = player(state, attacker.attacking!);
        defender.life -= power;
        if (attacker.isCommander && attacker.commanderKey) {
          defender.commanderDamage[attacker.commanderKey] = (defender.commanderDamage[attacker.commanderKey] ?? 0) + power;
        }
        if (hasKeyword(aDef, "Lifelink")) player(state, attacker.owner).life += power;
        log(state, `${attacker.name} deals ${power} combat damage to ${defender.name}.`);
      } else {
        let remaining = power;
        const ordered = [...blockers];
        for (const blocker of ordered) {
          if (remaining <= 0) break;
          const lethal = hasKeyword(aDef, "Deathtouch") ? 1 : Math.max(1, currentToughness(state, blocker) - blocker.damage);
          const assigned = Math.min(remaining, hasKeyword(aDef, "Trample") ? lethal : remaining);
          blocker.damage += assigned;
          remaining -= assigned;
          if (hasKeyword(aDef, "Lifelink")) player(state, attacker.owner).life += assigned;
        }
        if (remaining > 0 && hasKeyword(aDef, "Trample") && attacker.attacking !== null) {
          const defender = player(state, attacker.attacking);
          defender.life -= remaining;
          if (attacker.isCommander && attacker.commanderKey) {
            defender.commanderDamage[attacker.commanderKey] = (defender.commanderDamage[attacker.commanderKey] ?? 0) + remaining;
          }
          log(state, `${attacker.name} tramples for ${remaining} to ${defender.name}.`);
        }
      }
    }
    for (const blocker of blockers) {
      const bDef = defOf(state, blocker.name);
      const bFirst = hasKeyword(bDef, "First strike") || hasKeyword(bDef, "Double strike");
      const bDeals = firstStrike ? bFirst : !hasKeyword(bDef, "First strike") || hasKeyword(bDef, "Double strike");
      if (!bDeals) continue;
      const bp = Math.max(0, currentPower(state, blocker));
      attacker.damage += bp;
      if (hasKeyword(bDef, "Lifelink")) player(state, blocker.owner).life += bp;
    }
  }
  checkStateBased(state);
}

function advanceAfterPasses(state: GameState): void {
  if (state.stack.length) {
    const item = state.stack.pop()!;
    resolveSpell(state, item);
    checkStateBased(state);
    givePriority(state, state.active);
    return;
  }
  if (state.phase === "attackers" && !state.attackersDeclared) {
    state.attackersDeclared = true;
  }
  if (state.phase === "attackers") {
    const anyAttack = player(state, state.active).battlefield.some((c) => c.attacking !== null);
    if (!anyAttack) {
      enterPhase(state, "endCombat");
      return;
    }
  }
  if (state.phase === "blockers") {
    for (const seat of state.blockersNeeded) {
      if (!state.blockersDone.includes(seat)) state.blockersDone.push(seat);
    }
  }
  const idx = PHASES.indexOf(state.phase);
  const next = PHASES[idx + 1];
  if (!next) beginNextTurn(state);
  else enterPhase(state, next);
}

function resolveSpell(state: GameState, item: StackItem): void {
  const def = defOf(state, item.card.name);
  const controller = player(state, item.controller);
  const parsed = parseOracle(def);
  if (isPermanent(def) && !isLand(def)) {
    item.card.summoningSick = isCreature(def);
    item.card.tapped = false;
    item.card.counters = {};
    controller.battlefield.push(item.card);
    applyEntersWithCounters(state, item.card);
    applyEnterReplacement(state, item.card, item.controller);
    applyEtb(state, item.card, item.controller);
    const leftover = parsed.etb.length || parsed.enterTapped ? "" : " Apply any unique rules text by hand.";
    log(state, `${item.card.name} resolves and enters the battlefield.${leftover}`);
  } else {
    controller.graveyard.push(item.card);
    if (parsed.spell.length) {
      applyEffects(state, item.controller, parsed.spell, item.targets ?? []);
      log(state, `${item.card.name} resolves.`);
    } else {
      log(state, `${item.card.name} resolves and goes to the graveyard. Apply its oracle text by hand.`);
    }
  }
}

function requirePriority(state: GameState, seat: Seat): string | null {
  if (state.status !== "playing") return "The game is not in progress.";
  if (player(state, seat).lost) return "You have already lost this game.";
  if (state.priority !== seat) return `You do not have priority. Waiting on ${player(state, state.priority).name}.`;
  return null;
}

function sorcerySpeed(state: GameState, seat: Seat): string | null {
  if (state.active !== seat) return "You can do that only on your turn.";
  if (state.phase !== "main1" && state.phase !== "main2") return "You can do that only during a main phase.";
  if (state.stack.length) return "You can do that only while the stack is empty.";
  return null;
}

export function createLobby(maxPlayers: 2 | 3 | 4, hostName: string, hostToken: string): GameState {
  return {
    status: "lobby",
    maxPlayers,
    hostSeat: 0,
    players: [blankPlayer(0, hostName, hostToken)],
    active: 0,
    turn: 0,
    phase: "untap",
    stack: [],
    priority: 0,
    consecutivePasses: 0,
    attackersDeclared: false,
    blockersNeeded: [],
    blockersDone: [],
    firstStrikeDone: false,
    log: [{ t: Date.now(), text: `${hostName} created a ${maxPlayers}-player Commander room.` }],
    winner: null,
    firstPlayer: 0,
    started: false,
    startingPlayerCount: maxPlayers,
    mulliganActor: 0,
    mulliganStage: "declare",
    pendingCommander: null,
    pendingLegend: null,
    pendingEnter: null,
    pendingScry: null,
    pendingSearch: null,
    pendingLook: null,
    pendingSurveil: null,
    drawn: false,
    defs: {},
  };
}

export function blankPlayer(seat: Seat, name: string, token: string): PlayerState {
  return {
    seat,
    name,
    token,
    connected: true,
    ai: false,
    life: 40,
    poison: 0,
    counters: {},
    commanderDamage: {},
    mana: emptyMana(),
    landsPlayed: 0,
    extraLandDrops: 0,
    library: [],
    hand: [],
    battlefield: [],
    graveyard: [],
    exile: [],
    command: [],
    commanderCasts: {},
    commanderKeys: [],
    deckName: "",
    deckSubmitted: false,
    keptHand: false,
    mulligans: 0,
    mulliganDeclared: false,
    needsBottom: 0,
    revealed: [],
    lost: false,
    lossReason: null,
  };
}

export function addPlayer(state: GameState, name: string, token: string, ai = false): ActionResult {
  if (state.status !== "lobby") return { ok: false, reason: "This game has already started." };
  if (state.players.length >= state.maxPlayers) return { ok: false, reason: "This room is full." };
  const next = clone(state);
  const seat = next.players.length;
  const joined = blankPlayer(seat, name, token);
  joined.ai = ai;
  next.players.push(joined);
  log(next, `${name} joined as player ${seat + 1}${ai ? " (AI)" : ""}.`);
  return { ok: true, state: next };
}

function makeCard(name: string, owner: Seat, commanderKey: string | null): CardInst {
  return {
    id: uid("c"),
    name,
    owner,
    controller: owner,
    tapped: false,
    summoningSick: false,
    damage: 0,
    powerMod: 0,
    toughnessMod: 0,
    counters: {},
    transformed: false,
    attacking: null,
    blocking: null,
    isCommander: !!commanderKey,
    commanderKey,
  };
}

export function loadDeckIntoPlayer(
  state: GameState,
  seat: Seat,
  deckName: string,
  commanders: string[],
  cards: Array<{ name: string; count: number }>,
  defs: Record<string, CardDef>,
): ActionResult {
  if (state.status !== "lobby") return { ok: false, reason: "Decks can be submitted only before the game starts." };
  const next = clone(state);
  Object.assign(next.defs, defs);
  const p = player(next, seat);
  const commanderSet = new Set(commanders);
  const library: CardInst[] = [];
  const command: CardInst[] = [];
  const keys: string[] = [];
  for (const entry of cards) {
    for (let i = 0; i < entry.count; i++) {
      if (commanderSet.has(entry.name) && !keys.some((k) => k.endsWith(`:${entry.name}`))) {
        const key = `${seat}:${entry.name}`;
        keys.push(key);
        command.push(makeCard(entry.name, seat, key));
      } else {
        library.push(makeCard(entry.name, seat, null));
      }
    }
  }
  p.library = library;
  p.command = command;
  p.hand = [];
  p.battlefield = [];
  p.graveyard = [];
  p.exile = [];
  p.commanderKeys = keys;
  p.commanderCasts = Object.fromEntries(keys.map((k) => [k, 0]));
  p.deckName = deckName;
  p.deckSubmitted = true;
  for (const other of next.players) {
    for (const key of keys) other.commanderDamage[key] = other.commanderDamage[key] ?? 0;
  }
  log(next, `${p.name} submitted ${deckName} (${commanders.join(" + ")}).`);
  return { ok: true, state: next };
}

function startGame(state: GameState, seat: Seat): ActionResult {
  if (seat !== state.hostSeat) return { ok: false, reason: "Only the host can start the game." };
  if (state.players.length !== state.maxPlayers) {
    return { ok: false, reason: `Waiting for ${state.maxPlayers} players. ${state.players.length} have joined.` };
  }
  if (state.players.some((p) => !p.deckSubmitted)) return { ok: false, reason: "Every player must submit a legal Commander deck first." };
  const next = clone(state);
  next.status = "mulligan";
  next.started = true;
  next.startingPlayerCount = next.maxPlayers;
  next.firstPlayer = Math.floor(Math.random() * next.players.length);
  next.active = next.firstPlayer;
  next.mulliganActor = next.firstPlayer;
  next.mulliganStage = "declare";
  for (const p of next.players) {
    p.library = shuffle(p.library);
    p.life = 40;
    p.keptHand = false;
    p.mulligans = 0;
    p.mulliganDeclared = false;
    p.needsBottom = 0;
    for (let i = 0; i < 7; i++) {
      const card = p.library.shift();
      if (card) p.hand.push(card);
    }
  }
  log(next, `Game started. ${player(next, next.firstPlayer).name} goes first. Opening hands drawn.`);
  return { ok: true, state: next };
}

function bottomCount(state: GameState, p: PlayerState): number {
  if (state.startingPlayerCount >= 3) return Math.max(0, p.mulligans - 1);
  return p.mulligans;
}

function nextUndeclared(state: GameState): Seat {
  let seat = state.firstPlayer;
  for (let i = 0; i < state.players.length; i++) {
    const p = player(state, seat);
    if (!p.keptHand && !p.mulliganDeclared) return seat;
    seat = (seat + 1) % state.players.length;
  }
  return state.firstPlayer;
}

function beginPlay(state: GameState): void {
  state.status = "playing";
  state.turn = 1;
  state.active = state.firstPlayer;
  state.phase = "main1";
  log(state, "All players kept. The table is manual: draw, move cards, scry, search, and change counters yourself.");
}

export function applyAction(state: GameState, seat: Seat, action: Action): ActionResult {
  try {
    return applyActionInner(clone(state), seat, action);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "Illegal action." };
  }
}

function applyActionInner(state: GameState, seat: Seat, action: Action): ActionResult {
  normalizeState(state);
  const me = player(state, seat);

  if (action.type === "startGame") return startGame(state, seat);

  if (state.pendingLegend && action.type !== "chooseLegend" && action.type !== "concede") {
    return { ok: false, reason: `${player(state, state.pendingLegend.seat).name} must choose which legendary permanent to keep.` };
  }
  if (state.pendingCommander && action.type !== "scoopCommander" && action.type !== "concede") {
    return { ok: false, reason: `${player(state, state.pendingCommander.seat).name} must choose whether the commander goes to the command zone.` };
  }
  if (state.pendingEnter && action.type !== "chooseEnter" && action.type !== "concede") {
    return { ok: false, reason: `${player(state, state.pendingEnter.seat).name} must finish the as-enters choice.` };
  }
  if (state.pendingScry && action.type !== "chooseScry" && action.type !== "concede") {
    return { ok: false, reason: `${player(state, state.pendingScry.seat).name} must finish scrying.` };
  }
  if (state.pendingSearch && action.type !== "chooseSearch" && action.type !== "concede") {
    return { ok: false, reason: `${player(state, state.pendingSearch.seat).name} must finish searching their library.` };
  }
  if (state.pendingLook && action.type !== "takeFromLibrary" && action.type !== "endSearch" && action.type !== "concede") {
    return { ok: false, reason: `${player(state, state.pendingLook.seat).name} must finish looking through their library.` };
  }
  if (state.pendingSurveil && action.type !== "chooseSurveil" && action.type !== "concede") {
    return { ok: false, reason: `${player(state, state.pendingSurveil.seat).name} must finish surveilling.` };
  }

  if (action.type === "chooseEnter") {
    if (!state.pendingEnter || state.pendingEnter.seat !== seat) return { ok: false, reason: "No as-enters choice is waiting on you." };
    const found = findCard(state, state.pendingEnter.cardId);
    if (!found || found.zone !== "battlefield") {
      state.pendingEnter = null;
      return { ok: false, reason: "That permanent is no longer on the battlefield." };
    }
    if (state.pendingEnter.kind === "payLife") {
      if (action.payOrReveal) {
        const cost = state.pendingEnter.life ?? 2;
        if (me.life <= cost) return { ok: false, reason: `You need more than ${cost} life to pay ${cost} life.` };
        me.life -= cost;
        found.card.tapped = false;
        log(state, `${me.name} pays ${cost} life. ${found.card.name} enters untapped.`);
      } else {
        found.card.tapped = true;
        log(state, `${found.card.name} enters tapped.`);
      }
    } else {
      if (action.payOrReveal) {
        const reveal = action.revealId ? me.hand.find((card) => card.id === action.revealId) : me.hand.find((card) => handMatchesReveal({ ...me, hand: [card] }, state.pendingEnter!.types ?? [], state.defs));
        if (!reveal || !handMatchesReveal({ ...me, hand: [reveal] }, state.pendingEnter.types ?? [], state.defs)) {
          return { ok: false, reason: "Reveal a matching card from your hand, or let the land enter tapped." };
        }
        found.card.tapped = false;
        if (!me.revealed.includes(reveal.id)) me.revealed.push(reveal.id);
        log(state, `${me.name} reveals ${reveal.name}. ${found.card.name} enters untapped.`);
      } else {
        found.card.tapped = true;
        log(state, `${found.card.name} enters tapped.`);
      }
    }
    state.pendingEnter = null;
    checkStateBased(state);
    return { ok: true, state };
  }

  if (action.type === "chooseSurveil") {
    if (!state.pendingSurveil || state.pendingSurveil.seat !== seat) return { ok: false, reason: "No surveil is waiting on you." };
    const allowed = new Set(state.pendingSurveil.cardIds);
    if (action.graveyardIds.some((id) => !allowed.has(id))) return { ok: false, reason: "Choose only among the surveilled cards." };
    const grave = new Set(action.graveyardIds);
    const kept = me.library.filter((card) => allowed.has(card.id) && !grave.has(card.id));
    const sent = me.library.filter((card) => grave.has(card.id));
    me.library = [...kept, ...me.library.filter((card) => !allowed.has(card.id))];
    for (const card of sent) me.graveyard.push(card);
    state.pendingSurveil = null;
    log(state, `${me.name} finishes surveilling.`);
    return { ok: true, state };
  }

  if (action.type === "chooseScry") {
    if (!state.pendingScry || state.pendingScry.seat !== seat) return { ok: false, reason: "No scry is waiting on you." };
    const allowed = new Set(state.pendingScry.cardIds);
    if (action.bottomIds.some((id) => !allowed.has(id))) return { ok: false, reason: "Choose only among the scried cards." };
    const bottom = new Set(action.bottomIds);
    const kept = me.library.filter((card) => allowed.has(card.id) && !bottom.has(card.id));
    const sent = me.library.filter((card) => bottom.has(card.id));
    me.library = [...kept, ...me.library.filter((card) => !allowed.has(card.id)), ...sent];
    log(state, `${me.name} finishes scrying.`);
    state.pendingScry = null;
    return { ok: true, state };
  }

  if (action.type === "chooseSearch") {
    if (!state.pendingSearch || state.pendingSearch.seat !== seat) return { ok: false, reason: "No library search is waiting on you." };
    const search = state.pendingSearch;
    if (action.cardIds.length > search.max) return { ok: false, reason: `Choose up to ${search.max} card(s).` };
    const chosen: CardInst[] = [];
    for (const id of action.cardIds) {
      const card = me.library.find((item) => item.id === id);
      if (!card) return { ok: false, reason: "Those cards are not in your library." };
      if (!cardMatchesSearch(defOf(state, card.name), search.filter)) return { ok: false, reason: `${card.name} is not a legal choice for this search.` };
      chosen.push(card);
    }
    if (search.shareType && chosen.length > 1) {
      const shared = landTypesOf(state, chosen[0].name).filter((landType) => chosen.every((card) => landTypesOf(state, card.name).includes(landType)));
      if (!shared.length) return { ok: false, reason: "Those lands do not share a land type." };
    }
    for (const card of chosen) me.library = me.library.filter((item) => item.id !== card.id);
    const destinations = action.destinations ?? chosen.map((_, index) => (index < search.toBattlefield ? "battlefield" : "hand"));
    let battlefieldCount = 0;
    let handCount = 0;
    chosen.forEach((card, index) => {
      const dest = destinations[index] ?? (index < search.toBattlefield ? "battlefield" : "hand");
      if (dest === "battlefield") battlefieldCount += 1;
      else handCount += 1;
    });
    if (battlefieldCount > search.toBattlefield || handCount > search.toHand + Math.max(0, search.toBattlefield - battlefieldCount)) {
      // Destinations are advisory; fall back to the printed split below if the counts do not match.
    }
    chosen.forEach((card, index) => {
      const dest = destinations[index] ?? (battlefieldCount < search.toBattlefield ? "battlefield" : "hand");
      if (dest === "battlefield" && search.toBattlefield > 0) {
        card.tapped = false;
        card.controller = seat;
        me.battlefield.push(card);
        applyEntersWithCounters(state, card);
        applyEnterReplacement(state, card, seat);
        if (search.tapped) card.tapped = true;
        applyEtb(state, card, seat);
        if (search.untapIfLandsAtLeast && me.battlefield.filter((item) => /\bLand\b/.test(defOf(state, item.name)?.type_line ?? "")).length >= search.untapIfLandsAtLeast) {
          card.tapped = false;
        }
        log(state, `${me.name} puts ${card.name} onto the battlefield${card.tapped ? " tapped" : ""}.`);
      } else {
        me.hand.push(card);
        log(state, `${me.name} puts ${card.name} into their hand.`);
      }
    });
    me.library = shuffle(me.library);
    log(state, `${me.name} shuffles.`);
    state.pendingSearch = null;
    return { ok: true, state };
  }

  if (action.type === "activate") {
    if (state.status !== "playing") return { ok: false, reason: "The game is not in progress." };
    if (me.lost) return { ok: false, reason: "You have already lost this game." };
    const found = findCard(state, action.cardId);
    if (!found) return { ok: false, reason: "Card not found." };
    const ability = parseOracle(defOf(state, found.card.name)).activated.find((item) => item.id === action.abilityId);
    if (!ability) return { ok: false, reason: "That ability is not automated." };
    if (ability.fromHand) {
      if (found.zone !== "hand" || found.card.owner !== seat) return { ok: false, reason: "That card is not in your hand." };
    } else if (found.zone !== "battlefield" || !me.battlefield.some((card) => card.id === action.cardId)) {
      return { ok: false, reason: "You can activate only abilities of permanents you control." };
    }
    if (ability.tap) {
      if (found.card.tapped) return { ok: false, reason: `${found.card.name} is already tapped.` };
      const def = defOf(state, found.card.name);
      if (isCreature(def) && found.card.summoningSick && !hasKeyword(def, "Haste")) {
        return { ok: false, reason: `${found.card.name} has summoning sickness.` };
      }
    }
    if (ability.manaCost && !canPay(me.mana, ability.manaCost, 0)) {
      return { ok: false, reason: `Not enough mana to activate ${found.card.name}. Cost ${ability.manaCost}.` };
    }
    if (ability.manaCost) me.mana = payMana(me.mana, ability.manaCost, 0)!;
    if (ability.tap) found.card.tapped = true;
    if (ability.fromHand) {
      me.hand = me.hand.filter((card) => card.id !== found.card.id);
      me.graveyard.push(found.card);
      log(state, `${me.name} discards ${found.card.name} to search.`);
    } else if (ability.sacrificeSelf) {
      moveCardInternal(state, found.card.id, "graveyard");
      log(state, `${me.name} sacrifices ${found.card.name}.`);
    }
    beginSearch(state, seat, ability.search);
    givePriority(state, seat);
    return { ok: true, state };
  }

  if (action.type === "chooseLegend") {
    if (!state.pendingLegend || state.pendingLegend.seat !== seat) return { ok: false, reason: "No legend-rule choice is waiting on you." };
    if (!state.pendingLegend.cardIds.includes(action.keepId)) return { ok: false, reason: "Choose one of the legendary permanents." };
    for (const id of state.pendingLegend.cardIds) {
      if (id !== action.keepId) moveCardInternal(state, id, "graveyard");
    }
    state.pendingLegend = null;
    checkStateBased(state);
    return { ok: true, state };
  }

  if (action.type === "keepHand" || action.type === "mulligan" || action.type === "bottomCards") {
    if (state.status !== "mulligan") return { ok: false, reason: "Mulligans happen only before the first turn." };
    if (action.type === "bottomCards") {
      if (state.mulliganStage !== "bottom" || me.needsBottom <= 0) return { ok: false, reason: "You do not need to put cards on the bottom." };
      if (action.cardIds.length !== me.needsBottom) return { ok: false, reason: `Put exactly ${me.needsBottom} card(s) on the bottom.` };
      for (const id of action.cardIds) {
        const idx = me.hand.findIndex((c) => c.id === id);
        if (idx < 0) return { ok: false, reason: "Those cards are not in your hand." };
        const [card] = me.hand.splice(idx, 1);
        me.library.push(card);
      }
      me.needsBottom = 0;
      me.keptHand = true;
      log(state, `${me.name} puts cards on the bottom and keeps.`);
      if (state.players.every((p) => p.needsBottom === 0 && (p.keptHand || p.mulliganDeclared))) {
        if (state.players.every((p) => p.keptHand)) beginPlay(state);
        else {
          state.mulliganStage = "declare";
          for (const p of state.players) if (!p.keptHand) p.mulliganDeclared = false;
          state.mulliganActor = nextUndeclared(state);
        }
      }
      return { ok: true, state };
    }
    if (state.mulliganStage !== "declare") return { ok: false, reason: "Finish putting mulligan cards on the bottom first." };
    if (state.mulliganActor !== seat) return { ok: false, reason: `Waiting for ${player(state, state.mulliganActor).name} to keep or mulligan.` };
    if (me.keptHand || me.mulliganDeclared) return { ok: false, reason: "You already chose to keep or mulligan." };
    if (action.type === "keepHand") {
      me.keptHand = true;
      me.mulliganDeclared = true;
      log(state, `${me.name} keeps.`);
    } else {
      if (me.hand.length === 0) return { ok: false, reason: "You cannot mulligan to fewer than zero cards." };
      me.mulligans += 1;
      me.mulliganDeclared = true;
      me.keptHand = false;
      log(state, `${me.name} mulligans.`);
    }
    if (state.players.every((p) => p.keptHand || p.mulliganDeclared)) {
      for (const p of state.players) {
        if (p.keptHand) continue;
        p.library = shuffle([...p.library, ...p.hand]);
        p.hand = [];
        for (let i = 0; i < 7; i++) {
          const card = p.library.shift();
          if (card) p.hand.push(card);
        }
        p.needsBottom = bottomCount(state, p);
        p.keptHand = false;
        p.mulliganDeclared = false;
      }
      if (state.players.some((p) => p.needsBottom > 0)) state.mulliganStage = "bottom";
      else if (state.players.every((p) => p.keptHand)) beginPlay(state);
      else {
        for (const p of state.players) if (!p.keptHand) p.mulliganDeclared = false;
        state.mulliganActor = nextUndeclared(state);
      }
    } else {
      state.mulliganActor = nextUndeclared(state);
    }
    return { ok: true, state };
  }

  if (action.type === "concede") {
    if (state.status !== "playing" && state.status !== "mulligan") return { ok: false, reason: "No game to concede." };
    lose(state, seat, "conceded");
    return { ok: true, state };
  }

  // Manual table actions stay available during play so unique card text can be resolved.
  if (state.status === "playing" || state.status === "mulligan") {
    if (HOST_ACTIONS.has(action.type) && seat !== state.hostSeat) {
      return { ok: false, reason: "Only the host can use manual table tools." };
    }
    if (action.type === "adjustLife") {
      if (action.seat !== seat) return { ok: false, reason: "You can change only your own life total." };
      player(state, action.seat).life += action.delta;
      log(state, `${me.name} set ${player(state, action.seat).name}'s life to ${player(state, action.seat).life}.`);
      checkStateBased(state);
      return { ok: true, state };
    }
    if (action.type === "setLife") {
      player(state, action.seat).life = action.life;
      log(state, `${me.name} set ${player(state, action.seat).name}'s life to ${action.life}.`);
      checkStateBased(state);
      return { ok: true, state };
    }
    if (action.type === "adjustPoison") {
      const target = player(state, action.seat);
      target.poison = Math.max(0, target.poison + action.delta);
      if (target.poison) target.counters.poison = target.poison;
      else delete target.counters.poison;
      checkStateBased(state);
      return { ok: true, state };
    }
    if (action.type === "adjustCommanderDamage") {
      const target = player(state, action.seat);
      target.commanderDamage[action.commanderKey] = Math.max(0, (target.commanderDamage[action.commanderKey] ?? 0) + action.delta);
      log(state, `${me.name} changed commander damage on ${target.name} from ${action.commanderKey.split(":")[1]}.`);
      checkStateBased(state);
      return { ok: true, state };
    }
    if (action.type === "reorderZone") {
      const zone = me[action.zone];
      if (action.cardIds.length !== zone.length) return { ok: false, reason: "Reorder every card in that zone." };
      const byId = new Map(zone.map((card) => [card.id, card]));
      const next = [];
      const seen = new Set<string>();
      for (const id of action.cardIds) {
        const card = byId.get(id);
        if (!card || seen.has(id)) return { ok: false, reason: "That order does not match the cards in the zone." };
        seen.add(id);
        next.push(card);
      }
      me[action.zone] = next;
      return { ok: true, state };
    }
    if (action.type === "moveCard") {
      const found = findCard(state, action.cardId);
      if (!found || found.index < 0) return { ok: false, reason: "Card not found." };
      if (found.card.owner !== seat && found.card.controller !== seat) {
        return { ok: false, reason: "You can move only cards you own or control." };
      }
      moveCardInternal(state, action.cardId, action.to, action.toSeat ?? found.card.owner);
      log(state, `${me.name} moved ${found.card.name} to ${action.to}.`);
      checkStateBased(state);
      return { ok: true, state };
    }
    if (action.type === "draw") {
      const err = drawCards(state, seat, action.count ?? 1);
      if (err) return { ok: true, state };
      log(state, `${me.name} draws ${action.count ?? 1} from their library.`);
      return { ok: true, state };
    }
    if (action.type === "shuffle") {
      me.library = shuffle(me.library);
      log(state, `${me.name} shuffles.`);
      return { ok: true, state };
    }
    if (action.type === "untapAll") {
      for (const card of me.battlefield) {
        if (card.controller === seat) card.tapped = false;
      }
      log(state, `${me.name} untaps their permanents.`);
      return { ok: true, state };
    }
    if (action.type === "tap") {
      const found = findCard(state, action.cardId);
      if (!found || found.zone !== "battlefield") return { ok: false, reason: "Only permanents on the battlefield can be tapped or untapped." };
      if (found.card.controller !== seat && found.card.owner !== seat) return { ok: false, reason: "You can tap only permanents you control." };
      found.card.tapped = action.tapped;
      return { ok: true, state };
    }
    if (action.type === "scry") {
      beginScry(state, seat, action.count ?? 1);
      return { ok: true, state };
    }
    if (action.type === "startSearch") {
      state.pendingLook = { seat };
      log(state, `${me.name} looks through their library.`);
      return { ok: true, state };
    }
    if (action.type === "takeFromLibrary") {
      if (!state.pendingLook || state.pendingLook.seat !== seat) return { ok: false, reason: "Search your library first." };
      const idx = me.library.findIndex((card) => card.id === action.cardId);
      if (idx < 0) return { ok: false, reason: "That card is not in your library." };
      moveCardInternal(state, action.cardId, action.to, seat);
      log(state, `${me.name} takes ${me.hand.concat(me.battlefield, me.graveyard, me.exile).find((card) => card.id === action.cardId)?.name ?? "a card"} from their library to ${action.to}.`);
      return { ok: true, state };
    }
    if (action.type === "endSearch") {
      if (!state.pendingLook || state.pendingLook.seat !== seat) return { ok: false, reason: "No library search is open." };
      me.library = shuffle(me.library);
      state.pendingLook = null;
      log(state, `${me.name} shuffles their library.`);
      return { ok: true, state };
    }
    if (action.type === "mill") {
      const targetSeat = action.seat ?? seat;
      const target = player(state, targetSeat);
      const count = Math.max(1, action.count ?? 1);
      for (let i = 0; i < count; i++) {
        const card = target.library.shift();
        if (!card) break;
        card.controller = targetSeat;
        target.graveyard.push(card);
      }
      log(state, `${me.name} mills ${count} from ${target.name}'s library.`);
      return { ok: true, state };
    }
    if (action.type === "surveil") {
      const count = Math.max(1, action.count ?? 1);
      const top = me.library.slice(0, count);
      state.pendingSurveil = { seat, cardIds: top.map((card) => card.id) };
      log(state, `${me.name} surveils ${top.length}.`);
      return { ok: true, state };
    }
    if (action.type === "revealFromHand") {
      const card = me.hand.find((item) => item.id === action.cardId);
      if (!card) return { ok: false, reason: "That card is not in your hand." };
      if (!me.revealed.includes(card.id)) me.revealed.push(card.id);
      log(state, `${me.name} reveals ${card.name}.`);
      return { ok: true, state };
    }
    if (action.type === "clearReveal") {
      me.revealed = me.revealed.filter((id) => id !== action.cardId);
      return { ok: true, state };
    }
    if (action.type === "createToken") {
      const name = action.name.trim() || "Token";
      if (!state.defs[name]) {
        state.defs[name] = {
          name,
          mana_cost: "",
          cmc: 0,
          type_line: "Token Creature",
          oracle_text: "",
          colors: [],
          color_identity: [],
          power: action.power || "1",
          toughness: action.toughness || "1",
          loyalty: null,
          keywords: [],
          produced_mana: [],
          layout: "token",
          card_faces: null,
        };
      }
      const token = makeCard(name, seat, null);
      token.summoningSick = true;
      me.battlefield.push(token);
      log(state, `${me.name} creates a ${name} token.`);
      return { ok: true, state };
    }
    if (action.type === "transform") {
      const found = findCard(state, action.cardId);
      if (!found || found.zone !== "battlefield") return { ok: false, reason: "Only a permanent on the battlefield can transform." };
      if (found.card.controller !== seat && found.card.owner !== seat) return { ok: false, reason: "You can transform only a permanent you control." };
      found.card.transformed = !found.card.transformed;
      log(state, `${me.name} transforms ${found.card.name}.`);
      return { ok: true, state };
    }
    if (action.type === "putOnTop") {
      const found = findCard(state, action.cardId);
      if (!found || found.index < 0) return { ok: false, reason: "Card not found." };
      if (found.card.owner !== seat && found.card.controller !== seat) return { ok: false, reason: "You can move only cards you own or control." };
      const moved = moveCardInternal(state, action.cardId, "library", found.card.owner);
      if (moved) {
        const owner = player(state, found.card.owner);
        owner.library = owner.library.filter((card) => card.id !== moved.id);
        owner.library.unshift(moved);
      }
      log(state, `${me.name} puts ${found.card.name} on top of the library.`);
      return { ok: true, state };
    }
    if (action.type === "addMana") {
      me.mana[action.color] += action.amount;
      return { ok: true, state };
    }
    if (action.type === "emptyMana") {
      me.mana = emptyMana();
      return { ok: true, state };
    }
    if (action.type === "setExtraLandDrops") {
      me.extraLandDrops = Math.max(0, action.amount);
      log(state, `${me.name} set extra land drops to ${me.extraLandDrops}.`);
      return { ok: true, state };
    }
    if (action.type === "modifyPT") {
      const found = findCard(state, action.cardId);
      if (!found) return { ok: false, reason: "Card not found." };
      found.card.powerMod += action.power;
      found.card.toughnessMod += action.toughness;
      checkStateBased(state);
      return { ok: true, state };
    }
    if (action.type === "addCounter") {
      if (!action.counter.trim()) return { ok: false, reason: "Name the counter." };
      if (action.cardId) {
        const found = findCard(state, action.cardId);
        if (!found || found.zone !== "battlefield") return { ok: false, reason: "Counters go on permanents on the battlefield." };
        if (found.card.controller !== seat && found.card.owner !== seat) return { ok: false, reason: "You can put counters only on permanents you control." };
        addCardCounters(found.card, action.counter, action.amount);
        log(state, `${me.name} puts ${action.amount} ${action.counter} counter(s) on ${found.card.name}.`);
        checkStateBased(state);
        return { ok: true, state };
      }
      if (action.seat === undefined) return { ok: false, reason: "Choose a permanent or a player for the counter." };
      const target = player(state, action.seat);
      if (action.counter === "poison") {
        target.poison = Math.max(0, target.poison + action.amount);
        if (target.poison) target.counters.poison = target.poison;
        else delete target.counters.poison;
      } else {
        const next = Math.max(0, (target.counters[action.counter] ?? 0) + action.amount);
        if (next) target.counters[action.counter] = next;
        else delete target.counters[action.counter];
      }
      log(state, `${me.name} puts ${action.amount} ${action.counter} counter(s) on ${target.name}.`);
      checkStateBased(state);
      return { ok: true, state };
    }
    if (action.type === "scoopCommander") {
      const found = findCard(state, action.cardId);
      if (!found || !found.card.isCommander) return { ok: false, reason: "That is not a commander." };
      if (found.card.owner !== seat) return { ok: false, reason: "Only the commander owner chooses the command zone." };
      if (action.toCommand) {
        moveCardInternal(state, action.cardId, "command");
        log(state, `${found.card.name} returns to the command zone.`);
      } else {
        log(state, `${found.card.name} stays in its current zone.`);
      }
      if (state.pendingCommander?.cardId === action.cardId) state.pendingCommander = null;
      offerCommanderReturn(state);
      return { ok: true, state };
    }
    if (action.type === "proliferate") {
      if (seat !== state.hostSeat) {
        const wait = requirePriority(state, seat);
        if (wait) return { ok: false, reason: wait };
      }
      const seenCards = new Set<string>();
      const seenSeats = new Set<Seat>();
      for (const cardId of action.cardIds) {
        if (seenCards.has(cardId)) return { ok: false, reason: "Choose each permanent only once." };
        seenCards.add(cardId);
        const found = findCard(state, cardId);
        if (!found || found.zone !== "battlefield") return { ok: false, reason: "Proliferate chooses permanents on the battlefield." };
        if (!cardHasCounters(found.card)) return { ok: false, reason: `${found.card.name} has no counters to proliferate.` };
      }
      for (const targetSeat of action.seats) {
        if (seenSeats.has(targetSeat)) return { ok: false, reason: "Choose each player only once." };
        seenSeats.add(targetSeat);
        const target = state.players[targetSeat];
        if (!target || target.lost) return { ok: false, reason: "Choose a living player." };
        if (!playerHasCounters(target)) return { ok: false, reason: `${target.name} has no counters to proliferate.` };
      }
      for (const cardId of action.cardIds) {
        const found = findCard(state, cardId)!;
        for (const [kind, amount] of Object.entries(found.card.counters)) {
          if (amount > 0) addCardCounters(found.card, kind, 1);
        }
      }
      for (const targetSeat of action.seats) {
        const target = player(state, targetSeat);
        if (target.poison > 0) {
          target.poison += 1;
          target.counters.poison = target.poison;
        }
        for (const [kind, amount] of Object.entries(target.counters)) {
          if (kind === "poison") continue;
          if (amount > 0) target.counters[kind] = amount + 1;
        }
      }
      log(
        state,
        `${me.name} proliferates${action.cardIds.length || action.seats.length ? "" : " and chooses nothing"}.`,
      );
      checkStateBased(state);
      if (seat === state.priority) givePriority(state, seat);
      return { ok: true, state };
    }
  }

  if (state.status !== "playing") return { ok: false, reason: "The game has not started." };

  if (action.type === "pass") {
    const wait = requirePriority(state, seat);
    if (wait) return { ok: false, reason: wait };
    if (state.phase === "attackers" && state.active === seat && !state.attackersDeclared) {
      return { ok: false, reason: "Declare attackers first, even if you attack with none." };
    }
    if (state.phase === "blockers" && state.blockersNeeded.includes(seat) && !state.blockersDone.includes(seat)) {
      return { ok: false, reason: "Declare blockers first, even if you block with none." };
    }
    state.consecutivePasses += 1;
    log(state, `${me.name} passes priority.`);
    if (state.consecutivePasses >= living(state).length) advanceAfterPasses(state);
    else state.priority = nextLiving(state, seat);
    return { ok: true, state };
  }

  if (action.type === "playLand") {
    const wait = requirePriority(state, seat);
    if (wait) return { ok: false, reason: wait };
    const speed = sorcerySpeed(state, seat);
    if (speed) return { ok: false, reason: speed };
    const allowed = 1 + me.extraLandDrops;
    if (me.landsPlayed >= allowed) {
      return { ok: false, reason: `You already played ${me.landsPlayed} land${me.landsPlayed === 1 ? "" : "s"} this turn. Commander allows one land per turn unless an effect says otherwise.` };
    }
    const idx = me.hand.findIndex((c) => c.id === action.cardId);
    if (idx < 0) return { ok: false, reason: "That card is not in your hand." };
    const def = defOf(state, me.hand[idx].name);
    if (!isLand(def)) return { ok: false, reason: `${me.hand[idx].name} is not a land.` };
    const card = me.hand.splice(idx, 1)[0];
    card.summoningSick = false;
    card.tapped = false;
    card.counters = {};
    me.battlefield.push(card);
    applyEntersWithCounters(state, card);
    applyEnterReplacement(state, card, seat);
    applyEtb(state, card, seat);
    me.landsPlayed += 1;
    log(state, `${me.name} plays ${card.name}.`);
    givePriority(state, seat);
    return { ok: true, state };
  }

  if (action.type === "tapForMana") {
    const wait = requirePriority(state, seat);
    if (wait) return { ok: false, reason: wait };
    const found = findCard(state, action.cardId);
    if (!found || found.zone !== "battlefield" || found.card.owner !== seat) {
      // controller is owner in this simplified table unless moved; check battlefield of this player
    }
    const mine = me.battlefield.find((c) => c.id === action.cardId);
    if (!mine) return { ok: false, reason: "You can tap only permanents you control." };
    if (mine.tapped) return { ok: false, reason: `${mine.name} is already tapped.` };
    const def = defOf(state, mine.name);
    if (isCreature(def) && mine.summoningSick && !hasKeyword(def, "Haste")) {
      return { ok: false, reason: `${mine.name} has summoning sickness, so it cannot use a tap ability yet.` };
    }
    const abilities = manaAbilities(def, commanderIdentity(state, seat));
    if (!abilities.length) return { ok: false, reason: `${mine.name} has no automated mana ability. Add mana manually if its text produces mana.` };
    const ability = abilities[0];
    if (ability.choose?.length) {
      if (!action.color || !ability.choose.includes(action.color)) {
        return { ok: false, reason: `Choose a color: ${ability.choose.join(", ")}.` };
      }
      me.mana[action.color] += 1;
    } else {
      for (const [color, amount] of Object.entries(ability.produce)) {
        me.mana[color as Color] += amount ?? 0;
      }
    }
    mine.tapped = true;
    log(state, `${me.name} taps ${mine.name} for mana.`);
    return { ok: true, state };
  }

  if (action.type === "cast") {
    const wait = requirePriority(state, seat);
    if (wait) return { ok: false, reason: wait };
    const zone = action.from === "command" ? me.command : me.hand;
    const idx = zone.findIndex((c) => c.id === action.cardId);
    if (idx < 0) return { ok: false, reason: action.from === "command" ? "That commander is not in the command zone." : "That card is not in your hand." };
    const card = zone[idx];
    const def = defOf(state, card.name);
    if (!def) return { ok: false, reason: "Missing card data." };
    if (isLand(def)) return { ok: false, reason: "Play lands with Play land, not Cast." };
    const instantSpeed = isInstant(def) || hasKeyword(def, "Flash");
    if (!instantSpeed) {
      const speed = sorcerySpeed(state, seat);
      if (speed) return { ok: false, reason: `${card.name} can be cast only at sorcery speed. ${speed}` };
    }
    let cost = def.mana_cost || def.card_faces?.[0]?.mana_cost || "";
    let tax = 0;
    if (action.from === "command" && card.commanderKey) {
      tax = 2 * (me.commanderCasts[card.commanderKey] ?? 0);
      if (tax) cost = `{${tax}}${cost}`;
    }
    if (!canPay(me.mana, cost, action.x ?? 0)) {
      return { ok: false, reason: `Not enough mana to cast ${card.name}. Cost ${cost || "0"} plus commander tax. Tap lands or add mana first.` };
    }
    const parsed = parseOracle(def);
    const targetError = legalTargets(state, seat, parsed.needsTarget, action.targets ?? []);
    if (targetError) return { ok: false, reason: targetError };
    me.mana = payMana(me.mana, cost, action.x ?? 0)!;
    zone.splice(idx, 1);
    if (action.from === "command" && card.commanderKey) {
      me.commanderCasts[card.commanderKey] = (me.commanderCasts[card.commanderKey] ?? 0) + 1;
    }
    state.stack.push({
      id: uid("s"),
      kind: "spell",
      card,
      controller: seat,
      from: action.from,
      taxPaid: tax,
      targets: action.targets ?? [],
    });
    log(
      state,
      `${me.name} casts ${card.name}${tax ? ` (commander tax {${tax}})` : ""}. It is on the stack. Other players may respond with an instant or flash before it resolves.`,
    );
    givePriority(state, seat);
    return { ok: true, state };
  }

  if (action.type === "declareAttackers") {
    if (state.phase !== "attackers") return { ok: false, reason: "Attackers are declared in the declare attackers step." };
    if (state.active !== seat) return { ok: false, reason: "Only the active player declares attackers." };
    if (state.attackersDeclared) return { ok: false, reason: "Attackers were already declared." };
    for (const attack of action.attacks) {
      const card = me.battlefield.find((c) => c.id === attack.cardId);
      if (!card) return { ok: false, reason: "You can attack only with creatures you control." };
      const def = defOf(state, card.name);
      if (!isCreature(def)) return { ok: false, reason: `${card.name} is not a creature.` };
      if (card.tapped) return { ok: false, reason: `${card.name} is tapped.` };
      if (hasKeyword(def, "Defender")) return { ok: false, reason: `${card.name} has defender and cannot attack.` };
      if (card.summoningSick && !hasKeyword(def, "Haste")) {
        return { ok: false, reason: `${card.name} has summoning sickness and cannot attack.` };
      }
      if (attack.defender === seat) return { ok: false, reason: "You cannot attack yourself." };
      if (!state.players[attack.defender] || state.players[attack.defender].lost) {
        return { ok: false, reason: "Choose a living opponent to attack." };
      }
    }
    for (const c of me.battlefield) {
      c.attacking = null;
    }
    for (const attack of action.attacks) {
      const card = me.battlefield.find((c) => c.id === attack.cardId)!;
      const def = defOf(state, card.name);
      card.attacking = attack.defender;
      if (!hasKeyword(def, "Vigilance")) card.tapped = true;
    }
    state.attackersDeclared = true;
    log(state, action.attacks.length ? `${me.name} declares ${action.attacks.length} attacker(s).` : `${me.name} declares no attackers.`);
    givePriority(state, seat);
    return { ok: true, state };
  }

  if (action.type === "declareBlockers") {
    if (state.phase !== "blockers") return { ok: false, reason: "Blockers are declared in the declare blockers step." };
    if (!state.blockersNeeded.includes(seat)) return { ok: false, reason: "No creatures are attacking you." };
    if (state.blockersDone.includes(seat)) return { ok: false, reason: "You already declared blockers." };
    const waiting = state.blockersNeeded.find((s) => !state.blockersDone.includes(s));
    if (waiting !== seat) return { ok: false, reason: `Waiting for ${player(state, waiting ?? seat).name} to declare blockers first.` };
    const used = new Set<string>();
    const blockersByAttacker = new Map<string, number>();
    for (const block of action.blocks) {
      const blocker = me.battlefield.find((c) => c.id === block.cardId);
      if (!blocker) return { ok: false, reason: "You can block only with creatures you control." };
      if (used.has(blocker.id)) return { ok: false, reason: `${blocker.name} cannot block more than one creature.` };
      used.add(blocker.id);
      if (blocker.tapped) return { ok: false, reason: `${blocker.name} is tapped and cannot block.` };
      const attackerFound = findCard(state, block.attackerId);
      if (!attackerFound || attackerFound.card.attacking !== seat) {
        return { ok: false, reason: "You can block only creatures attacking you." };
      }
      const bDef = defOf(state, blocker.name);
      const aDef = defOf(state, attackerFound.card.name);
      if (!isCreature(bDef)) return { ok: false, reason: `${blocker.name} is not a creature.` };
      const illegal = canBlockAttacker(bDef, aDef);
      if (illegal) return { ok: false, reason: illegal };
      blockersByAttacker.set(block.attackerId, (blockersByAttacker.get(block.attackerId) ?? 0) + 1);
    }
    for (const [attackerId, count] of blockersByAttacker) {
      const attackerFound = findCard(state, attackerId);
      if (!attackerFound) continue;
      if (hasKeyword(defOf(state, attackerFound.card.name), "Menace") && count < 2) {
        return { ok: false, reason: `${attackerFound.card.name} has menace and can't be blocked except by two or more creatures.` };
      }
    }
    for (const block of action.blocks) {
      const blocker = me.battlefield.find((c) => c.id === block.cardId)!;
      blocker.blocking = block.attackerId;
    }
    state.blockersDone.push(seat);
    log(state, `${me.name} declares blockers.`);
    givePriority(state, state.active);
    return { ok: true, state };
  }

  return { ok: false, reason: "Unknown action." };
}

export function pendingCommanderChoice(state: GameState, seat: Seat): CardInst | null {
  const p = player(state, seat);
  for (const zone of [p.graveyard, p.exile, p.hand, p.library]) {
    const card = zone.find((c) => c.isCommander && c.owner === seat);
    if (card) return card;
  }
  return null;
}
