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
  if (state.pendingSearch?.seat === seat) {
    const matches = me.library.filter((card) => cardMatchesSearch(defOf(state, card.name), state.pendingSearch!.filter));
    return { type: "chooseSearch", cardIds: matches.slice(0, state.pendingSearch.max).map((card) => card.id) };
  }
  if (state.pendingLook?.seat === seat) {
    return { type: "endSearch" };
  }
  if (state.pendingSurveil?.seat === seat) {
    return { type: "chooseSurveil", graveyardIds: [] };
  }
  return null;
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
