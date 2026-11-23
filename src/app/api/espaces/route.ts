import { NextResponse } from "next/server";
import { getApiProfile } from "@/lib/auth";
import { listerEspaces } from "@/lib/espaces";

/** Sociétés et espaces ouverts par le compte connecté. */
export async function GET() {
  const profile = await getApiProfile();
  if (!profile) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const liens = await listerEspaces(profile);
  return NextResponse.json(
    liens.map((l) => ({
      kind: l.kind,
      dossierId: l.dossierId,
      salarieId: l.salarieId,
      label: l.label,
      cle:
        l.kind === "client" && l.dossierId
          ? `client:${l.dossierId}`
          : l.kind === "salarie" && l.salarieId
            ? `salarie:${l.salarieId}`
            : "cabinet",
    }))
  );
}
