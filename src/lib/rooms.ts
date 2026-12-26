import { randomBytes } from "node:crypto";
import { sql } from "./db";
import { addPlayer, applyAction, createLobby, loadDeckIntoPlayer } from "./engine";
import { type DeckEntry } from "./deck";
import { publicState, seatFromToken } from "./view";
import type { Action, GameState, PublicState } from "./types";
import prefabs from "../data/prefabs.json";
import { resolveCardImages } from "./scryfall";
import { advanceAi } from "./ai";
import { validateDeck } from "./deck";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function newCode(): string {
  const bytes = randomBytes(6);
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

function newToken(): string {
  return randomBytes(18).toString("hex");
}

type RoomRow = { code: string; version: number; state: GameState };

async function readRoom(code: string): Promise<RoomRow | null> {
  const rows = await sql<RoomRow>("select code, version, state from rooms where code = $1", [code.toUpperCase()]);
  return rows[0] ?? null;
}

async function writeRoom(code: string, version: number, state: GameState): Promise<boolean> {
  const rows = await sql<{ code: string }>(
    "update rooms set state = $1::jsonb, version = version + 1, updated_at = now() where code = $2 and version = $3 returning code",
    [JSON.stringify(state), code, version],
  );
  return rows.length > 0;
}

const AI_PREFABS = [
  { id: "heavenly-inferno_CMD", commander: undefined as string | undefined },
  { id: "devour-for-power_CMD", commander: undefined as string | undefined },
  { id: "the-fantastic-four_MSC", commander: "The Thing" },
];

async function loadPrefabOntoSeat(state: GameState, seat: number, prefabId: string, commander?: string): Promise<GameState> {
  const prefab = prefabs.find((p) => p.id === prefabId);
  if (!prefab) throw new Error("Unknown prefab deck.");
  const options = prefab.commanders.map((c) => c.name);
  const commanders = commander && options.includes(commander) ? [commander] : options.slice(0, 1);
  const counts = new Map<string, number>();
  for (const entry of [...prefab.commanders, ...prefab.main]) {
    counts.set(entry.name, (counts.get(entry.name) ?? 0) + entry.count);
  }
  const cards = [...counts.entries()].map(([name, count]) => ({ name, count }));
  const validation = await validateDeck({ commanders, cards });
  if (!validation.ok) throw new Error(validation.errors.join(" "));
  const loaded = loadDeckIntoPlayer(
    state,
    seat,
    commanders[0] ? `${prefab.name} (${commanders[0]})` : prefab.name,
    validation.commanders,
    validation.cards,
    validation.defs,
  );
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded.state;
}

async function fillAiDecks(state: GameState): Promise<GameState> {
  let next = state;
  for (const player of next.players) {
    if (!player.ai || player.deckSubmitted) continue;
    const choice = AI_PREFABS[player.seat % AI_PREFABS.length];
    next = await loadPrefabOntoSeat(next, player.seat, choice.id, choice.commander);
  }
  return next;
}

export async function createRoom(
  name: string,
  maxPlayers: 2 | 3 | 4,
  vsAi = false,
): Promise<{ code: string; token: string; state: PublicState }> {
  const token = newToken();
  const host = name.trim().slice(0, 32) || "Player 1";
  const seats = vsAi ? 3 : maxPlayers;
  for (let i = 0; i < 8; i++) {
    const code = newCode();
    let state = createLobby(seats, host, token);
    if (vsAi) {
      const first = addPlayer(state, "AI Gideon", newToken(), true);
      if (!first.ok) throw new Error(first.reason);
      const second = addPlayer(first.state, "AI Chandra", newToken(), true);
      if (!second.ok) throw new Error(second.reason);
      state = second.state;
    }
    try {
      await sql("insert into rooms (code, version, state) values ($1, 1, $2::jsonb)", [code, JSON.stringify(state)]);
      return { code, token, state: publicState(state, 0, 1) };
    } catch {
      // Code collision; try another.
    }
  }
  throw new Error("Could not allocate a room code.");
}

export async function joinRoom(
  code: string,
  name: string,
  existingToken?: string | null,
): Promise<{ token: string; state: PublicState }> {
  const room = await readRoom(code);
  if (!room) throw Object.assign(new Error("No room with that code."), { status: 404 });
  if (existingToken) {
    const seat = seatFromToken(room.state, existingToken);
    if (seat !== null) {
      room.state.players[seat].connected = true;
      await writeRoom(room.code, room.version, room.state);
      const refreshed = await readRoom(code);
      return { token: existingToken, state: publicState(room.state, seat, refreshed?.version ?? room.version + 1) };
    }
  }
  const token = newToken();
  const result = addPlayer(room.state, name.trim().slice(0, 32) || `Player ${room.state.players.length + 1}`, token);
  if (!result.ok) throw Object.assign(new Error(result.reason), { status: 400 });
  const wrote = await writeRoom(room.code, room.version, result.state);
  if (!wrote) return joinRoom(code, name, existingToken);
  const seat = seatFromToken(result.state, token)!;
  const refreshed = await readRoom(code);
  return { token, state: publicState(result.state, seat, refreshed?.version ?? room.version + 1) };
}

export async function getRoom(code: string, token: string | null): Promise<PublicState> {
  const room = await readRoom(code);
  if (!room) throw Object.assign(new Error("No room with that code."), { status: 404 });
  const advanced = advanceAi(room.state);
  if (advanced !== room.state) {
    const wrote = await writeRoom(room.code, room.version, advanced);
    if (wrote) {
      const refreshed = await readRoom(code);
      return publicState(advanced, seatFromToken(advanced, token), refreshed?.version ?? room.version + 1);
    }
  }
  return publicState(room.state, seatFromToken(room.state, token), room.version);
}

export async function submitDeck(
  code: string,
  token: string,
  payload: { deckName: string; commanders?: string[]; cards?: DeckEntry[]; paste?: string; prefabId?: string },
): Promise<PublicState> {
  const room = await readRoom(code);
  if (!room) throw Object.assign(new Error("No room with that code."), { status: 404 });
  const seat = seatFromToken(room.state, token);
  if (seat === null) throw Object.assign(new Error("Join the room before submitting a deck."), { status: 403 });

  let commanders = payload.commanders ?? [];
  let cards = payload.cards ?? [];
  let deckName = payload.deckName || "Custom deck";

  if (payload.prefabId) {
    const prefab = prefabs.find((p) => p.id === payload.prefabId);
    if (!prefab) throw Object.assign(new Error("Unknown prefab deck."), { status: 400 });
    const options = prefab.commanders.map((c) => c.name);
    const requested = (payload.commanders ?? []).filter((name) => options.includes(name));
    if (options.length > 1 && requested.length !== 1) {
      throw Object.assign(new Error(`Choose one commander for ${prefab.name}: ${options.join(", ")}.`), { status: 400 });
    }
    commanders = requested.length ? requested : options.slice(0, 1);
    const counts = new Map<string, number>();
    for (const entry of [...prefab.commanders, ...prefab.main]) {
      counts.set(entry.name, (counts.get(entry.name) ?? 0) + entry.count);
    }
    cards = [...counts.entries()].map(([name, count]) => ({ name, count }));
    deckName = commanders[0] ? `${prefab.name} (${commanders[0]})` : prefab.name;
  } else if (payload.paste) {
    const { parseDecklist } = await import("./deck");
    const parsed = parseDecklist(payload.paste);
    cards = parsed.cards;
    if (parsed.commanders.length) commanders = parsed.commanders;
  }

  const validation = await validateDeck({ commanders, cards });
  if (!validation.ok) {
    throw Object.assign(new Error(validation.errors.join(" ")), { status: 400, details: validation });
  }
  const loaded = loadDeckIntoPlayer(room.state, seat, deckName, validation.commanders, validation.cards, validation.defs);
  if (!loaded.ok) throw Object.assign(new Error(loaded.reason), { status: 400 });
  const withAi = await fillAiDecks(loaded.state);
  const wrote = await writeRoom(room.code, room.version, withAi);
  if (!wrote) return submitDeck(code, token, payload);
  const refreshed = await readRoom(code);
  return publicState(withAi, seat, refreshed?.version ?? room.version + 1);
}

export async function act(code: string, token: string, action: Action): Promise<PublicState> {
  const room = await readRoom(code);
  if (!room) throw Object.assign(new Error("No room with that code."), { status: 404 });
  const seat = seatFromToken(room.state, token);
  if (seat === null) throw Object.assign(new Error("You are not seated in this room."), { status: 403 });
  let current = room.state;
  if (action.type === "startGame") current = await fillAiDecks(current);
  const result = applyAction(current, seat, action);
  if (!result.ok) throw Object.assign(new Error(result.reason), { status: 400 });
  const advanced = advanceAi(result.state);
  const wrote = await writeRoom(room.code, room.version, advanced);
  if (!wrote) return act(code, token, action);
  const refreshed = await readRoom(code);
  return publicState(advanced, seat, refreshed?.version ?? room.version + 1);
}

export async function listPrefabs() {
  const commanderNames = [...new Set(prefabs.flatMap((p) => p.commanders.map((c) => c.name)))];
  const images = await resolveCardImages(commanderNames);
  return prefabs.map((p) => ({
    id: p.id,
    name: p.name,
    set: p.set,
    releaseDate: p.releaseDate,
    commanders: p.commanders.map((c) => ({
      ...c,
      image: images.get(c.name) ?? `/api/cards/image?name=${encodeURIComponent(c.name)}`,
    })),
    source: p.source,
  }));
}
