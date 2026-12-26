import { canBlockAttacker, canPay, hasKeyword, isCreature, isInstant, isLand, manaAbilities } from "./mana";
import { cardMatchesSearch, parseOracle } from "./oracle";
import type { Action, CardDef, CardInst, Color, GameState, PlayerState, Seat, SpellTarget } from "./types";

function defOf(state: GameState, name: string): CardDef | null {
  return state.defs[name] ?? state.defs[name.split(" // ")[0]] ?? null;
}

function livingOpponents(state: GameState, seat: Seat): PlayerState[] {
  return state.players.filter((p) => p.seat !== seat && !p.lost);
}

function commanderIdentity(state: GameState, seat: Seat): string[] {
  const ids = new Set<string>();
  for (const key of state.players[seat]?.commanderKeys ?? []) {
    const name = key.split(":")[1] ?? key;
    for (const color of defOf(state, name)?.color_identity ?? []) ids.add(color);
  }
  return [...ids];
}

function canAttack(state: GameState, card: CardInst): boolean {
  const def = defOf(state, card.name);
  if (!isCreature(def) || card.tapped) return false;
  if (hasKeyword(def, "Defender")) return false;
  if (card.summoningSick && !hasKeyword(def, "Haste")) return false;
  return true;
}

function manaSources(state: GameState, me: PlayerState): CardInst[] {
  const identity = commanderIdentity(state, me.seat);
  return me.battlefield.filter((card) => {
    if (card.tapped) return false;
    const def = defOf(state, card.name);
    if (isCreature(def) && card.summoningSick && !hasKeyword(def, "Haste")) return false;
    return manaAbilities(def, identity).length > 0;
  });
}

function chooseColor(card: CardInst, state: GameState, me: PlayerState): Color | undefined {
  const ability = manaAbilities(defOf(state, card.name), commanderIdentity(state, me.seat))[0];
  return ability?.choose?.[0];
}

function affordableSpell(state: GameState, me: PlayerState, from: "hand" | "command"): CardInst | null {
  const zone = from === "command" ? me.command : me.hand;
  for (const card of zone) {
    const def = defOf(state, card.name);
    if (!def || isLand(def)) continue;
    const instantSpeed = isInstant(def) || hasKeyword(def, "Flash");
    const sorceryWindow =
      state.active === me.seat &&
      (state.phase === "main1" || state.phase === "main2") &&
      state.stack.length === 0;
    if (!instantSpeed && !sorceryWindow) continue;
    let cost = def.mana_cost || def.card_faces?.[0]?.mana_cost || "";
    if (from === "command" && card.commanderKey) {
      const tax = 2 * (me.commanderCasts[card.commanderKey] ?? 0);
      if (tax) cost = `{${tax}}${cost}`;
    }
    if (canPay(me.mana, cost, 0)) return card;
  }
  return null;
}

function targetsFor(state: GameState, me: PlayerState, card: CardInst): SpellTarget[] {
  const need = parseOracle(defOf(state, card.name)).needsTarget;
  if (!need) return [];
  if (need === "player" || need === "any") {
    const foe = livingOpponents(state, me.seat).sort((a, b) => a.life - b.life)[0];
    return foe ? [{ kind: "player", seat: foe.seat }] : [];
  }
  if (need === "creature") {
    const creature = livingOpponents(state, me.seat).flatMap((p) => p.battlefield).find((perm) => isCreature(defOf(state, perm.name)));
    return creature ? [{ kind: "card", cardId: creature.id }] : [];
  }
  const spell = [...state.stack].reverse().find((item) => item.controller !== me.seat);
  return spell ? [{ kind: "spell", stackId: spell.id }] : [];
}

export function nextAiAction(state: GameState, seat: Seat): Action | null {
  const me = state.players[seat];
  if (!me?.ai || me.lost) return null;

  if (state.status === "mulligan") {
    if (state.mulliganStage === "bottom" && me.needsBottom > 0) {
      return { type: "bottomCards", cardIds: me.hand.slice(0, me.needsBottom).map((card) => card.id) };
    }
    if (state.mulliganStage === "declare" && !me.keptHand && !me.mulliganDeclared) {
      return { type: "keepHand" };
    }
    return null;
  }

  if (state.status !== "playing") return null;

  if (state.pendingCommander?.seat === seat) {
    return { type: "scoopCommander", cardId: state.pendingCommander.cardId, toCommand: true };
  }
  if (state.pendingLegend?.seat === seat) {
    return { type: "chooseLegend", keepId: state.pendingLegend.cardIds[0] };
  }
  if (state.pendingEnter?.seat === seat) {
    if (state.pendingEnter.kind === "payLife" && me.life > (state.pendingEnter.life ?? 2) + 10) {
      return { type: "chooseEnter", payOrReveal: true };
    }
    if (state.pendingEnter.kind === "reveal") {
      const reveal = me.hand.find((card) => {
        const def = defOf(state, card.name);
        return (state.pendingEnter?.types ?? []).some((type) => new RegExp(`\\b${type}\\b`, "i").test(`${card.name} ${def?.type_line ?? ""}`));
      });
      if (reveal) return { type: "chooseEnter", payOrReveal: true, revealId: reveal.id };
    }
    return { type: "chooseEnter", payOrReveal: false };
  }
  if (state.pendingScry?.seat === seat) {
    return { type: "chooseScry", bottomIds: [] };
  }
  if (state.pendingSearch?.seat === seat) {
    const matches = me.library.filter((card) => cardMatchesSearch(defOf(state, card.name), state.pendingSearch!.filter));
    return { type: "chooseSearch", cardIds: matches.slice(0, state.pendingSearch.max).map((card) => card.id) };
  }

  if (state.phase === "blockers" && state.blockersNeeded.includes(seat) && !state.blockersDone.includes(seat)) {
    const waiting = state.blockersNeeded.find((s) => !state.blockersDone.includes(s));
    if (waiting !== seat) return null;
    const attackers = state.players[state.active].battlefield.filter((card) => card.attacking === seat);
    const used = new Set<string>();
    const blocks: Array<{ cardId: string; attackerId: string }> = [];
    for (const attacker of attackers) {
      const aDef = defOf(state, attacker.name);
      const menace = hasKeyword(aDef, "Menace");
      const candidates = me.battlefield.filter((blocker) => {
        if (used.has(blocker.id) || blocker.tapped) return false;
        return !canBlockAttacker(defOf(state, blocker.name), aDef);
      });
      const needed = menace ? 2 : 1;
      if (candidates.length < needed) continue;
      for (const blocker of candidates.slice(0, needed)) {
        used.add(blocker.id);
        blocks.push({ cardId: blocker.id, attackerId: attacker.id });
      }
    }
    return { type: "declareBlockers", blocks };
  }

  if (state.priority !== seat) return null;

  if (state.phase === "attackers" && state.active === seat && !state.attackersDeclared) {
    const defenders = livingOpponents(state, seat);
    const target = [...defenders].sort((a, b) => a.life - b.life)[0];
    const attacks = target
      ? me.battlefield.filter((card) => canAttack(state, card)).map((card) => ({ cardId: card.id, defender: target.seat }))
      : [];
    return { type: "declareAttackers", attacks };
  }

  const main = state.phase === "main1" || state.phase === "main2";
  if (main && state.active === seat && state.stack.length === 0) {
    if (me.landsPlayed < 1 + me.extraLandDrops) {
      const land = me.hand.find((card) => isLand(defOf(state, card.name)));
      if (land) return { type: "playLand", cardId: land.id };
    }
    const spell = affordableSpell(state, me, "hand") ?? affordableSpell(state, me, "command");
    if (spell) {
      const targets = targetsFor(state, me, spell);
      if (parseOracle(defOf(state, spell.name)).needsTarget && !targets?.length) {
        // No legal target, skip this spell.
      } else {
        return { type: "cast", cardId: spell.id, from: me.command.some((card) => card.id === spell.id) ? "command" : "hand", targets };
      }
    }
    const fetch = me.battlefield.find((card) => {
      if (card.tapped) return false;
      return parseOracle(defOf(state, card.name)).activated.some((ability) => ability.sacrificeSelf && (!ability.manaCost || canPay(me.mana, ability.manaCost, 0)));
    });
    if (fetch) {
      const ability = parseOracle(defOf(state, fetch.name)).activated.find((item) => item.sacrificeSelf)!;
      return { type: "activate", cardId: fetch.id, abilityId: ability.id };
    }
    const source = manaSources(state, me)[0];
    const wantsMana =
      me.hand.some((card) => !isLand(defOf(state, card.name))) || me.command.length > 0;
    if (source && wantsMana) {
      return { type: "tapForMana", cardId: source.id, color: chooseColor(source, state, me) };
    }
  } else if (state.stack.length && state.priority === seat) {
    const instant = affordableSpell(state, me, "hand");
    if (instant && (isInstant(defOf(state, instant.name)) || hasKeyword(defOf(state, instant.name), "Flash"))) {
      const targets = targetsFor(state, me, instant);
      if (!parseOracle(defOf(state, instant.name)).needsTarget || targets?.length) {
        return { type: "cast", cardId: instant.id, from: "hand", targets };
      }
    }
  }

  return { type: "pass" };
}

export function advanceAi(state: GameState): GameState {
  let next = state;
  for (let step = 0; step < 60; step++) {
    let acted = false;
    for (const player of next.players) {
      if (!player.ai || player.lost) continue;
      const action = nextAiAction(next, player.seat);
      if (!action) continue;
      const { applyAction } = require("./engine") as typeof import("./engine");
      const result = applyAction(next, player.seat, action);
      if (result.ok) {
        next = result.state;
        acted = true;
        break;
      }
      if (action.type !== "pass" && next.priority === player.seat) {
        const passed = applyAction(next, player.seat, { type: "pass" });
        if (passed.ok) {
          next = passed.state;
          acted = true;
          break;
        }
      }
    }
    if (!acted) break;
  }
  return next;
}
