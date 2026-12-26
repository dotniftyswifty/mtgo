import { NextResponse } from "next/server";
import { searchCards } from "@/lib/scryfall";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams.get("q") ?? "";
  if (q.trim().length < 2) return NextResponse.json({ cards: [] });
  if (q.length > 80) return NextResponse.json({ error: "Search is too long." }, { status: 400 });
  const cards = await searchCards(q);
  return NextResponse.json({ cards });
}
