import { NextResponse } from "next/server";
import { submitDeck } from "@/lib/rooms";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await context.params;
    const body = (await request.json()) as {
      token?: string;
      deckName?: string;
      commanders?: string[];
      cards?: Array<{ name: string; count: number }>;
      paste?: string;
      prefabId?: string;
    };
    if (!body.token) return NextResponse.json({ error: "Missing seat token." }, { status: 403 });
    const state = await submitDeck(code, body.token, {
      deckName: body.deckName ?? "Custom deck",
      commanders: body.commanders,
      cards: body.cards,
      paste: body.paste,
      prefabId: body.prefabId,
    });
    return NextResponse.json(state);
  } catch (error) {
    const status = (error as { status?: number }).status ?? 500;
    const details = (error as { details?: unknown }).details;
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not submit deck.", details },
      { status },
    );
  }
}
