"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function HomePage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [maxPlayers, setMaxPlayers] = useState<2 | 3 | 4>(4);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function createRoom(vsAi = false) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name || "Player 1", maxPlayers: vsAi ? 3 : maxPlayers, vsAi }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not create room.");
      localStorage.setItem(`ct-token-${data.code}`, data.token);
      localStorage.setItem("ct-name", name || "Player 1");
      router.push(`/room/${data.code}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create room.");
    } finally {
      setBusy(false);
    }
  }

  async function joinRoom() {
    setBusy(true);
    setError("");
    try {
      const room = code.trim().toUpperCase();
      const existing = localStorage.getItem(`ct-token-${room}`);
      const res = await fetch(`/api/rooms/${room}/join`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name || "Player", token: existing }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not join room.");
      localStorage.setItem(`ct-token-${room}`, data.token);
      localStorage.setItem("ct-name", name || "Player");
      router.push(`/room/${room}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not join room.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="home">
      <section className="hero">
        <p className="eyebrow">Remote Magic: The Gathering</p>
        <h1>Commander Table</h1>
        <p className="lede">
          Play a real Commander game with friends in different places. Two, three, or four players share one room,
          bring a 100-card deck or a real precon, and sit at the same table.
        </p>
      </section>
      <section className="panel">
        <label>
          Your name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Tyler" />
        </label>
        <fieldset>
          <legend>Players</legend>
          <div className="row">
            {[2, 3, 4].map((n) => (
              <button
                key={n}
                type="button"
                className={maxPlayers === n ? "chip on" : "chip"}
                onClick={() => setMaxPlayers(n as 2 | 3 | 4)}
              >
                {n === 2 ? "1v1" : n === 3 ? "1v1v1" : "1v1v1v1"}
              </button>
            ))}
          </div>
        </fieldset>
        <button className="primary" disabled={busy} onClick={() => createRoom(false)}>
          Create room
        </button>
        <button disabled={busy} onClick={() => createRoom(true)}>
          Play vs 2 AI
        </button>
        <div className="join">
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="Room code"
            maxLength={8}
          />
          <button disabled={busy || code.trim().length < 4} onClick={joinRoom}>
            Join
          </button>
        </div>
        {error ? <p className="error">{error}</p> : null}
      </section>
      <section className="notes">
        <h2>What this table does</h2>
        <p>
          Cards are real Magic cards from Scryfall: names, mana costs, types, oracle text, color identity, and
          power/toughness. The engine enforces turn order, priority, the stack, lands, mana payment, commander tax,
          summoning sickness, combat, and Commander loss conditions. Unique card text stays visible so you can resolve
          it by hand.
        </p>
      </section>
    </main>
  );
}
