"use client";

import { useParams } from "next/navigation";
import { TableApp } from "@/components/TableApp";

export default function RoomPage() {
  const params = useParams<{ code: string }>();
  return <TableApp code={String(params.code || "").toUpperCase()} />;
}
