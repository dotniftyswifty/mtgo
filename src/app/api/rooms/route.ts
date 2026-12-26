import { NextResponse } from "next/server";
import { createRoom } from "@/lib/rooms";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { name?: string; maxPlayers?: number };
    const maxPlayers = body.maxPlayers === 3 || body.maxPlayers === 4 ? body.maxPlayers : 2;
    const created = await createRoom(body.name ?? "Player 1", maxPlayers);
    return NextResponse.json(created);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not create room." }, { status: 500 });
  }
}
