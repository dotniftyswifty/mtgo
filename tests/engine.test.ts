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

const flyer: CardDef = {
  name: "Wind Drake",
  mana_cost: "{2}{U}",
  cmc: 3,
  type_line: "Creature — Drake",
  oracle_text: "Flying",
  colors: ["U"],
  color_identity: ["U"],
  power: "2",
  toughness: "2",
  loyalty: null,
  keywords: ["Flying"],
  produced_mana: [],
  layout: "normal",
  card_faces: null,
};

const spider: CardDef = {
  name: "Giant Spider",
  mana_cost: "{3}{G}",
  cmc: 4,
  type_line: "Creature — Spider",
  oracle_text: "Reach",
  colors: ["G"],
  color_identity: ["G"],
  power: "2",
  toughness: "4",
  loyalty: null,
  keywords: ["Reach"],
  produced_mana: [],
  layout: "normal",
  card_faces: null,
};

const shock: CardDef = {
  name: "Shock",
  mana_cost: "{R}",
  cmc: 1,
  type_line: "Instant",
  oracle_text: "Shock deals 2 damage to any target.",
  colors: ["R"],
  color_identity: ["R"],
  power: null,
  toughness: null,
  loyalty: null,
  keywords: [],
  produced_mana: [],
  layout: "normal",
  card_faces: null,
};

const hymn: CardDef = {
  name: "Divination",
  mana_cost: "{2}{U}",
  cmc: 3,
  type_line: "Sorcery",
  oracle_text: "Draw two cards.",
  colors: ["U"],
  color_identity: ["U"],
  power: null,
  toughness: null,
  loyalty: null,
  keywords: [],
  produced_mana: [],
  layout: "normal",
  card_faces: null,
};

const island: CardDef = {
  name: "Island",
  mana_cost: "",
  cmc: 0,
  type_line: "Basic Land — Island",
  oracle_text: "{T}: Add {U}.",
  colors: [],
  color_identity: ["U"],
  power: null,
  toughness: null,
  loyalty: null,
  keywords: [],
  produced_mana: ["U"],
  layout: "normal",
  card_faces: null,
};

const mountain: CardDef = {
  name: "Mountain",
  mana_cost: "",
  cmc: 0,
  type_line: "Basic Land — Mountain",
  oracle_text: "{T}: Add {R}.",
  colors: [],
  color_identity: ["R"],
  power: null,
  toughness: null,
  loyalty: null,
  keywords: [],
  produced_mana: ["R"],
  layout: "normal",
  card_faces: null,
};

function startedCustom(defs: Record<string, CardDef>, cards: Array<{ name: string; count: number }>, commanderName: string): GameState {
  let state = createLobby(2, "A", "t0");
  const added = addPlayer(state, "B", "t1");
  assert.equal(added.ok, true);
  if (added.ok) state = added.state;
  for (let i = 0; i < 2; i++) {
    const loaded = loadDeckIntoPlayer(state, i, "Test", [commanderName], cards, defs);
    assert.equal(loaded.ok, true);
    if (loaded.ok) state = loaded.state;
  }
  const start = applyAction(state, 0, { type: "startGame" });
  assert.equal(start.ok, true);
  if (!start.ok) throw new Error("start failed");
  state = start.state;
  for (let n = 0; n < 2; n++) {
    const kept = applyAction(state, n, { type: "keepHand" });
    assert.equal(kept.ok, true);
    if (kept.ok) state = kept.state;
  }
  return state;
}

function findNamed(state: GameState, seat: number, name: string) {
  const p = state.players[seat];
  return [...p.hand, ...p.library, ...p.battlefield, ...p.command].find((c) => c.name === name);
}

function putOnBattlefield(state: GameState, seat: number, name: string): GameState {
  const card = findNamed(state, seat, name);
  assert.ok(card, `${name} missing`);
  const moved = applyAction(state, 0, { type: "moveCard", cardId: card!.id, to: "battlefield", toSeat: seat });
  assert.equal(moved.ok, true);
  if (!moved.ok) throw new Error("move failed");
  return moved.state;
}

function passUntilPhase(state: GameState, phase: GameState["phase"], active?: number): GameState {
  let next = state;
  for (let i = 0; i < 80; i++) {
    if (next.phase === phase && (active === undefined || next.active === active)) return next;
    if (next.phase === "attackers" && !next.attackersDeclared && next.priority === next.active) {
      const declared = applyAction(next, next.active, { type: "declareAttackers", attacks: [] });
      assert.equal(declared.ok, true);
      if (declared.ok) next = declared.state;
      continue;
    }
    if (next.phase === "blockers") {
      for (const seat of next.blockersNeeded) {
        if (!next.blockersDone.includes(seat)) {
          const blocked = applyAction(next, seat, { type: "declareBlockers", blocks: [] });
          if (blocked.ok) next = blocked.state;
        }
      }
    }
    const passed = applyAction(next, next.priority, { type: "pass" });
    if (!passed.ok) break;
    next = passed.state;
  }
  return next;
}

test("only the host can use manual table tools", () => {
  const state = started(2);
  const denied = applyAction(state, 1, { type: "adjustLife", seat: 1, delta: -1 });
  assert.equal(denied.ok, false);
  if (!denied.ok) assert.match(denied.reason, /host/i);
  const allowed = applyAction(state, 0, { type: "adjustLife", seat: 1, delta: -1 });
  assert.equal(allowed.ok, true);
});

test("an instant can respond to a sorcery on the stack", () => {
  const defs = {
    "Giada, Font of Hope": commander,
    Island: island,
    Mountain: mountain,
    Divination: hymn,
    Shock: shock,
  };
  let state = startedCustom(
    defs,
    [
      { name: "Giada, Font of Hope", count: 1 },
      { name: "Divination", count: 1 },
      { name: "Shock", count: 1 },
      { name: "Island", count: 70 },
      { name: "Mountain", count: 27 },
    ],
    "Giada, Font of Hope",
  );
  const active = state.active;
  const other = active === 0 ? 1 : 0;
  state = passUntilPhase(state, "main1", active);
  for (let i = 0; i < 3; i++) state = putOnBattlefield(state, active, "Island");
  for (const islandCard of state.players[active].battlefield.filter((c) => c.name === "Island" && !c.tapped)) {
    const tapped = applyAction(state, active, { type: "tapForMana", cardId: islandCard.id });
    assert.equal(tapped.ok, true);
    if (tapped.ok) state = tapped.state;
  }
  const sorcery = findNamed(state, active, "Divination");
  assert.ok(sorcery);
  if (!state.players[active].hand.some((c) => c.id === sorcery!.id)) {
    const moved = applyAction(state, 0, { type: "moveCard", cardId: sorcery!.id, to: "hand", toSeat: active });
    assert.equal(moved.ok, true);
    if (moved.ok) state = moved.state;
  }
  const inHand = state.players[active].hand.find((c) => c.name === "Divination");
  assert.ok(inHand);
  const cast = applyAction(state, active, { type: "cast", cardId: inHand!.id, from: "hand" });
  assert.equal(cast.ok, true);
  if (!cast.ok) throw new Error("cast failed");
  state = cast.state;
  assert.equal(state.stack.length, 1);
  const passed = applyAction(state, active, { type: "pass" });
  assert.equal(passed.ok, true);
  if (passed.ok) state = passed.state;
  assert.equal(state.priority, other);
  const otherSorcery = findNamed(state, other, "Divination");
  if (otherSorcery && !state.players[other].hand.some((c) => c.id === otherSorcery.id)) {
    const moved = applyAction(state, 0, { type: "moveCard", cardId: otherSorcery.id, to: "hand", toSeat: other });
    if (moved.ok) state = moved.state;
  }
  const illegalCard = state.players[other].hand.find((c) => c.name === "Divination");
  if (illegalCard) {
    const illegal = applyAction(state, other, { type: "cast", cardId: illegalCard.id, from: "hand" });
    assert.equal(illegal.ok, false);
  }
  let shockCard = state.players[other].hand.find((c) => c.name === "Shock");
  if (!shockCard) {
    const found = findNamed(state, other, "Shock");
    assert.ok(found);
    const moved = applyAction(state, 0, { type: "moveCard", cardId: found!.id, to: "hand", toSeat: other });
    if (moved.ok) state = moved.state;
    shockCard = state.players[other].hand.find((c) => c.name === "Shock");
  }
  state = putOnBattlefield(state, other, "Mountain");
  const mountainCard = state.players[other].battlefield.find((c) => c.name === "Mountain" && !c.tapped);
  assert.ok(mountainCard);
  const mana = applyAction(state, other, { type: "tapForMana", cardId: mountainCard!.id });
  assert.equal(mana.ok, true);
  if (mana.ok) state = mana.state;
  const untargeted = applyAction(state, other, { type: "cast", cardId: shockCard!.id, from: "hand" });
  assert.equal(untargeted.ok, false);
  const response = applyAction(state, other, { type: "cast", cardId: shockCard!.id, from: "hand", targets: [{ kind: "player", seat: active }] });
  assert.equal(response.ok, true);
  if (response.ok) state = response.state;
  assert.equal(state.stack.length, 2);
  assert.equal(state.stack[1].card.name, "Shock");
});

test("a ground creature cannot block a flyer, but reach can", () => {
  const defs = {
    "Giada, Font of Hope": commander,
    "Glory Seeker": soldier,
    "Wind Drake": flyer,
    "Giant Spider": spider,
    Plains: plains,
  };
  let state = startedCustom(
    defs,
    [
      { name: "Giada, Font of Hope", count: 1 },
      { name: "Glory Seeker", count: 1 },
      { name: "Wind Drake", count: 1 },
      { name: "Giant Spider", count: 1 },
      { name: "Plains", count: 96 },
    ],
    "Giada, Font of Hope",
  );
  const attackerSeat = state.active;
  const defenderSeat = attackerSeat === 0 ? 1 : 0;
  state = putOnBattlefield(state, attackerSeat, "Wind Drake");
  state = putOnBattlefield(state, defenderSeat, "Glory Seeker");
  state = putOnBattlefield(state, defenderSeat, "Giant Spider");
  const nextTurn = attackerSeat;
  state = passUntilPhase(state, "attackers", nextTurn);
  if (state.active !== attackerSeat || state.phase !== "attackers") {
    state = passUntilPhase(state, "cleanup");
    state = passUntilPhase(state, "attackers", attackerSeat);
  }
  const drake = state.players[attackerSeat].battlefield.find((c) => c.name === "Wind Drake");
  assert.ok(drake);
  drake!.summoningSick = false;
  const declared = applyAction(state, attackerSeat, {
    type: "declareAttackers",
    attacks: [{ cardId: drake!.id, defender: defenderSeat }],
  });
  assert.equal(declared.ok, true);
  if (!declared.ok) throw new Error("declare attackers failed");
  state = declared.state;
  for (let i = 0; i < 6 && state.phase !== "blockers"; i++) {
    const passed = applyAction(state, state.priority, { type: "pass" });
    if (passed.ok) state = passed.state;
  }
  assert.equal(state.phase, "blockers");
  const soldierCard = state.players[defenderSeat].battlefield.find((c) => c.name === "Glory Seeker")!;
  const spiderCard = state.players[defenderSeat].battlefield.find((c) => c.name === "Giant Spider")!;
  const illegal = applyAction(state, defenderSeat, {
    type: "declareBlockers",
    blocks: [{ cardId: soldierCard.id, attackerId: drake!.id }],
  });
  assert.equal(illegal.ok, false);
  if (!illegal.ok) assert.match(illegal.reason, /flying/i);
  const legal = applyAction(state, defenderSeat, {
    type: "declareBlockers",
    blocks: [{ cardId: spiderCard.id, attackerId: drake!.id }],
  });
  assert.equal(legal.ok, true);
});

test("a land that says it enters tapped comes in tapped and cannot be tapped for mana", () => {
  const guildgate: CardDef = {
    name: "Boros Guildgate",
    mana_cost: "",
    cmc: 0,
    type_line: "Land — Gate",
    oracle_text: "This land enters tapped.\n{T}: Add {R} or {W}.",
    colors: [],
    color_identity: ["R", "W"],
    power: null,
    toughness: null,
    loyalty: null,
    keywords: [],
    produced_mana: ["R", "W"],
    layout: "normal",
    card_faces: null,
  };
  let state = startedCustom(
    { "Giada, Font of Hope": commander, Plains: plains, "Boros Guildgate": guildgate },
    [
      { name: "Giada, Font of Hope", count: 1 },
      { name: "Boros Guildgate", count: 1 },
      { name: "Plains", count: 98 },
    ],
    "Giada, Font of Hope",
  );
  const active = state.active;
  state = passUntilPhase(state, "main1", active);
  const gate = findNamed(state, active, "Boros Guildgate");
  assert.ok(gate);
  if (!state.players[active].hand.some((c) => c.id === gate!.id)) {
    const moved = applyAction(state, 0, { type: "moveCard", cardId: gate!.id, to: "hand", toSeat: active });
    assert.equal(moved.ok, true);
    if (moved.ok) state = moved.state;
  }
  const inHand = state.players[active].hand.find((c) => c.name === "Boros Guildgate");
  assert.ok(inHand);
  const played = applyAction(state, active, { type: "playLand", cardId: inHand!.id });
  assert.equal(played.ok, true);
  if (played.ok) state = played.state;
  const entered = state.players[active].battlefield.find((c) => c.name === "Boros Guildgate");
  assert.equal(entered?.tapped, true);
  const tapped = applyAction(state, active, { type: "tapForMana", cardId: entered!.id, color: "R" });
  assert.equal(tapped.ok, false);
});

test("a check land enters untapped only when its condition is met", () => {
  const checkLand: CardDef = {
    name: "Rootbound Crag",
    mana_cost: "",
    cmc: 0,
    type_line: "Land",
    oracle_text: "This land enters tapped unless you control a Mountain or a Forest.\n{T}: Add {R} or {G}.",
    colors: [],
    color_identity: ["R", "G"],
    power: null,
    toughness: null,
    loyalty: null,
    keywords: [],
    produced_mana: ["R", "G"],
    layout: "normal",
    card_faces: null,
  };
  const mountain: CardDef = {
    name: "Mountain",
    mana_cost: "",
    cmc: 0,
    type_line: "Basic Land — Mountain",
    oracle_text: "{T}: Add {R}.",
    colors: [],
    color_identity: ["R"],
    power: null,
    toughness: null,
    loyalty: null,
    keywords: [],
    produced_mana: ["R"],
    layout: "normal",
    card_faces: null,
  };
  let state = startedCustom(
    { "Giada, Font of Hope": commander, Plains: plains, Mountain: mountain, "Rootbound Crag": checkLand },
    [
      { name: "Giada, Font of Hope", count: 1 },
      { name: "Rootbound Crag", count: 1 },
      { name: "Mountain", count: 1 },
      { name: "Plains", count: 97 },
    ],
    "Giada, Font of Hope",
  );
  const active = state.active;
  state = passUntilPhase(state, "main1", active);
  const crag = findNamed(state, active, "Rootbound Crag")!;
  if (!state.players[active].hand.some((c) => c.id === crag.id)) {
    const moved = applyAction(state, 0, { type: "moveCard", cardId: crag.id, to: "hand", toSeat: active });
    if (moved.ok) state = moved.state;
  }
  const playedTapped = applyAction(state, active, { type: "playLand", cardId: state.players[active].hand.find((c) => c.name === "Rootbound Crag")!.id });
  assert.equal(playedTapped.ok, true);
  if (playedTapped.ok) state = playedTapped.state;
  assert.equal(state.players[active].battlefield.find((c) => c.name === "Rootbound Crag")?.tapped, true);
});

test("Evolving Wilds searches a basic land onto the battlefield tapped", () => {
  const wilds: CardDef = {
    name: "Evolving Wilds",
    mana_cost: "",
    cmc: 0,
    type_line: "Land",
    oracle_text: "{T}, Sacrifice this land: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.",
    colors: [],
    color_identity: [],
    power: null,
    toughness: null,
    loyalty: null,
    keywords: [],
    produced_mana: [],
    layout: "normal",
    card_faces: null,
  };
  let state = startedCustom(
    { "Giada, Font of Hope": commander, Plains: plains, "Evolving Wilds": wilds },
    [
      { name: "Giada, Font of Hope", count: 1 },
      { name: "Evolving Wilds", count: 1 },
      { name: "Plains", count: 98 },
    ],
    "Giada, Font of Hope",
  );
  const active = state.active;
  state = passUntilPhase(state, "main1", active);
  state = putOnBattlefield(state, active, "Evolving Wilds");
  const fetch = state.players[active].battlefield.find((c) => c.name === "Evolving Wilds")!;
  const activated = applyAction(state, active, { type: "activate", cardId: fetch.id, abilityId: "act-0" });
  assert.equal(activated.ok, true);
  if (activated.ok) state = activated.state;
  assert.ok(state.pendingSearch);
  const basic = state.players[active].library.find((c) => c.name === "Plains");
  assert.ok(basic);
  const searched = applyAction(state, active, { type: "chooseSearch", cardIds: [basic!.id] });
  assert.equal(searched.ok, true);
  if (searched.ok) state = searched.state;
  const found = state.players[active].battlefield.find((c) => c.name === "Plains" && c.id === basic!.id);
  assert.ok(found);
  assert.equal(found?.tapped, true);
  assert.equal(state.players[active].graveyard.some((c) => c.name === "Evolving Wilds"), true);
});

test("Nature's Lore can find a Forest card and put it onto the battlefield", () => {
  const lore: CardDef = {
    name: "Nature's Lore",
    mana_cost: "{1}{G}",
    cmc: 2,
    type_line: "Sorcery",
    oracle_text: "Search your library for a Forest card, put that card onto the battlefield, then shuffle.",
    colors: ["G"],
    color_identity: ["G"],
    power: null,
    toughness: null,
    loyalty: null,
    keywords: [],
    produced_mana: [],
    layout: "normal",
    card_faces: null,
  };
  const forest: CardDef = {
    name: "Forest",
    mana_cost: "",
    cmc: 0,
    type_line: "Basic Land — Forest",
    oracle_text: "{T}: Add {G}.",
    colors: [],
    color_identity: ["G"],
    power: null,
    toughness: null,
    loyalty: null,
    keywords: [],
    produced_mana: ["G"],
    layout: "normal",
    card_faces: null,
  };
  let state = startedCustom(
    { "Giada, Font of Hope": commander, Plains: plains, Forest: forest, "Nature's Lore": lore },
    [
      { name: "Giada, Font of Hope", count: 1 },
      { name: "Nature's Lore", count: 1 },
      { name: "Forest", count: 10 },
      { name: "Plains", count: 88 },
    ],
    "Giada, Font of Hope",
  );
  const active = state.active;
  state = passUntilPhase(state, "main1", active);
  const spell = findNamed(state, active, "Nature's Lore")!;
  if (!state.players[active].hand.some((c) => c.id === spell.id)) {
    const moved = applyAction(state, 0, { type: "moveCard", cardId: spell.id, to: "hand", toSeat: active });
    if (moved.ok) state = moved.state;
  }
  state = putOnBattlefield(state, active, "Forest");
  state = putOnBattlefield(state, active, "Plains");
  for (const land of state.players[active].battlefield.filter((c) => (c.name === "Forest" || c.name === "Plains") && !c.tapped).slice(0, 2)) {
    const tapped = applyAction(state, active, { type: "tapForMana", cardId: land.id });
    assert.equal(tapped.ok, true);
    if (tapped.ok) state = tapped.state;
  }
  const cast = applyAction(state, active, { type: "cast", cardId: state.players[active].hand.find((c) => c.name === "Nature's Lore")!.id, from: "hand" });
  assert.equal(cast.ok, true);
  if (cast.ok) state = cast.state;
  for (let i = 0; i < 4 && state.stack.length; i++) {
    const passed = applyAction(state, state.priority, { type: "pass" });
    if (passed.ok) state = passed.state;
  }
  assert.ok(state.pendingSearch);
  const forestCard = state.players[active].library.find((c) => c.name === "Forest");
  assert.ok(forestCard);
  const searched = applyAction(state, active, { type: "chooseSearch", cardIds: [forestCard!.id] });
  assert.equal(searched.ok, true);
  if (searched.ok) state = searched.state;
  assert.equal(state.players[active].battlefield.some((c) => c.id === forestCard!.id), true);
});

test("+1/+1 counters stay after cleanup and proliferate adds another", () => {
  let state = started(2);
  state = putOnBattlefield(state, 0, "Glory Seeker");
  const creature = state.players[0].battlefield.find((c) => c.name === "Glory Seeker")!;
  const added = applyAction(state, 0, { type: "addCounter", cardId: creature.id, counter: "+1/+1", amount: 2 });
  assert.equal(added.ok, true);
  if (added.ok) state = added.state;
  const afterAdd = state.players[0].battlefield.find((c) => c.name === "Glory Seeker")!;
  assert.equal(afterAdd.counters["+1/+1"], 2);
  state = passUntilPhase(state, "upkeep");
  const afterCleanup = state.players[0].battlefield.find((c) => c.name === "Glory Seeker");
  assert.ok(afterCleanup);
  assert.equal(afterCleanup!.counters["+1/+1"], 2);
  const denied = applyAction(state, 1, { type: "addCounter", cardId: afterCleanup!.id, counter: "+1/+1", amount: 1 });
  assert.equal(denied.ok, false);
  const proliferated = applyAction(state, state.priority, {
    type: "proliferate",
    cardIds: [afterCleanup!.id],
    seats: [],
  });
  assert.equal(proliferated.ok, true);
  if (proliferated.ok) state = proliferated.state;
  assert.equal(state.players[0].battlefield.find((c) => c.name === "Glory Seeker")!.counters["+1/+1"], 3);
});
