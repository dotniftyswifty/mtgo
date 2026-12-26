import { NextResponse } from "next/server";
import { act } from "@/lib/rooms";
import type { Action } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await context.params;
    const body = (await request.json()) as { token?: string; action?: Action };
    if (!body.token || !body.action) return NextResponse.json({ error: "Missing token or action." }, { status: 400 });
    const state = await act(code, body.token, body.action);
    return NextResponse.json(state);
  } catch (error) {
    const status = (error as { status?: number }).status ?? 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : "Illegal action." }, { status });
  }
}
