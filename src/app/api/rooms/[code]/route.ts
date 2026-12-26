import { NextResponse } from "next/server";
import { getRoom } from "@/lib/rooms";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await context.params;
    const token = new URL(request.url).searchParams.get("token");
    const state = await getRoom(code, token);
    return NextResponse.json(state, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    const status = (error as { status?: number }).status ?? 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load room." }, { status });
  }
}
