import { NextResponse } from "next/server";
import { parseDecklist, validateDeck } from "@/lib/deck";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { paste?: string; commanders?: string[]; cards?: Array<{ name: string; count: number }> };
    const parsed = body.paste ? parseDecklist(body.paste) : { commanders: body.commanders ?? [], cards: body.cards ?? [] };
    const commanders = body.commanders?.length ? body.commanders : parsed.commanders;
    const result = await validateDeck({ commanders, cards: parsed.cards });
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not validate deck." }, { status: 500 });
  }
}
