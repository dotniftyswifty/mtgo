export type Color = "W" | "U" | "B" | "R" | "G" | "C";
export type ZoneName = "library" | "hand" | "battlefield" | "graveyard" | "exile" | "command";
export type Seat = number;

export type Phase =
  | "untap"
  | "upkeep"
  | "draw"
  | "main1"
  | "beginCombat"
  | "attackers"
  | "blockers"
  | "firstStrike"
  | "damage"
  | "endCombat"
  | "main2"
  | "end"
  | "cleanup";

export type CardDef = {
  name: string;
  mana_cost: string;
  cmc: number;
  type_line: string;
  oracle_text: string;
  colors: string[];
  color_identity: string[];
  power: string | null;
  toughness: string | null;
  loyalty: string | null;
  keywords: string[];
  produced_mana: string[];
  layout: string | null;
  image_png?: string | null;
  image_png_back?: string | null;
  card_faces: Array<{
    name: string;
    mana_cost: string;
    type_line: string;
    oracle_text: string;
    colors: string[];
    power: string | null;
    toughness: string | null;
    loyalty: string | null;
    image_png?: string | null;
  }> | null;
  legal_commander?: string;
};

export type CardInst = {
  id: string;
  name: string;
  owner: Seat;
  controller: Seat;
  tapped: boolean;
  summoningSick: boolean;
  damage: number;
  powerMod: number;
  toughnessMod: number;
  counters: Record<string, number>;
  transformed: boolean;
  attacking: Seat | null;
  blocking: string | null;
  isCommander: boolean;
  commanderKey: string | null;
};

export type ManaPool = Record<Color, number>;

export type PlayerState = {
  seat: Seat;
  name: string;
  token: string;
  connected: boolean;
  ai: boolean;
  life: number;
  poison: number;
  counters: Record<string, number>;
  commanderDamage: Record<string, number>;
  mana: ManaPool;
  landsPlayed: number;
  extraLandDrops: number;
  library: CardInst[];
  hand: CardInst[];
  battlefield: CardInst[];
  graveyard: CardInst[];
  exile: CardInst[];
  command: CardInst[];
  commanderCasts: Record<string, number>;
  commanderKeys: string[];
  deckName: string;
  deckSubmitted: boolean;
  keptHand: boolean;
  mulligans: number;
  mulliganDeclared: boolean;
  needsBottom: number;
  revealed: string[];
  lost: boolean;
  lossReason: string | null;
};

export type SpellTarget =
  | { kind: "player"; seat: Seat }
  | { kind: "card"; cardId: string }
  | { kind: "spell"; stackId: string };

export type StackItem = {
  id: string;
  kind: "spell";
  card: CardInst;
  controller: Seat;
  from: "hand" | "command";
  taxPaid: number;
  targets: SpellTarget[];
};

export type PendingEnter = {
  seat: Seat;
  cardId: string;
  kind: "payLife" | "reveal";
  life?: number;
  types?: string[];
};

export type PendingScry = {
  seat: Seat;
  cardIds: string[];
};

export type SearchFilter = {
  basicLand?: boolean;
  land?: boolean;
  landTypes?: string[];
  basicTypes?: string[];
  gate?: boolean;
  anyCard?: boolean;
};

export type PendingSearch = {
  seat: Seat;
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

export type PendingLook = {
  seat: Seat;
};

export type PendingSurveil = {
  seat: Seat;
  cardIds: string[];
};

export type LogEntry = { t: number; text: string };

export type GameState = {
  status: "lobby" | "mulligan" | "playing" | "finished";
  maxPlayers: 2 | 3 | 4;
  hostSeat: Seat;
  players: PlayerState[];
  active: Seat;
  turn: number;
  phase: Phase;
  stack: StackItem[];
  priority: Seat;
  consecutivePasses: number;
  attackersDeclared: boolean;
  blockersNeeded: Seat[];
  blockersDone: Seat[];
  firstStrikeDone: boolean;
  log: LogEntry[];
  winner: Seat | null;
  firstPlayer: Seat;
  started: boolean;
  startingPlayerCount: 2 | 3 | 4;
  mulliganActor: Seat;
  mulliganStage: "declare" | "bottom";
  pendingCommander: { seat: Seat; cardId: string } | null;
  pendingLegend: { seat: Seat; cardIds: string[] } | null;
  pendingEnter: PendingEnter | null;
  pendingScry: PendingScry | null;
  pendingSearch: PendingSearch | null;
  pendingLook: PendingLook | null;
  pendingSurveil: PendingSurveil | null;
  drawn: boolean;
  defs: Record<string, CardDef>;
};

export type RoomRecord = {
  code: string;
  version: number;
  state: GameState;
};

export type PublicCard = CardInst & { def: CardDef | null };

export type PublicPlayer = Omit<PlayerState, "token" | "library" | "hand" | "battlefield" | "graveyard" | "exile" | "command" | "revealed"> & {
  libraryCount: number;
  handCount: number;
  hand: PublicCard[] | null;
  revealed: PublicCard[];
  library: PublicCard[] | null;
  battlefield: PublicCard[];
  graveyard: PublicCard[];
  exile: PublicCard[];
  command: PublicCard[];
};

export type PublicState = Omit<GameState, "players" | "stack" | "defs"> & {
  you: Seat | null;
  players: PublicPlayer[];
  stack: Array<StackItem & { def: CardDef | null }>;
  scryCards: PublicCard[] | null;
  searchCards: PublicCard[] | null;
  lookCards: PublicCard[] | null;
  surveilCards: PublicCard[] | null;
  catalogHint: string;
  version: number;
};

export type Action =
  | { type: "submitDeck"; commanderNames: string[]; cards: Array<{ name: string; count: number }>; deckName: string }
  | { type: "startGame" }
  | { type: "keepHand" }
  | { type: "mulligan" }
  | { type: "bottomCards"; cardIds: string[] }
  | { type: "chooseLegend"; keepId: string }
  | { type: "pass" }
  | { type: "playLand"; cardId: string }
  | { type: "tapForMana"; cardId: string; color?: Color }
  | { type: "cast"; cardId: string; from: "hand" | "command"; x?: number; targets?: SpellTarget[] }
  | { type: "declareAttackers"; attacks: Array<{ cardId: string; defender: Seat }> }
  | { type: "declareBlockers"; blocks: Array<{ cardId: string; attackerId: string }> }
  | { type: "adjustLife"; seat: Seat; delta: number }
  | { type: "setLife"; seat: Seat; life: number }
  | { type: "adjustPoison"; seat: Seat; delta: number }
  | { type: "adjustCommanderDamage"; seat: Seat; commanderKey: string; delta: number }
  | { type: "moveCard"; cardId: string; to: ZoneName; toSeat?: Seat }
  | { type: "draw"; count?: number }
  | { type: "shuffle" }
  | { type: "tap"; cardId: string; tapped: boolean }
  | { type: "addMana"; color: Color; amount: number }
  | { type: "emptyMana" }
  | { type: "setExtraLandDrops"; amount: number }
  | { type: "modifyPT"; cardId: string; power: number; toughness: number }
  | { type: "addCounter"; cardId?: string; seat?: Seat; counter: string; amount: number }
  | { type: "proliferate"; cardIds: string[]; seats: Seat[] }
  | { type: "chooseEnter"; payOrReveal: boolean; revealId?: string }
  | { type: "chooseScry"; bottomIds: string[] }
  | { type: "chooseSearch"; cardIds: string[]; destinations?: Array<"battlefield" | "hand"> }
  | { type: "activate"; cardId: string; abilityId: string }
  | { type: "scry"; count?: number }
  | { type: "startSearch" }
  | { type: "takeFromLibrary"; cardId: string; to: "hand" | "battlefield" | "graveyard" | "exile" }
  | { type: "endSearch" }
  | { type: "mill"; count?: number; seat?: Seat }
  | { type: "surveil"; count?: number }
  | { type: "chooseSurveil"; graveyardIds: string[] }
  | { type: "revealFromHand"; cardId: string }
  | { type: "clearReveal"; cardId: string }
  | { type: "createToken"; name: string; power: string; toughness: string }
  | { type: "transform"; cardId: string }
  | { type: "putOnTop"; cardId: string }
  | { type: "untapAll" }
  | { type: "reorderZone"; zone: "hand" | "battlefield" | "graveyard" | "exile" | "command"; cardIds: string[] }
  | { type: "concede" }
  | { type: "scoopCommander"; cardId: string; toCommand: boolean };

export type ActionResult = { ok: true; state: GameState } | { ok: false; reason: string };

export const PHASES: Phase[] = [
  "untap",
  "upkeep",
  "draw",
  "main1",
  "beginCombat",
  "attackers",
  "blockers",
  "firstStrike",
  "damage",
  "endCombat",
  "main2",
  "end",
  "cleanup",
];

export const PHASE_LABEL: Record<Phase, string> = {
  untap: "Untap",
  upkeep: "Upkeep",
  draw: "Draw",
  main1: "Main 1",
  beginCombat: "Begin combat",
  attackers: "Declare attackers",
  blockers: "Declare blockers",
  firstStrike: "First-strike damage",
  damage: "Combat damage",
  endCombat: "End combat",
  main2: "Main 2",
  end: "End step",
  cleanup: "Cleanup",
};

export const BASIC_LANDS = new Set([
  "Plains",
  "Island",
  "Swamp",
  "Mountain",
  "Forest",
  "Wastes",
  "Snow-Covered Plains",
  "Snow-Covered Island",
  "Snow-Covered Swamp",
  "Snow-Covered Mountain",
  "Snow-Covered Forest",
  "Snow-Covered Wastes",
]);
