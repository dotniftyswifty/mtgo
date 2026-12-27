import test from "node:test";
import assert from "node:assert/strict";
import { applyAction, createLobby, addPlayer, loadDeckIntoPlayer } from "../src/lib/engine";
import { publicState } from "../src/lib/view";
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
    const kept = applyAction(state, state.mulliganActor, { type: "keepHand" });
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

test("after mulligans the table stays manual and does not draw automatically", () => {
  const state = started(2);
  assert.equal(state.status, "playing");
  assert.equal(state.players[0].hand.length, 7);
  assert.equal(state.players[1].hand.length, 7);
});

test("a player can drag cards into a personal order", () => {
  let state = started(2);
  const hand = state.players[0].hand.map((card) => card.id);
  const reversed = [...hand].reverse();
  const ordered = applyAction(state, 0, { type: "reorderZone", zone: "hand", cardIds: reversed });
  assert.equal(ordered.ok, true);
  if (ordered.ok) state = ordered.state;
  assert.deepEqual(state.players[0].hand.map((card) => card.id), reversed);
  const denied = applyAction(state, 1, { type: "reorderZone", zone: "hand", cardIds: reversed });
  assert.equal(denied.ok, false);
});

test("a player can draw, move a card, and change counters without passing", () => {
  let state = started(2);
  const before = state.players[1].hand.length;
  const drawn = applyAction(state, 1, { type: "draw" });
  assert.equal(drawn.ok, true);
  if (drawn.ok) state = drawn.state;
  assert.equal(state.players[1].hand.length, before + 1);
  const card = state.players[1].hand[0];
  const moved = applyAction(state, 1, { type: "moveCard", cardId: card.id, to: "battlefield" });
  assert.equal(moved.ok, true);
  if (moved.ok) state = moved.state;
  const countered = applyAction(state, 1, { type: "addCounter", cardId: card.id, counter: "+1/+1", amount: 2 });
  assert.equal(countered.ok, true);
  if (countered.ok) state = countered.state;
  assert.equal(state.players[1].battlefield.find((c) => c.id === card.id)?.counters["+1/+1"], 2);
  const grave = applyAction(state, 1, { type: "moveCard", cardId: card.id, to: "graveyard" });
  assert.equal(grave.ok, true);
});

test("searching the library can take a card and then shuffles", () => {
  let state = started(2);
  const opened = applyAction(state, 0, { type: "startSearch" });
  assert.equal(opened.ok, true);
  if (opened.ok) state = opened.state;
  const target = state.players[0].library.find((c) => c.name === "Plains") ?? state.players[0].library[0];
  const taken = applyAction(state, 0, { type: "takeFromLibrary", cardId: target.id, to: "hand" });
  assert.equal(taken.ok, true);
  if (taken.ok) state = taken.state;
  assert.equal(state.players[0].hand.some((c) => c.id === target.id), true);
  const done = applyAction(state, 0, { type: "endSearch" });
  assert.equal(done.ok, true);
  if (done.ok) state = done.state;
  assert.equal(state.pendingLook, null);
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
  assert.equal(state.players[first].keptHand, false);
  assert.equal(state.status, "mulligan");
  const secondMull = applyAction(state, first, { type: "mulligan" });
  assert.equal(secondMull.ok, true);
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
    const kept = applyAction(state, state.mulliganActor, { type: "keepHand" });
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
  const moved = applyAction(state, seat, { type: "moveCard", cardId: card!.id, to: "battlefield", toSeat: seat });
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

test("a player can change only their own life", () => {
  const state = started(2);
  const denied = applyAction(state, 1, { type: "adjustLife", seat: 0, delta: -1 });
  assert.equal(denied.ok, false);
  const allowed = applyAction(state, 1, { type: "adjustLife", seat: 1, delta: -1 });
  assert.equal(allowed.ok, true);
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
  state.phase = "main1";
  state.priority = active;
  state.stack = [];
  const crag = findNamed(state, active, "Rootbound Crag")!;
  if (!state.players[active].hand.some((c) => c.id === crag.id)) {
    const moved = applyAction(state, active, { type: "moveCard", cardId: crag.id, to: "hand", toSeat: active });
    assert.equal(moved.ok, true);
    if (moved.ok) state = moved.state;
    state.phase = "main1";
    state.priority = active;
  }
  const playedTapped = applyAction(state, active, { type: "playLand", cardId: state.players[active].hand.find((c) => c.name === "Rootbound Crag")!.id });
  assert.equal(playedTapped.ok, true, playedTapped.ok ? "" : playedTapped.reason);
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
  state.phase = "main1";
  state.priority = active;
  state.stack = [];
  const spell = findNamed(state, active, "Nature's Lore")!;
  if (!state.players[active].hand.some((c) => c.id === spell.id)) {
    const moved = applyAction(state, active, { type: "moveCard", cardId: spell.id, to: "hand", toSeat: active });
    assert.equal(moved.ok, true);
    if (moved.ok) state = moved.state;
    state.phase = "main1";
    state.priority = active;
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

test("mill moves the top library cards to the graveyard", () => {
  let state = started(2);
  const top = state.players[0].library[0];
  const milled = applyAction(state, 0, { type: "mill", count: 1 });
  assert.equal(milled.ok, true);
  if (milled.ok) state = milled.state;
  assert.equal(state.players[0].graveyard[0]?.id, top.id);
});

test("reveal shows a hand card to the other player", () => {
  let state = started(2);
  const card = state.players[0].hand[0];
  const revealed = applyAction(state, 0, { type: "revealFromHand", cardId: card.id });
  assert.equal(revealed.ok, true);
  if (revealed.ok) state = revealed.state;
  const view = publicState(state, 1);
  assert.equal(view.players[0].hand, null);
  assert.equal(view.players[0].revealed[0]?.id, card.id);
});

test("surveil can put a looked-at card into the graveyard", () => {
  let state = started(2);
  const top = state.players[0].library[0];
  const looked = applyAction(state, 0, { type: "surveil", count: 1 });
  assert.equal(looked.ok, true);
  if (looked.ok) state = looked.state;
  const finished = applyAction(state, 0, { type: "chooseSurveil", graveyardIds: [top.id] });
  assert.equal(finished.ok, true);
  if (finished.ok) state = finished.state;
  assert.equal(state.players[0].graveyard.some((card) => card.id === top.id), true);
});

test("search can take a land and shuffle afterward", () => {
  let state = started(2);
  const land = state.players[0].library.find((card) => card.name === "Plains");
  assert.ok(land);
  const opened = applyAction(state, 0, { type: "startSearch" });
  assert.equal(opened.ok, true);
  if (opened.ok) state = opened.state;
  const taken = applyAction(state, 0, { type: "takeFromLibrary", cardId: land!.id, to: "hand" });
  assert.equal(taken.ok, true);
  if (taken.ok) state = taken.state;
  const closed = applyAction(state, 0, { type: "endSearch" });
  assert.equal(closed.ok, true);
  if (closed.ok) state = closed.state;
  assert.equal(state.players[0].hand.some((card) => card.id === land!.id), true);
  assert.equal(state.pendingLook, null);
});

test("a player can create a token and put a card on top of the library", () => {
  let state = started(2);
  const created = applyAction(state, 0, { type: "createToken", name: "Soldier", power: "1", toughness: "1" });
  assert.equal(created.ok, true);
  if (created.ok) state = created.state;
  assert.equal(state.players[0].battlefield.some((card) => card.name === "Soldier"), true);
  const handCard = state.players[0].hand[0];
  const topped = applyAction(state, 0, { type: "putOnTop", cardId: handCard.id });
  assert.equal(topped.ok, true);
  if (topped.ok) state = topped.state;
  assert.equal(state.players[0].library[0]?.id, handCard.id);
});
