"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Action, CardDef, Color, Phase, PublicCard, PublicPlayer, PublicState, Seat, SpellTarget } from "@/lib/types";
import { PHASE_LABEL } from "@/lib/types";
import { canBlockAttacker } from "@/lib/mana";
import { parseOracle } from "@/lib/oracle";

const TURN_STEPS: Array<{ id: string; label: string; phases: Phase[] }> = [
  { id: "untap", label: "Untap", phases: ["untap"] },
  { id: "upkeep", label: "Upkeep", phases: ["upkeep"] },
  { id: "draw", label: "Draw", phases: ["draw"] },
  { id: "main1", label: "Main 1", phases: ["main1"] },
  { id: "combat", label: "Combat", phases: ["beginCombat", "attackers", "blockers", "firstStrike", "damage", "endCombat"] },
  { id: "main2", label: "Main 2", phases: ["main2"] },
  { id: "end", label: "End", phases: ["end", "cleanup"] },
];

function isLandCard(card: PublicCard): boolean {
  return !!card.def?.type_line.includes("Land");
}

function isCreatureCard(card: PublicCard): boolean {
  return !!card.def?.type_line.includes("Creature");
}

function battlefieldRows(cards: PublicCard[]) {
  const commanders = cards.filter((card) => card.isCommander);
  const lands = cards.filter((card) => !card.isCommander && isLandCard(card));
  const creatures = cards.filter((card) => !card.isCommander && !isLandCard(card) && isCreatureCard(card));
  const others = cards.filter((card) => !card.isCommander && !isLandCard(card) && !isCreatureCard(card));
  return { commanders, creatures, others, lands };
}

function reorderWithinBattlefield(all: PublicCard[], nextGroupIds: string[]): string[] {
  const group = new Set(nextGroupIds);
  const queue = [...nextGroupIds];
  return all.map((card) => (group.has(card.id) ? queue.shift()! : card.id));
}

function moveCardBefore(ids: string[], fromId: string, toId: string): string[] | null {
  const from = ids.indexOf(fromId);
  const to = ids.indexOf(toId);
  if (from < 0 || to < 0 || from === to) return null;
  const next = ids.filter((id) => id !== fromId);
  const insertAt = next.indexOf(toId);
  next.splice(from < to ? insertAt + 1 : insertAt, 0, fromId);
  return next;
}

function isInstantSpeed(card: PublicCard): boolean {
  const text = `${card.def?.type_line ?? ""} ${card.def?.oracle_text ?? ""} ${(card.def?.keywords ?? []).join(" ")}`;
  return /\bInstant\b/.test(card.def?.type_line ?? "") || /\bFlash\b/.test(text);
}

function sorceryWindow(state: PublicState, you: Seat): boolean {
  return state.active === you && (state.phase === "main1" || state.phase === "main2") && state.stack.length === 0;
}

function landPlayReason(state: PublicState, you: Seat, me: PublicPlayer): string | null {
  if (state.priority !== you) return `Waiting for ${state.players[state.priority]?.name ?? "another player"}.`;
  if (state.active !== you) return "You can play a land only on your turn.";
  if (state.phase !== "main1" && state.phase !== "main2") return "You can play a land only during a main phase.";
  if (state.stack.length) return "You can play a land only while the stack is empty.";
  if (me.landsPlayed >= 1 + me.extraLandDrops) return "You already played a land this turn.";
  return null;
}

function castReason(state: PublicState, you: Seat, card: PublicCard): string | null {
  if (state.priority !== you) return `Waiting for ${state.players[state.priority]?.name ?? "another player"}.`;
  if (isLandCard(card)) return "Play lands with Play land, not Cast.";
  if (!isInstantSpeed(card) && !sorceryWindow(state, you)) {
    return `${card.name} can be cast only on your turn in a main phase while the stack is empty.`;
  }
  return null;
}

function drawReason(state: PublicState, you: Seat): string | null {
  if (state.status !== "playing") return "The game has not started.";
  if (state.priority !== you) return `Waiting for ${state.players[state.priority]?.name ?? "another player"}.`;
  return "The draw step already draws from this library. Use Draw from library only when a card says to draw.";
}

function phaseHelp(state: PublicState, you: Seat): string {
  const active = state.players[state.active]?.name ?? "the active player";
  const yours = state.active === you;
  if (state.phase === "upkeep") {
    return yours
      ? "Untap already happened: your permanents untapped automatically. This is upkeep. Pass when you are done."
      : `${active}'s upkeep. Untap already happened automatically. Pass if you have nothing to do.`;
  }
  if (state.phase === "draw") {
    return yours
      ? "Draw step. You already drew a card from your library. Pass to go to Main 1."
      : `${active} already drew a card from their library. Pass if you have nothing to do.`;
  }
  if (state.stack.length) {
    const top = state.stack[state.stack.length - 1];
    return `${top.card.name} is on the stack. If you have priority, you may cast an instant or a card with flash in response, or Pass. The spell resolves only after every player passes.`;
  }
  if (state.phase === "main1" || state.phase === "main2") {
    return yours
      ? "Main phase. Play a land or cast a spell from your hand, then Pass."
      : `${active}'s main phase. You can cast instants, then Pass.`;
  }
  if (state.phase === "attackers") {
    return yours
      ? "Declare attackers first. Choose who to attack, or leave every creature on Do not attack, then click Confirm attackers. After that, Pass."
      : `${active} is declaring attackers.`;
  }
  if (state.phase === "blockers") {
    return "Declare blockers if you were attacked. A creature with flying can be blocked only by a creature with flying or reach. Then Pass.";
  }
  return `${PHASE_LABEL[state.phase]}. When every player passes, the game moves to the next step.`;
}

type Prefab = { id: string; name: string; set: string; commanders: Array<{ name: string; image?: string | null }> };

function cardImageSrc(card: { name: string; def: CardDef | null }, face: "front" | "back" = "front") {
  if (face === "back" && card.def?.image_png_back) return card.def.image_png_back;
  if (face === "front" && card.def?.image_png) return card.def.image_png;
  const params = new URLSearchParams({ name: card.name });
  if (face === "back") params.set("face", "back");
  return `/api/cards/image?${params.toString()}`;
}

async function api(path: string, init?: RequestInit) {
  const res = await fetch(path, init);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // HTTP pages on a public IP are not a secure context, so fall back below.
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.left = "-9999px";
  document.body.appendChild(area);
  area.select();
  area.setSelectionRange(0, text.length);
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } finally {
    document.body.removeChild(area);
  }
  return copied;
}

export function TableApp({ code }: { code: string }) {
  const [token, setToken] = useState<string | null>(null);
  const [state, setState] = useState<PublicState | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [prefabs, setPrefabs] = useState<Prefab[]>([]);
  const [paste, setPaste] = useState("");
  const [commander, setCommander] = useState("");
  const [selected, setSelected] = useState<PublicCard | null>(null);
  const [attackPick, setAttackPick] = useState<Record<string, Seat>>({});
  const [blockPick, setBlockPick] = useState<Record<string, string>>({});
  const [proliferateCards, setProliferateCards] = useState<string[]>([]);
  const [proliferateSeats, setProliferateSeats] = useState<number[]>([]);
  const [joinName, setJoinName] = useState("");
  const [bottomPick, setBottomPick] = useState<string[]>([]);
  const [targetPick, setTargetPick] = useState<Record<string, string>>({});
  const [scryBottom, setScryBottom] = useState<string[]>([]);
  const [searchPick, setSearchPick] = useState<string[]>([]);
  const [lookQuery, setLookQuery] = useState("");
  const [lookLandsOnly, setLookLandsOnly] = useState(false);
  const [lookCount, setLookCount] = useState(1);
  const [surveilGrave, setSurveilGrave] = useState<string[]>([]);
  const [tokenName, setTokenName] = useState("Soldier");
  const [tokenPower, setTokenPower] = useState("1");
  const [tokenToughness, setTokenToughness] = useState("1");
  const [counterName, setCounterName] = useState("loyalty");
  const versionRef = useRef(0);

  const you = state?.you ?? null;
  const me = you !== null ? state?.players[you] : null;

  const applyState = useCallback((data: PublicState) => {
    if ((data.version ?? 0) < versionRef.current) return;
    versionRef.current = data.version ?? versionRef.current;
    setState(data);
  }, [versionRef]);

  const refresh = useCallback(async (seatToken: string | null) => {
    const data = await api(`/api/rooms/${code}?token=${seatToken ?? ""}`);
    applyState(data);
  }, [code, applyState]);

  useEffect(() => {
    const stored = localStorage.getItem(`ct-token-${code}`);
    const name = localStorage.getItem("ct-name") || "";
    setJoinName(name);
    setToken(stored);
    api("/api/prefabs").then((d) => setPrefabs(d.prefabs)).catch(() => undefined);
    if (stored) refresh(stored).catch((err) => setError(err.message));
  }, [code, refresh]);

  useEffect(() => {
    if (!token) return;
    const id = setInterval(() => {
      refresh(token).catch(() => undefined);
    }, 300);
    return () => clearInterval(id);
  }, [token, refresh]);

  async function join() {
    setError("");
    try {
      const data = await api(`/api/rooms/${code}/join`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: joinName || "Player", token }),
      });
      localStorage.setItem(`ct-token-${code}`, data.token);
      setToken(data.token);
      applyState(data.state);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not join");
    }
  }

  async function act(action: Action) {
    if (!token) return;
    setError("");
    setNotice("");
    try {
      const data = await api(`/api/rooms/${code}/action`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, action }),
      });
      applyState(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Illegal action");
    }
  }

  async function submitPrefab(prefabId: string, commanderName?: string) {
    if (!token) return;
    setError("");
    try {
      const data = await api(`/api/rooms/${code}/deck`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, prefabId, commanders: commanderName ? [commanderName] : undefined }),
      });
      applyState(data);
      setNotice(commanderName ? `Prefab deck loaded with ${commanderName}.` : "Prefab deck loaded.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load prefab");
    }
  }

  async function submitPaste() {
    if (!token) return;
    setError("");
    try {
      const data = await api(`/api/rooms/${code}/deck`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, paste, commanders: commander ? [commander] : [], deckName: "Custom deck" }),
      });
      applyState(data);
      setNotice("Custom deck loaded.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load deck");
    }
  }

  const opponents = useMemo(() => state?.players.filter((p) => p.seat !== you) ?? [], [state, you]);
  const link = typeof window !== "undefined" ? `${window.location.origin}/room/${code}` : `/room/${code}`;

  async function copyRoomLink() {
    setError("");
    const copied = await copyText(link);
    if (copied) setNotice("Room link copied.");
    else setError("Could not copy automatically. Select the link and copy it.");
  }

  if (!token || state?.you === null) {
    return (
      <main className="home">
        <section className="panel">
          <h1>Join {code}</h1>
          <input value={joinName} onChange={(e) => setJoinName(e.target.value)} placeholder="Your name" />
          <button className="primary" onClick={join}>Join table</button>
          {error ? <p className="error">{error}</p> : null}
        </section>
      </main>
    );
  }

  if (!state || !me) return <main className="home"><p>Loading table…</p></main>;

  if (state.status === "lobby") {
    return (
      <main className="lobby">
        <header>
          <div>
            <p className="eyebrow">Room {code}</p>
            <h1>{state.maxPlayers}-player Commander</h1>
            <p>Share this link: <code>{link}</code></p>
          </div>
          <button onClick={() => void copyRoomLink()}>Copy link</button>
        </header>
        {notice ? <p className="ok">{notice}</p> : null}
        {error ? <p className="error">{error}</p> : null}
        <section className="seats">
          {Array.from({ length: state.maxPlayers }).map((_, seat) => {
            const p = state.players[seat];
            return (
              <article key={seat} className="seat">
                <h3>Seat {seat + 1}</h3>
                {p ? (
                  <>
                    <p>{p.name}{p.seat === state.hostSeat ? " · host" : ""}{p.ai ? " · AI" : ""}</p>
                    <p>{p.deckSubmitted ? p.deckName : "Choosing a deck"}</p>
                  </>
                ) : (
                  <p>Waiting for a player</p>
                )}
              </article>
            );
          })}
        </section>
        <section className="decks">
          <h2>Your deck</h2>
          <p>Paste a 100-card Commander list, or pick a real precon. The table checks count, singleton, and color identity.</p>
          <div className="prefab-grid">
            {prefabs.map((p) => (
              p.commanders.length > 1 ? (
                <article key={p.id} className="prefab prefab-multi">
                  <strong>{p.name}</strong>
                  <span>Choose a commander</span>
                  <small>{p.set}</small>
                  <div className="prefab-choices">
                    {p.commanders.map((c) => (
                      <button key={c.name} type="button" className="prefab-choice" onClick={() => submitPrefab(p.id, c.name)}>
                        <img src={c.image || `/api/cards/image?name=${encodeURIComponent(c.name)}`} alt={c.name} />
                        <span>{c.name}</span>
                      </button>
                    ))}
                  </div>
                </article>
              ) : (
                <button key={p.id} className="prefab" onClick={() => submitPrefab(p.id, p.commanders[0]?.name)}>
                  <span className="prefab-art">
                    {p.commanders.map((c) => (
                      <img
                        key={c.name}
                        src={c.image || `/api/cards/image?name=${encodeURIComponent(c.name)}`}
                        alt={c.name}
                      />
                    ))}
                  </span>
                  <strong>{p.name}</strong>
                  <span>{p.commanders.map((c) => c.name).join(" + ")}</span>
                  <small>{p.set}</small>
                </button>
              )
            ))}
          </div>
          <label>
            Commander name
            <input value={commander} onChange={(e) => setCommander(e.target.value)} placeholder="Giada, Font of Hope" />
          </label>
          <textarea
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
            placeholder={"Commander\n1 Giada, Font of Hope\n\nDeck\n1 Sol Ring\n10 Plains"}
            rows={10}
          />
          <button className="primary" onClick={submitPaste}>Validate and load custom deck</button>
          {me.deckSubmitted ? <p className="ok">Loaded: {me.deckName}</p> : null}
        </section>
        {you === state.hostSeat ? (
          <button className="primary" onClick={() => act({ type: "startGame" })}>Start game</button>
        ) : (
          <p>Waiting for the host to start.</p>
        )}
        {error ? <p className="error">{error}</p> : null}
        {notice ? <p className="ok">{notice}</p> : null}
      </main>
    );
  }

  if (state.status === "mulligan") {
    return (
      <main className="lobby">
        <h1>Opening hands</h1>
        <p>
          London mulligan. {state.startingPlayerCount >= 3
            ? "In a 3- or 4-player game the first mulligan is free."
            : "In a two-player game the first mulligan puts one card on the bottom."}
        </p>
        <p>
          {state.mulliganStage === "bottom"
            ? me.needsBottom > 0
              ? `Put ${me.needsBottom} card(s) on the bottom of your library.`
              : "Waiting for other players to finish their mulligans."
            : me.keptHand || me.mulliganDeclared
              ? "Waiting for the other players to keep or mulligan."
              : "Keep this hand or mulligan."}
        </p>
        <p>Declaring: {state.players[state.mulliganActor]?.name}. Stage: {state.mulliganStage}.</p>
        <div className="hand">
          {me.hand?.map((card) => (
            <CardTile
              key={card.id}
              card={card}
              onClick={() => {
                setSelected(card);
                if (me.needsBottom > 0) {
                  setBottomPick((prev) => prev.includes(card.id) ? prev.filter((id) => id !== card.id) : [...prev, card.id]);
                }
              }}
            />
          ))}
        </div>
        <div className="row">
          <button className="primary" onClick={() => act({ type: "keepHand" })} disabled={me.keptHand || me.mulliganDeclared || state.mulliganStage !== "declare" || state.mulliganActor !== you}>Keep</button>
          <button onClick={() => act({ type: "mulligan" })} disabled={me.keptHand || me.mulliganDeclared || state.mulliganStage !== "declare" || state.mulliganActor !== you}>Mulligan</button>
          {me.needsBottom > 0 ? (
            <button className="primary" onClick={() => act({ type: "bottomCards", cardIds: bottomPick })}>
              Put {me.needsBottom} on bottom
            </button>
          ) : null}
        </div>
        <ul>{state.players.map((p) => <li key={p.seat}>{p.name}: {p.keptHand ? "kept" : p.mulliganDeclared ? "mulligan" : "waiting"}</li>)}</ul>
        {selected ? <CardDetail card={selected} onClose={() => setSelected(null)} /> : null}
        {error ? <p className="error">{error}</p> : null}
      </main>
    );
  }

  const myTurn = state.active === you;
  const hasPriority = state.priority === you;
  const isHost = you === state.hostSeat;
  const activeName = state.players[state.active]?.name ?? "Unknown";
  const priorityName = state.players[state.priority]?.name ?? "Unknown";
  const counterCards = state.players.flatMap((p) => p.battlefield.filter((card) => Object.values(card.counters ?? {}).some((n) => n > 0)));
  const counterPlayers = state.players.filter((p) => !p.lost && (p.poison > 0 || Object.values(p.counters ?? {}).some((n) => n > 0)));

  return (
    <main className={`table seats-${state.players.length}`}>
      <header className="topbar">
        <div>
          <strong>Room {code}</strong>
          <span>Manual table</span>
        </div>
        <div className="row wrap">
          <button className="primary" onClick={() => act({ type: "draw" })}>Draw a card</button>
          <label className="row">
            Look
            <input type="number" min={1} max={20} value={lookCount} onChange={(e) => setLookCount(Math.max(1, Number(e.target.value) || 1))} style={{ width: "3.5rem" }} />
          </label>
          <button onClick={() => act({ type: "scry", count: lookCount })}>Scry</button>
          <button onClick={() => act({ type: "surveil", count: lookCount })}>Surveil</button>
          <button onClick={() => act({ type: "mill", count: lookCount })}>Mill</button>
          <button onClick={() => act({ type: "startSearch" })}>Search library</button>
          <button onClick={() => act({ type: "shuffle" })}>Shuffle</button>
          <button onClick={() => act({ type: "untapAll" })}>Untap all</button>
          <button onClick={() => act({ type: "concede" })}>Concede</button>
        </div>
      </header>
      <section className="turn-banner yours">
        <p className="eyebrow">Manual play</p>
        <h2>You control your own cards</h2>
        <p>Draw, mill, mulligan, scry, surveil, reveal a card from your hand, search your library for a land or any other card, then shuffle. The battlefield is split into commander, creatures, other permanents, and lands below. Drag cards to arrange each row.</p>
      </section>
      {error ? <div className="banner error">{error}</div> : null}
      {state.pendingCommander && state.pendingCommander.seat === you ? (
        <div className="banner">
          Your commander changed zones. Put it into the command zone?
          <button onClick={() => act({ type: "scoopCommander", cardId: state.pendingCommander!.cardId, toCommand: true })}>Command zone</button>
          <button onClick={() => act({ type: "scoopCommander", cardId: state.pendingCommander!.cardId, toCommand: false })}>Leave it</button>
        </div>
      ) : null}
      {state.pendingLegend && state.pendingLegend.seat === you ? (
        <div className="banner">
          Legend rule: choose which permanent to keep.
          {state.pendingLegend.cardIds.map((id) => (
            <button key={id} onClick={() => act({ type: "chooseLegend", keepId: id })}>Keep {id.slice(-4)}</button>
          ))}
        </div>
      ) : null}
      {state.pendingEnter && state.pendingEnter.seat === you ? (
        <div className="banner">
          {state.pendingEnter.kind === "payLife"
            ? `Pay ${state.pendingEnter.life ?? 2} life to have this land enter untapped?`
            : `Reveal a matching card from your hand so this land can enter untapped?`}
          {state.pendingEnter.kind === "payLife" ? (
            <>
              <button className="primary" onClick={() => act({ type: "chooseEnter", payOrReveal: true })}>Pay {state.pendingEnter.life ?? 2} life</button>
              <button onClick={() => act({ type: "chooseEnter", payOrReveal: false })}>Enter tapped</button>
            </>
          ) : (
            <>
              {(me.hand ?? [])
                .filter((card) => (state.pendingEnter?.types ?? []).some((type) => new RegExp(`\\b${type}\\b`, "i").test(`${card.name} ${card.def?.type_line ?? ""}`)))
                .map((card) => (
                  <button key={card.id} className="primary" onClick={() => act({ type: "chooseEnter", payOrReveal: true, revealId: card.id })}>
                    Reveal {card.name}
                  </button>
                ))}
              <button onClick={() => act({ type: "chooseEnter", payOrReveal: false })}>Enter tapped</button>
            </>
          )}
        </div>
      ) : null}
      {state.pendingSurveil && state.pendingSurveil.seat === you ? (
        <div className="banner">
          Surveil: choose which of these cards go to the graveyard. The rest stay on top.
          {(state.surveilCards ?? []).map((card) => (
            <label key={card.id} className="row">
              <input
                type="checkbox"
                checked={surveilGrave.includes(card.id)}
                onChange={() => setSurveilGrave((prev) => (prev.includes(card.id) ? prev.filter((id) => id !== card.id) : [...prev, card.id]))}
              />
              Graveyard {card.name}
            </label>
          ))}
          <button
            className="primary"
            onClick={() => {
              act({ type: "chooseSurveil", graveyardIds: surveilGrave });
              setSurveilGrave([]);
            }}
          >
            Finish surveil
          </button>
        </div>
      ) : null}
      {state.pendingScry && state.pendingScry.seat === you ? (
        <div className="banner">
          Scry: choose which of these cards go to the bottom. The rest stay on top.
          {(state.scryCards ?? []).map((card) => (
            <label key={card.id} className="row">
              <input
                type="checkbox"
                checked={scryBottom.includes(card.id)}
                onChange={() => setScryBottom((prev) => (prev.includes(card.id) ? prev.filter((id) => id !== card.id) : [...prev, card.id]))}
              />
              Bottom {card.name}
            </label>
          ))}
          <button
            className="primary"
            onClick={() => {
              act({ type: "chooseScry", bottomIds: scryBottom });
              setScryBottom([]);
            }}
          >
            Finish scry
          </button>
        </div>
      ) : null}
      {state.pendingSearch && state.pendingSearch.seat === you ? (
        <div className="banner search-banner">
          <strong>{state.pendingSearch.prompt}</strong>
          <p>Choose up to {state.pendingSearch.max}. You may also fail to find.</p>
          <div className="search-grid">
            {(state.searchCards ?? []).map((card) => (
              <div
                key={card.id}
                className={`search-card ${searchPick.includes(card.id) ? "on" : ""}`}
                onClick={() =>
                  setSearchPick((prev) => {
                    if (prev.includes(card.id)) return prev.filter((id) => id !== card.id);
                    if (prev.length >= state.pendingSearch!.max) return prev;
                    return [...prev, card.id];
                  })
                }
              >
                <CardTile card={card} onClick={() => undefined} />
                <span>{card.name}</span>
              </div>
            ))}
          </div>
          {(state.searchCards ?? []).length === 0 ? <p>No matching cards are left in your library.</p> : null}
          <div className="row wrap">
            <button
              className="primary"
              onClick={() => {
                act({ type: "chooseSearch", cardIds: searchPick });
                setSearchPick([]);
              }}
            >
              Confirm search
            </button>
            <button
              onClick={() => {
                act({ type: "chooseSearch", cardIds: [] });
                setSearchPick([]);
              }}
            >
              Fail to find
            </button>
          </div>
        </div>
      ) : null}
      {state.pendingLook && state.pendingLook.seat === you ? (
        <div className="banner search-banner">
          <strong>Search your library</strong>
          <p>Find the card you need, move it, then shuffle.</p>
          <input value={lookQuery} onChange={(e) => setLookQuery(e.target.value)} placeholder="Filter by card name, such as Forest" />
          <label className="row">
            <input type="checkbox" checked={lookLandsOnly} onChange={(e) => setLookLandsOnly(e.target.checked)} />
            Lands only
          </label>
          <div className="search-grid">
            {(state.lookCards ?? [])
              .filter((card) => card.name.toLowerCase().includes(lookQuery.trim().toLowerCase()) || (card.def?.type_line ?? "").toLowerCase().includes(lookQuery.trim().toLowerCase()))
              .filter((card) => !lookLandsOnly || (card.def?.type_line ?? "").includes("Land"))
              .map((card) => (
                <div key={card.id} className="search-card">
                  <CardTile card={card} onClick={() => setSelected(card)} />
                  <span>{card.name}</span>
                  <button onClick={() => act({ type: "takeFromLibrary", cardId: card.id, to: "hand" })}>To hand</button>
                  <button onClick={() => act({ type: "takeFromLibrary", cardId: card.id, to: "battlefield" })}>To battlefield</button>
                  <button onClick={() => act({ type: "takeFromLibrary", cardId: card.id, to: "graveyard" })}>To graveyard</button>
                  <button onClick={() => act({ type: "takeFromLibrary", cardId: card.id, to: "exile" })}>To exile</button>
                </div>
              ))}
          </div>
          <button
            className="primary"
            onClick={() => {
              act({ type: "endSearch" });
              setLookQuery("");
            }}
          >
            Done and shuffle
          </button>
        </div>
      ) : null}
      {state.status === "finished" ? (
        <div className="banner ok">{state.winner !== null ? `${state.players[state.winner]?.name} wins.` : "Game over."}</div>
      ) : null}

      <section className="opponents">
        {opponents.map((p) => (
          <PlayerBoard
            key={p.seat}
            player={p}
            state={state}
            you={you!}
            onSelect={setSelected}
            canOverride={false}
            onLife={(delta) => act({ type: "adjustLife", seat: p.seat, delta })}
            onCmd={(key, delta) => act({ type: "adjustCommanderDamage", seat: p.seat, commanderKey: key, delta })}
          />
        ))}
      </section>

      <section className="center">
        <div className="stack">
          <h3>Stack</h3>
          {state.stack.length === 0 ? <p>Empty</p> : state.stack.map((item) => (
            <button key={item.id} className="stack-item" onClick={() => setSelected({ ...item.card, def: item.def })}>
              {item.card.name}
            </button>
          ))}
          {state.stack.length ? (
            <p className="hint">Respond with an instant or flash, or Pass. The top spell resolves after every player passes.</p>
          ) : null}
        </div>
        <div className="log">
          <h3>Log</h3>
          <ol>{state.log.slice(-12).map((entry, i) => <li key={i}>{entry.text}</li>)}</ol>
        </div>
        {isHost ? (
          <div className="manual">
            <h3>Host table tools</h3>
            <p>Only the host can use these, and only when a card’s unique text is not automated.</p>
            <div className="row wrap">
              <button onClick={() => act({ type: "draw" })} disabled={state.priority !== you} title="Use only when a card says to draw">
                Draw from library (card text)
              </button>
              <button onClick={() => act({ type: "shuffle" })}>Shuffle</button>
              <button onClick={() => act({ type: "adjustLife", seat: you!, delta: 1 })}>+1 life</button>
              <button onClick={() => act({ type: "adjustLife", seat: you!, delta: -1 })}>-1 life</button>
              <button onClick={() => act({ type: "adjustPoison", seat: you!, delta: 1 })}>+ poison</button>
              <button onClick={() => act({ type: "setExtraLandDrops", amount: me.extraLandDrops + 1 })}>Extra land drop</button>
              {(["W", "U", "B", "R", "G", "C"] as Color[]).map((c) => (
                <button key={c} onClick={() => act({ type: "addMana", color: c, amount: 1 })}>+{c}</button>
              ))}
            </div>
          </div>
        ) : (
          <div className="manual">
            <h3>Table</h3>
            <p>Legal plays are on your cards. The host handles any remaining unique card text.</p>
          </div>
        )}
        {(hasPriority || isHost) && (counterCards.length > 0 || counterPlayers.length > 0) ? (
          <div className="manual">
            <h3>Proliferate</h3>
            <p>Choose any number of permanents and/or players that already have counters. Each chosen object gets one more of each counter it already has.</p>
            {counterCards.map((card) => (
              <label key={card.id} className="row">
                <input
                  type="checkbox"
                  checked={proliferateCards.includes(card.id)}
                  onChange={() =>
                    setProliferateCards((prev) => (prev.includes(card.id) ? prev.filter((id) => id !== card.id) : [...prev, card.id]))
                  }
                />
                {card.name} ({Object.entries(card.counters ?? {}).filter(([, n]) => n > 0).map(([kind, n]) => `${n} ${kind}`).join(", ")})
              </label>
            ))}
            {counterPlayers.map((p) => (
              <label key={p.seat} className="row">
                <input
                  type="checkbox"
                  checked={proliferateSeats.includes(p.seat)}
                  onChange={() =>
                    setProliferateSeats((prev) => (prev.includes(p.seat) ? prev.filter((seat) => seat !== p.seat) : [...prev, p.seat]))
                  }
                />
                {p.name}
                {p.poison ? ` (${p.poison} poison)` : ""}
              </label>
            ))}
            <button
              className="primary"
              onClick={() => {
                act({ type: "proliferate", cardIds: proliferateCards, seats: proliferateSeats });
                setProliferateCards([]);
                setProliferateSeats([]);
              }}
            >
              Confirm proliferate
            </button>
          </div>
        ) : null}
      </section>

      <section className="you">
        <PlayerBoard
          player={me}
          state={state}
          you={you!}
          self
          canOverride
          onSelect={setSelected}
          onLife={(delta) => act({ type: "adjustLife", seat: me.seat, delta })}
          onCmd={(key, delta) => act({ type: "adjustCommanderDamage", seat: me.seat, commanderKey: key, delta })}
          onTapMana={(card) => act({ type: "tap", cardId: card.id, tapped: !card.tapped })}
          onActivate={(card, abilityId) => act({ type: "activate", cardId: card.id, abilityId })}
          onDraw={() => act({ type: "draw" })}
          onPoison={(delta) => act({ type: "adjustPoison", seat: me.seat, delta })}
          onMana={(color) => act({ type: "addMana", color, amount: 1 })}
          onEmptyMana={() => act({ type: "emptyMana" })}
          onReorder={(zone, cardIds) => act({ type: "reorderZone", zone, cardIds })}
        />
        <div className="hand">
          {me.hand?.map((card) => (
            <div
              key={card.id}
              className="hand-card"
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData("text/plain", card.id);
                event.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                const fromId = event.dataTransfer.getData("text/plain");
                const next = moveCardBefore((me.hand ?? []).map((item) => item.id), fromId, card.id);
                if (!next) return;
                act({ type: "reorderZone", zone: "hand", cardIds: next });
              }}
            >
              <CardTile card={card} onClick={() => setSelected(card)} />
              <div className="row wrap">
                <button onClick={() => act({ type: "moveCard", cardId: card.id, to: "battlefield" })}>Battlefield</button>
                <button onClick={() => act({ type: "moveCard", cardId: card.id, to: "graveyard" })}>Graveyard</button>
                <button onClick={() => act({ type: "moveCard", cardId: card.id, to: "exile" })}>Exile</button>
                <button onClick={() => act({ type: "revealFromHand", cardId: card.id })}>Reveal</button>
                {me.revealed.some((shown) => shown.id === card.id) ? (
                  <button onClick={() => act({ type: "clearReveal", cardId: card.id })}>Hide</button>
                ) : null}
                {parseOracle(card.def).activated.filter((ability) => ability.fromHand).map((ability) => (
                  <button
                    key={ability.id}
                    onClick={() => act({ type: "activate", cardId: card.id, abilityId: ability.id })}
                  >
                    Cycle and search
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="manual">
          <h3>Create a token</h3>
          <div className="row wrap">
            <input value={tokenName} onChange={(e) => setTokenName(e.target.value)} placeholder="Token name" />
            <input value={tokenPower} onChange={(e) => setTokenPower(e.target.value)} placeholder="Power" style={{ width: "4rem" }} />
            <input value={tokenToughness} onChange={(e) => setTokenToughness(e.target.value)} placeholder="Toughness" style={{ width: "4rem" }} />
            <button onClick={() => act({ type: "createToken", name: tokenName, power: tokenPower, toughness: tokenToughness })}>Create token</button>
          </div>
        </div>
        <div className="command-row">
          {me.command.map((card) => (
            <div
              key={card.id}
              className="hand-card"
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData("text/plain", card.id);
                event.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                const fromId = event.dataTransfer.getData("text/plain");
                const next = moveCardBefore(me.command.map((item) => item.id), fromId, card.id);
                if (!next) return;
                act({ type: "reorderZone", zone: "command", cardIds: next });
              }}
            >
              <CardTile card={card} onClick={() => setSelected(card)} />
              <button onClick={() => act({ type: "moveCard", cardId: card.id, to: "battlefield" })}>Put onto battlefield</button>
            </div>
          ))}
        </div>
        {state.phase === "attackers" && myTurn && !state.attackersDeclared ? (
          <div className="combat-box">
            <h3>Declare attackers</h3>
            <p>You attack a player. A creature with flying can still be blocked only by flying or reach.</p>
            {me.battlefield.filter((c) => c.def?.type_line.includes("Creature")).map((card) => (
              <label key={card.id}>
                {card.name}
                <select
                  value={attackPick[card.id] ?? ""}
                  onChange={(e) => setAttackPick({ ...attackPick, [card.id]: Number(e.target.value) })}
                >
                  <option value="">Do not attack</option>
                  {opponents.filter((p) => !p.lost).map((p) => (
                    <option key={p.seat} value={p.seat}>Attack {p.name}</option>
                  ))}
                </select>
              </label>
            ))}
            <button
              className="primary"
              onClick={() =>
                act({
                  type: "declareAttackers",
                  attacks: Object.entries(attackPick)
                    .filter(([, defender]) => defender !== undefined && String(defender) !== "")
                    .map(([cardId, defender]) => ({ cardId, defender })),
                })
              }
            >
              Confirm attackers
            </button>
          </div>
        ) : null}
        {state.phase === "blockers" && state.blockersNeeded.includes(you!) && !state.blockersDone.includes(you!) ? (
          <div className="combat-box">
            <h3>Declare blockers</h3>
            <p>A creature without flying or reach cannot block a creature with flying.</p>
            {me.battlefield.filter((c) => c.def?.type_line.includes("Creature") && !c.tapped).map((card) => {
              const attackers = state.players[state.active].battlefield.filter((a) => a.attacking === you);
              const legal = attackers.filter((a) => !canBlockAttacker(card.def, a.def));
              return (
                <label key={card.id}>
                  {card.name}
                  <select
                    value={blockPick[card.id] ?? ""}
                    onChange={(e) => setBlockPick({ ...blockPick, [card.id]: e.target.value })}
                    disabled={!legal.length}
                  >
                    <option value="">{legal.length ? "Do not block" : "Cannot legally block"}</option>
                    {legal.map((a) => (
                      <option key={a.id} value={a.id}>Block {a.name}</option>
                    ))}
                  </select>
                  {!legal.length && attackers.length ? (
                    <small className="illegal">{canBlockAttacker(card.def, attackers[0].def) ?? "No legal block."}</small>
                  ) : null}
                </label>
              );
            })}
            <button
              className="primary"
              onClick={() =>
                act({
                  type: "declareBlockers",
                  blocks: Object.entries(blockPick)
                    .filter(([, attackerId]) => attackerId)
                    .map(([cardId, attackerId]) => ({ cardId, attackerId })),
                })
              }
            >
              Confirm blockers
            </button>
          </div>
        ) : null}
      </section>

      {selected ? (
        <CardDetail
          card={selected}
          onClose={() => setSelected(null)}
          onMove={selected.owner === you || selected.controller === you ? (to) => act({ type: "moveCard", cardId: selected.id, to }) : undefined}
          onCounter={selected.owner === you || selected.controller === you ? (counter, amount) => act({ type: "addCounter", cardId: selected.id, counter, amount }) : undefined}
          onTap={selected.owner === you || selected.controller === you ? () => act({ type: "tap", cardId: selected.id, tapped: !selected.tapped }) : undefined}
          onTop={selected.owner === you || selected.controller === you ? () => act({ type: "putOnTop", cardId: selected.id }) : undefined}
          onTransform={selected.owner === you || selected.controller === you ? () => act({ type: "transform", cardId: selected.id }) : undefined}
          counterName={counterName}
          onCounterName={setCounterName}
        />
      ) : null}
    </main>
  );
}

function PlayerBoard({
  player,
  state,
  you,
  self,
  canOverride,
  onSelect,
  onLife,
  onCmd,
  onTapMana,
  onActivate,
  onDraw,
  onPoison,
  onMana,
  onEmptyMana,
  onReorder,
}: {
  player: PublicPlayer;
  state: PublicState;
  you: Seat;
  self?: boolean;
  canOverride?: boolean;
  onSelect: (card: PublicCard) => void;
  onLife: (delta: number) => void;
  onCmd: (key: string, delta: number) => void;
  onTapMana?: (card: PublicCard, color?: Color) => void;
  onActivate?: (card: PublicCard, abilityId: string) => void;
  onDraw?: () => void;
  onPoison?: (delta: number) => void;
  onMana?: (color: Color) => void;
  onEmptyMana?: () => void;
  onReorder?: (zone: "hand" | "battlefield" | "graveyard" | "exile" | "command", cardIds: string[]) => void;
}) {
  return (
    <article className={`board ${player.lost ? "lost" : ""} ${self ? "self" : ""} ${state.active === player.seat ? "active-turn" : ""}`}>
      <header>
        <h3>{player.name}{player.seat === you ? " (you)" : ""}{state.active === player.seat ? " · active turn" : ""}</h3>
        <div className="life">
          {canOverride ? <button onClick={() => onLife(-1)}>-</button> : null}
          <strong>{player.life}</strong>
          {canOverride ? <button onClick={() => onLife(1)}>+</button> : null}
        </div>
      </header>
      <div className="deck-stack">
        <div className="deck-stack-cards" aria-hidden="true">
          <span /><span /><span />
        </div>
        <strong>Library</strong>
        <span>{player.libraryCount} cards</span>
        <small>{self ? "Draw from this library when you choose." : "This player draws from this library."}</small>
        {self ? (
          <button onClick={() => onDraw?.()} disabled={!onDraw}>
            Draw a card
          </button>
        ) : null}
      </div>
      <p>Hand {player.handCount} · Poison {player.poison} · GY {player.graveyard.length} · Exile {player.exile.length}</p>
      {self ? (
        <div className="row wrap">
          <button onClick={() => onPoison?.(-1)}>- poison</button>
          <button onClick={() => onPoison?.(1)}>+ poison</button>
          {(["W", "U", "B", "R", "G", "C"] as Color[]).map((c) => (
            <button key={c} onClick={() => onMana?.(c)}>+{c}</button>
          ))}
          <button onClick={() => onEmptyMana?.()}>Empty mana</button>
        </div>
      ) : null}
      {player.revealed?.length ? (
        <div className="zones">
          <Zone title="Revealed from hand" cards={player.revealed} onSelect={onSelect} />
        </div>
      ) : null}
      <p className="mana">
        Mana W{player.mana.W} U{player.mana.U} B{player.mana.B} R{player.mana.R} G{player.mana.G} C{player.mana.C}
      </p>
      <div className="cmd-dmg">
        {state.players.flatMap((owner) =>
          owner.command.concat(owner.battlefield.filter((c) => c.isCommander)).filter((c, i, arr) => arr.findIndex((x) => x.commanderKey === c.commanderKey) === i).map((c) => (
            <span key={`${player.seat}-${c.commanderKey}`}>
              {c.name}: {player.commanderDamage[c.commanderKey ?? ""] ?? 0}
              {canOverride ? <button onClick={() => onCmd(c.commanderKey!, -1)}>-</button> : null}
              {canOverride ? <button onClick={() => onCmd(c.commanderKey!, 1)}>+</button> : null}
            </span>
          )),
        )}
      </div>
      <div className="zones">
        <Zone title="Command zone" cards={player.command} onSelect={onSelect} onReorder={self && onReorder ? (cardIds) => onReorder("command", cardIds) : undefined} />
        <div className="battlefield-rows">
          {(() => {
            const rows = battlefieldRows(player.battlefield);
            const reorderRow = self && onReorder
              ? (cardIds: string[]) => onReorder("battlefield", reorderWithinBattlefield(player.battlefield, cardIds))
              : undefined;
            return (
              <>
                <Zone title="Commander" cards={rows.commanders} onSelect={onSelect} onTapMana={self ? onTapMana : undefined} onActivate={self ? onActivate : undefined} onReorder={reorderRow} empty="No commander on the battlefield" />
                <Zone title="Creatures" cards={rows.creatures} onSelect={onSelect} onTapMana={self ? onTapMana : undefined} onActivate={self ? onActivate : undefined} onReorder={reorderRow} empty="No creatures" />
                <Zone title="Artifacts, enchantments, and planeswalkers" cards={rows.others} onSelect={onSelect} onTapMana={self ? onTapMana : undefined} onActivate={self ? onActivate : undefined} onReorder={reorderRow} empty="None" />
                <Zone title="Lands" cards={rows.lands} onSelect={onSelect} onTapMana={self ? onTapMana : undefined} onActivate={self ? onActivate : undefined} onReorder={reorderRow} empty="No lands" />
              </>
            );
          })()}
        </div>
        <Zone title="Graveyard" cards={player.graveyard} onSelect={onSelect} onReorder={self && onReorder ? (cardIds) => onReorder("graveyard", cardIds) : undefined} />
        <Zone title="Exile" cards={player.exile} onSelect={onSelect} onReorder={self && onReorder ? (cardIds) => onReorder("exile", cardIds) : undefined} />
      </div>
      {player.lost ? <p className="error">{player.lossReason}</p> : null}
    </article>
  );
}

function Zone({
  title,
  cards,
  onSelect,
  onTapMana,
  onActivate,
  onReorder,
  empty,
}: {
  title: string;
  cards: PublicCard[];
  onSelect: (card: PublicCard) => void;
  onTapMana?: (card: PublicCard, color?: Color) => void;
  onActivate?: (card: PublicCard, abilityId: string) => void;
  onReorder?: (cardIds: string[]) => void;
  empty?: string;
}) {
  return (
    <div className="zone">
      <h4>{title}</h4>
      <div className="cards">
        {cards.length === 0 && empty ? <p className="zone-empty">{empty}</p> : null}
        {cards.map((card) => (
          <div
            key={card.id}
            className={`perm ${card.tapped ? "tapped" : ""}`}
            draggable={!!onReorder}
            onDragStart={onReorder ? (event) => {
              event.dataTransfer.setData("text/plain", card.id);
              event.dataTransfer.effectAllowed = "move";
            } : undefined}
            onDragOver={onReorder ? (event) => event.preventDefault() : undefined}
            onDrop={onReorder ? (event) => {
              event.preventDefault();
              const fromId = event.dataTransfer.getData("text/plain");
              const next = moveCardBefore(cards.map((item) => item.id), fromId, card.id);
              if (!next) return;
              onReorder(next);
            } : undefined}
          >
            <CardTile card={card} onClick={() => onSelect(card)} />
            {onTapMana ? (
              <button onClick={() => onTapMana(card)}>{card.tapped ? "Untap" : "Tap"}</button>
            ) : null}
            {onActivate
              ? parseOracle(card.def).activated.filter((ability) => !ability.fromHand).map((ability) => (
                  <button
                    key={ability.id}
                    disabled={ability.tap && card.tapped}
                    title={ability.tap && card.tapped ? `${card.name} is already tapped.` : ability.label}
                    onClick={() => onActivate(card, ability.id)}
                  >
                    Search library
                  </button>
                ))
              : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function ManaTap({ card, onTapMana }: { card: PublicCard; onTapMana: (card: PublicCard, color?: Color) => void }) {
  const produced = (card.def?.produced_mana ?? []).filter((c): c is Color => ["W", "U", "B", "R", "G", "C"].includes(c));
  const text = card.def?.oracle_text ?? "";
  const needsChoice = produced.length > 1 || /any color/i.test(text) || /\{[WUBRG]\} or \{[WUBRG]\}/i.test(text);
  if (!needsChoice) {
    return <button onClick={() => onTapMana(card)}>Tap for mana</button>;
  }
  const colors = produced.length ? produced : (["W", "U", "B", "R", "G"] as Color[]);
  return (
    <div className="row wrap">
      {colors.map((color) => (
        <button key={color} onClick={() => onTapMana(card, color)}>Tap {color}</button>
      ))}
    </div>
  );
}

function parseTarget(value: string): SpellTarget | null {
  if (!value) return null;
  const [kind, id] = value.split(":");
  if (kind === "player") return { kind: "player", seat: Number(id) };
  if (kind === "card") return { kind: "card", cardId: id };
  if (kind === "spell") return { kind: "spell", stackId: id };
  return null;
}

function CastControls({
  card,
  state,
  reason,
  value,
  onChange,
  onCast,
  label = "Cast",
}: {
  card: PublicCard;
  state: PublicState;
  reason: string | null;
  value: string;
  onChange: (value: string) => void;
  onCast: (targets?: SpellTarget[]) => void;
  label?: string;
}) {
  const need = parseOracle(card.def).needsTarget;
  const target = parseTarget(value);
  const blocked = !!reason || (!!need && !target);
  return (
    <div className="cast-controls">
      {need ? (
        <select value={value} onChange={(e) => onChange(e.target.value)} disabled={!!reason}>
          <option value="">Choose a target</option>
          {need === "player" || need === "any"
            ? state.players.filter((p) => !p.lost).map((p) => (
                <option key={`p-${p.seat}`} value={`player:${p.seat}`}>{p.name}</option>
              ))
            : null}
          {need === "creature" || need === "any"
            ? state.players.flatMap((p) =>
                p.battlefield
                  .filter((perm) => need === "any" || perm.def?.type_line.includes("Creature"))
                  .map((perm) => (
                    <option key={perm.id} value={`card:${perm.id}`}>{perm.name}</option>
                  )),
              )
            : null}
          {need === "spell"
            ? state.stack.map((item) => (
                <option key={item.id} value={`spell:${item.id}`}>{item.card.name}</option>
              ))
            : null}
        </select>
      ) : null}
      <button onClick={() => onCast(target ? [target] : [])} disabled={blocked} title={reason ?? (need && !target ? "Choose a target" : label)}>
        {label}
      </button>
    </div>
  );
}

function isCustomToken(card: PublicCard): boolean {
  return card.def?.layout === "token" && !card.def.image_png;
}

function CardTile({ card, onClick }: { card: PublicCard; onClick: () => void }) {
  const [failed, setFailed] = useState(false);
  const textOnly = failed || isCustomToken(card);
  return (
    <button className={`card ${card.tapped ? "tapped" : ""}`} onClick={onClick} title={card.name}>
      {textOnly ? (
        <>
          <strong>{card.name}</strong>
          <span>{card.def?.power && card.def?.toughness ? `${card.def.power}/${card.def.toughness}` : card.def?.mana_cost || "—"}</span>
          <small>{card.def?.type_line}</small>
        </>
      ) : (
        <img src={cardImageSrc(card, card.transformed ? "back" : "front")} alt={card.name} onError={() => setFailed(true)} />
      )}
      {card.attacking !== null ? <small>Attacking seat {card.attacking + 1}</small> : null}
      {Object.entries(card.counters ?? {}).filter(([, n]) => n > 0).map(([kind, n]) => (
        <small key={kind} className="counter-badge">{n} {kind}</small>
      ))}
    </button>
  );
}

function CardDetail({
  card,
  onClose,
  onMove,
  onPT,
  onCounter,
  onTap,
  onTop,
  onTransform,
  counterName,
  onCounterName,
}: {
  card: PublicCard;
  onClose: () => void;
  onMove?: (to: "hand" | "battlefield" | "graveyard" | "exile" | "command" | "library") => void;
  onPT?: (power: number, toughness: number) => void;
  onCounter?: (counter: string, amount: number) => void;
  onTap?: () => void;
  onTop?: () => void;
  onTransform?: () => void;
  counterName?: string;
  onCounterName?: (name: string) => void;
}) {
  const plus = card.counters?.["+1/+1"] ?? 0;
  const minus = card.counters?.["-1/-1"] ?? 0;
  return (
    <aside className="detail">
      <button className="close" onClick={onClose}>Close</button>
      {isCustomToken(card) ? (
        <div className="detail-art token-face">
          <strong>{card.name}</strong>
          <span>{card.def?.power} / {card.def?.toughness}</span>
        </div>
      ) : (
        <img className="detail-art" src={cardImageSrc(card, card.transformed ? "back" : "front")} alt={card.name} />
      )}
      {card.def?.image_png_back ? <img className="detail-art" src={cardImageSrc(card, "back")} alt={`${card.name} back`} /> : null}
      <h2>{card.name}</h2>
      <p>{card.def?.mana_cost} · {card.def?.type_line}</p>
      <p>Color identity: {(card.def?.color_identity ?? []).join("") || "C"}</p>
      {card.def?.power ? <p>{card.def.power}/{card.def.toughness}{plus || minus ? ` · counters +${plus}/-${minus}` : ""}</p> : null}
      {Object.entries(card.counters ?? {}).filter(([, n]) => n > 0).length ? (
        <p>Counters: {Object.entries(card.counters ?? {}).filter(([, n]) => n > 0).map(([kind, n]) => `${n} ${kind}`).join(", ")}</p>
      ) : null}
      <pre>{card.def?.oracle_text || "No oracle text."}</pre>
      <p className="hint">Manual table. Move this card, tap it, and change its counters yourself.</p>
      {onTap ? <button onClick={onTap}>{card.tapped ? "Untap" : "Tap"}</button> : null}
      {onTransform && (card.def?.image_png_back || card.def?.card_faces) ? <button onClick={onTransform}>{card.transformed ? "Show front" : "Transform"}</button> : null}
      {onTop && !isCustomToken(card) ? <button onClick={onTop}>Put on top of library</button> : null}
      {onMove ? (
        <div className="row wrap">
          {(["hand", "battlefield", "graveyard", "exile", "command", "library"] as const).map((z) => (
            <button key={z} onClick={() => onMove(z)}>{z === "graveyard" || z === "exile" ? z[0].toUpperCase() + z.slice(1) : `To ${z}`}</button>
          ))}
        </div>
      ) : null}
      {onCounter ? (
        <div className="row wrap">
          <button onClick={() => onCounter("+1/+1", 1)}>+1/+1 counter</button>
          <button onClick={() => onCounter("+1/+1", -1)}>Remove +1/+1</button>
          <button onClick={() => onCounter("-1/-1", 1)}>-1/-1 counter</button>
          <button onClick={() => onCounter("-1/-1", -1)}>Remove -1/-1</button>
          <button onClick={() => onCounter("loyalty", 1)}>+ loyalty</button>
          <button onClick={() => onCounter("loyalty", -1)}>- loyalty</button>
          <input value={counterName ?? ""} onChange={(e) => onCounterName?.(e.target.value)} placeholder="Counter name" />
          <button onClick={() => onCounter(counterName || "counter", 1)}>Add named counter</button>
          <button onClick={() => onCounter(counterName || "counter", -1)}>Remove named counter</button>
        </div>
      ) : null}
      {onPT ? (
        <div className="row">
          <button onClick={() => onPT(1, 1)}>Until end of turn +1/+1</button>
          <button onClick={() => onPT(-1, -1)}>Until end of turn -1/-1</button>
        </div>
      ) : null}
    </aside>
  );
}
