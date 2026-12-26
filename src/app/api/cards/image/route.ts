import { NextResponse } from "next/server";
import { resolveCardImage } from "@/lib/scryfall";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const name = (url.searchParams.get("name") ?? "").trim();
  const face = url.searchParams.get("face") === "back" ? "back" : "front";
  if (name.length < 1 || name.length > 200) {
    return NextResponse.json({ error: "Card name is required." }, { status: 400 });
  }
  const image = await resolveCardImage(name, face);
  if (!image) return NextResponse.json({ error: "Card image not found." }, { status: 404 });
  return NextResponse.redirect(image, 302);
}
