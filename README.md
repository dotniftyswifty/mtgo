# MTGO

A remote Magic: The Gathering Commander table for 2, 3, or 4 players.

Players in different places join with a room code or shareable link, load a real 100-card Commander deck or a real precon, and play on one shared table.

## Play

```bash
npm install
npm run dev
```

Open it as `http://localhost:3000` or as `http://<this-machine-ip>:3000`. Next.js only hydrates the page when that host is allowed, so the config permits localhost, every address on this machine, and any extra hosts in `ALLOWED_DEV_ORIGINS` (comma-separated hostnames or IPs, no scheme or port required).

On a VPS, after pulling a change:

```bash
git pull origin main
npm install
npm run dev
```

If the public hostname is not bound on the machine, start with that host allowed:

```bash
ALLOWED_DEV_ORIGINS=your.public.host npm run dev
```

Create a room, choose 2, 3, or 4 players, then share the room link. Each player submits a deck, the host starts, and everyone keeps or mulligans.

## Cards

Card names, mana costs, types, oracle text, color identity, power/toughness, and card pictures come from Scryfall. The table shows the printed card PNG, including each precon commander's card on the deck picker.

Prefab choices are official Commander preconstructed decks, including Counter Blitz (FINAL FANTASY X). Players can also paste their own 100-card list. Current Commander banned cards are rejected.

## Rules

The table is manual. There is no pass button and no automatic turn. Opening hands use keep or mulligan, including putting cards on the bottom. Each player can draw, mill, scry, surveil, reveal a card from hand, search the library for a land or another card and shuffle afterward, move cards between zones, put a card on top of the library, tap or untap, create tokens, transform a double-faced card, and add or change counters. Fetch lands and ramp spells can also open a picker of matching library cards, then shuffle. Drag your own cards to arrange them in hand, on the battlefield, and in your other zones. The battlefield is split into rows: commander, creatures, other permanents, and lands along the bottom.

## Tests

```bash
npm test
```
