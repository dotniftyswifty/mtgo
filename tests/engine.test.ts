import test from "node:test";
import assert from "node:assert/strict";
import { applyAction, createLobby, addPlayer, loadDeckIntoPlayer } from "../src/lib/engine";
import { parseManaCost, payMana, emptyMana } from "../src/lib/mana";
import type { CardDef, GameState } from "../src/lib/types";


const plains: CardDef = {
  name: "Plains",
  mana_cost: "",
  cmc: 0,
  type_line: "Basic Land — Plains",
  oracle_text: "{T}: Add {W}.",
  colors: [],
  color_identity: ["W"],
  power: null,
  toughness: null,
  loyalty: null,
  keywords: [],
  produced_mana: ["W"],
  layout: "normal",
  card_faces: null,
};

const soldier: CardDef = {
  name: "Glory Seeker",
  mana_cost: "{1}{W}",
  cmc: 2,
  type_line: "Creature — Human Soldier",
  oracle_text: "",
  colors: ["W"],
  color_identity: ["W"],
  power: "2",
  toughness: "2",
  loyalty: null,
  keywords: [],
  produced_mana: [],
  layout: "normal",
  card_faces: null,
};

const commander: CardDef = {
  name: "Giada, Font of Hope",
  mana_cost: "{1}{W}",
  cmc: 2,
  type_line: "Legendary Creature — Angel",
  oracle_text: "Flying, vigilance",
  colors: ["W"],
  color_identity: ["W"],
  power: "2",
  toughness: "2",
  loyalty: null,
  keywords: ["Flying", "Vigilance"],
  produced_mana: ["W"],
  layout: "normal",
  card_faces: null,
};

function deckCards() {
  return [
    { name: "Giada, Font of Hope", count: 1 },
    { name: "Glory Seeker", count: 1 },
    { name: "Plains", count: 98 },
  ];
}

function started(players: 2 | 3 | 4): GameState {
  let state = createLobby(players, "A", "t0");
  for (let i = 1; i < players; i++) {
    const added = addPlayer(state, String.fromCharCode(65 + i), `t${i}`);
    assert.equal(added.ok, true);
    if (added.ok) state = added.state;
  }
  const defs = { Plains: plains, "Glory Seeker": soldier, "Giada, Font of Hope": commander };
  for (let i = 0; i < players; i++) {
    const loaded = loadDeckIntoPlayer(state, i, "Test", ["Giada, Font of Hope"], deckCards(), defs);
    assert.equal(loaded.ok, true);
    if (loaded.ok) state = loaded.state;
  }
  const start = applyAction(state, 0, { type: "startGame" });
  assert.equal(start.ok, true);
  if (!start.ok) throw new Error("start failed");
  state = start.state;
  for (let n = 0; n < players; n++) {
    const kept = applyAction(state, n, { type: "keepHand" });
    assert.equal(kept.ok, true);
    if (kept.ok) state = kept.state;
  }
  return state;
}

test("mana payment uses colored then generic", () => {
  const pool = emptyMana();
  pool.W = 1;
  pool.C = 1;
  assert.ok(payMana(pool, "{1}{W}"));
  assert.equal(parseManaCost("{2}{W}{W}").generic, 2);
});

test("four players can sit and take turns in order", () => {
  let state = started(4);
  assert.equal(state.players.length, 4);
  assert.equal(state.status, "playing");
  const first = state.active;
  // Pass through the first turn until it returns to the next living player.
  for (let i = 0; i < 80 && state.active === first; i++) {
    if (state.phase === "attackers" && !state.attackersDeclared && state.priority === state.active) {
      const declared = applyAction(state, state.active, { type: "declareAttackers", attacks: [] });
      assert.equal(declared.ok, true);
      if (declared.ok) state = declared.state;
      continue;
    }
    if (state.phase === "blockers") {
      for (const seat of state.blockersNeeded) {
        if (!state.blockersDone.includes(seat)) {
          const blocked = applyAction(state, seat, { type: "declareBlockers", blocks: [] });
          if (blocked.ok) state = blocked.state;
        }
      }
    }
    const passer = state.priority;
    const passed = applyAction(state, passer, { type: "pass" });
    if (passed.ok) state = passed.state;
    else break;
  }
  assert.notEqual(state.active, first);
  assert.equal(state.players[state.active].lost, false);
});

test("cannot play a land on another player's turn", () => {
  const state = started(2);
  const other = state.active === 0 ? 1 : 0;
  const land = state.players[other].hand.find((c) => c.name === "Plains") ?? state.players[other].library.find((c) => c.name === "Plains");
  assert.ok(land);
  const result = applyAction(state, other, { type: "playLand", cardId: land!.id });
  assert.equal(result.ok, false);
});

function passUntil(state: GameState, phase: GameState["phase"]): GameState {
  let next = state;
  for (let i = 0; i < 20 && next.phase !== phase; i++) {
    const passed = applyAction(next, next.priority, { type: "pass" });
    assert.equal(passed.ok, true);
    if (passed.ok) next = passed.state;
  }
  return next;
}

test("two-player starting player skips the first draw", () => {
  const state = passUntil(started(2), "draw");
  const first = state.players[state.firstPlayer];
  assert.equal(state.phase, "draw");
  assert.equal(first.hand.length, 7);
});

test("four-player starting player draws on the first turn", () => {
  const state = passUntil(started(4), "draw");
  const first = state.players[state.firstPlayer];
  assert.equal(state.phase, "draw");
  assert.equal(first.hand.length, 8);
});

test("two-player mulligan puts one card on the bottom", () => {
  let state = createLobby(2, "A", "t0");
  const added = addPlayer(state, "B", "t1");
  assert.equal(added.ok, true);
  if (added.ok) state = added.state;
  const defs = { Plains: plains, "Glory Seeker": soldier, "Giada, Font of Hope": commander };
  for (let i = 0; i < 2; i++) {
    const loaded = loadDeckIntoPlayer(state, i, "Test", ["Giada, Font of Hope"], deckCards(), defs);
    if (loaded.ok) state = loaded.state;
  }
  const start = applyAction(state, 0, { type: "startGame" });
  if (start.ok) state = start.state;
  const first = state.mulliganActor;
  const mull = applyAction(state, first, { type: "mulligan" });
  if (mull.ok) state = mull.state;
  const second = state.mulliganActor;
  const keep = applyAction(state, second, { type: "keepHand" });
  if (keep.ok) state = keep.state;
  assert.equal(state.players[first].needsBottom, 1);
});

test("multiplayer first mulligan is free", () => {
  let state = createLobby(4, "A", "t0");
  for (let i = 1; i < 4; i++) {
    const added = addPlayer(state, `P${i}`, `t${i}`);
    if (added.ok) state = added.state;
  }
  const defs = { Plains: plains, "Glory Seeker": soldier, "Giada, Font of Hope": commander };
  for (let i = 0; i < 4; i++) {
    const loaded = loadDeckIntoPlayer(state, i, "Test", ["Giada, Font of Hope"], deckCards(), defs);
    if (loaded.ok) state = loaded.state;
  }
  const start = applyAction(state, 0, { type: "startGame" });
  if (start.ok) state = start.state;
  const first = state.mulliganActor;
  let next = applyAction(state, first, { type: "mulligan" });
  if (next.ok) state = next.state;
  for (let i = 0; i < 3; i++) {
    next = applyAction(state, state.mulliganActor, { type: "keepHand" });
    if (next.ok) state = next.state;
  }
  assert.equal(state.players[first].mulligans, 1);
  assert.equal(state.players[first].needsBottom, 0);
  assert.equal(state.players[first].keptHand, true);
});

test("20 commander damage does not lose, 21 does, and two commanders do not add", () => {
  let state = started(3);
  const target = (state.active + 1) % 3;
  const keyA = "0:Giada, Font of Hope";
  const keyB = "1:Giada, Font of Hope";
  let hit = applyAction(state, 0, { type: "adjustCommanderDamage", seat: target, commanderKey: keyA, delta: 20 });
  if (hit.ok) state = hit.state;
  assert.equal(state.players[target].lost, false);
  hit = applyAction(state, 0, { type: "adjustCommanderDamage", seat: target, commanderKey: keyB, delta: 10 });
  if (hit.ok) state = hit.state;
  assert.equal(state.players[target].lost, false);
  hit = applyAction(state, 0, { type: "adjustCommanderDamage", seat: target, commanderKey: keyA, delta: 1 });
  if (hit.ok) state = hit.state;
  assert.equal(state.players[target].lost, true);
});

test("a four-player loss leaves the other three in the game", () => {
  let state = started(4);
  const loser = (state.active + 1) % 4;
  const hit = applyAction(state, loser, { type: "concede" });
  if (hit.ok) state = hit.state;
  assert.equal(state.status, "playing");
  assert.equal(state.players.filter((p) => !p.lost).length, 3);
});

test("commander damage from one commander is tracked per player", () => {
  let state = started(3);
  const target = (state.active + 1) % 3;
  const key = state.players[state.active].commanderKeys[0];
  const hit = applyAction(state, 0, { type: "adjustCommanderDamage", seat: target, commanderKey: key, delta: 21 });
  assert.equal(hit.ok, true);
  if (hit.ok) state = hit.state;
  assert.equal(state.players[target].lost, true);
  assert.match(state.players[target].lossReason ?? "", /21 commander damage/);
});
