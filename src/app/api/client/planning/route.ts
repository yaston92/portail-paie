import { NextResponse } from "next/server";
import { getApiProfile } from "@/lib/auth";
import { chargerPlanningJour } from "@/lib/planning";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

/** Présences / absences du dossier pour un jour donné. */
export async function GET(request: Request) {
  const profile = await getApiProfile(["client"]);
  if (!profile?.dossier_id) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 403 });
  }

  const url = new URL(request.url);
  const jour = url.searchParams.get("jour");
  if (!jour || !/^\d{4}-\d{2}-\d{2}$/.test(jour)) {
    return NextResponse.json({ error: "Paramètre jour invalide" }, { status: 400 });
  }

  const supabase = await createClient();
  const planning = await chargerPlanningJour(supabase, profile.dossier_id, jour);
  return NextResponse.json(planning);
}
