import { NextResponse } from "next/server";
import { joinRoom } from "@/lib/rooms";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await context.params;
    const body = (await request.json()) as { name?: string; token?: string };
    const joined = await joinRoom(code, body.name ?? "Player", body.token);
    return NextResponse.json(joined);
  } catch (error) {
    const status = (error as { status?: number }).status ?? 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not join room." }, { status });
  }
}
