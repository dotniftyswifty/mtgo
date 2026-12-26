import { NextResponse } from "next/server";
import { listPrefabs } from "@/lib/rooms";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ prefabs: await listPrefabs() });
}
