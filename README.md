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

The engine reads each card's oracle text and enforces Commander setup, turn structure, priority and the stack for casting and responding, one land per turn, mana payment, commander tax, summoning sickness, combat against a chosen opponent, flying and reach, menace, +1/+1 and -1/-1 counters, proliferate, lands and permanents that enter tapped, common enters-the-battlefield triggers, and templated spell effects such as draw, damage, destroy, exile, counter, scry, and library search. Fetch lands and other search abilities open a picker so you can choose a matching card from your library. Zones and loss from 0 life, 21 commander damage, poison, or an empty library are automatic.

When a spell is cast it goes on the stack. Other players may respond with an instant or a card with flash before it resolves. A creature with flying can be blocked only by a creature with flying or reach. Creatures attack players, not other creatures.

Unique card text is shown on the card. Only the host can use the remaining manual table tools. The table does not pretend to automate every card.

## Tests

```bash
npm test
```
