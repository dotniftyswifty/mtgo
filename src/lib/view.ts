import type { CardDef, CardInst, GameState, PublicCard, PublicPlayer, PublicState, Seat } from "./types";

function pubCard(card: CardInst, defs: Record<string, CardDef>): PublicCard {
  return { ...card, def: defs[card.name] ?? defs[card.name.split(" // ")[0]] ?? null };
}

export function publicState(state: GameState, seat: Seat | null, version = 0): PublicState {
  const players: PublicPlayer[] = state.players.map((p) => {
    const self = seat === p.seat;
    return {
      seat: p.seat,
      name: p.name,
      connected: p.connected,
      ai: Boolean(p.ai),
      life: p.life,
      poison: p.poison,
      counters: p.counters ?? {},
      commanderDamage: p.commanderDamage,
      mana: p.mana,
      landsPlayed: p.landsPlayed,
      extraLandDrops: p.extraLandDrops,
      libraryCount: p.library.length,
      handCount: p.hand.length,
      hand: self ? p.hand.map((c) => pubCard(c, state.defs)) : null,
      revealed: p.hand.filter((c) => (p.revealed ?? []).includes(c.id)).map((c) => pubCard(c, state.defs)),
      library: null,
      battlefield: p.battlefield.map((c) => pubCard(c, state.defs)),
      graveyard: p.graveyard.map((c) => pubCard(c, state.defs)),
      exile: p.exile.map((c) => pubCard(c, state.defs)),
      command: p.command.map((c) => pubCard(c, state.defs)),
      commanderCasts: p.commanderCasts,
      commanderKeys: p.commanderKeys,
      deckName: p.deckName,
      deckSubmitted: p.deckSubmitted,
      keptHand: p.keptHand,
      mulligans: p.mulligans,
      mulliganDeclared: p.mulliganDeclared,
      needsBottom: p.needsBottom,
      lost: p.lost,
      lossReason: p.lossReason,
    };
  });
  const { players: _p, stack, defs: _d, ...rest } = state;
  const scryCards =
    seat !== null && state.pendingScry?.seat === seat
      ? state.pendingScry.cardIds
          .map((id) => state.players[seat].library.find((card) => card.id === id))
          .filter((card): card is NonNullable<typeof card> => !!card)
          .map((card) => pubCard(card, state.defs))
      : null;
  const searchCards =
    seat !== null && state.pendingSearch?.seat === seat
      ? state.players[seat].library
          .filter((card) => {
            const def = state.defs[card.name] ?? state.defs[card.name.split(" // ")[0]] ?? null;
            const filter = state.pendingSearch!.filter ?? { basicLand: true };
            const type = `${def?.type_line ?? ""}`;
            if (filter.anyCard) return true;
            if (filter.basicLand) {
              if (!(/\bBasic\b/.test(type) && /\bLand\b/.test(type))) return false;
              if (filter.basicTypes?.length) return filter.basicTypes.some((basic) => new RegExp(`\\b${basic}\\b`).test(type));
              return true;
            }
            if (filter.landTypes?.length) return filter.landTypes.some((landType) => new RegExp(`\\b${landType}\\b`).test(type));
            if (filter.gate && /\bGate\b/.test(type)) return true;
            if (filter.land) return /\bLand\b/.test(type);
            return false;
          })
          .map((card) => pubCard(card, state.defs))
      : null;
  const lookCards =
    seat !== null && state.pendingLook?.seat === seat
      ? state.players[seat].library.map((card) => pubCard(card, state.defs))
      : null;
  const surveilCards =
    seat !== null && state.pendingSurveil?.seat === seat
      ? state.pendingSurveil.cardIds
          .map((id) => state.players[seat].library.find((card) => card.id === id))
          .filter((card): card is NonNullable<typeof card> => !!card)
          .map((card) => pubCard(card, state.defs))
      : null;
  return {
    ...rest,
    you: seat,
    players,
    stack: stack.map((item) => ({ ...item, def: state.defs[item.card.name] ?? null })),
    scryCards,
    searchCards,
    lookCards,
    surveilCards,
    catalogHint: "Card names, mana costs, types, oracle text, color identity, and power/toughness come from Scryfall.",
    version,
  };
}

export function seatFromToken(state: GameState, token: string | null): Seat | null {
  if (!token) return null;
  const found = state.players.find((p) => p.token === token);
  return found ? found.seat : null;
}
