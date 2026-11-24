import { NextResponse } from "next/server";
import { getApiProfile } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import type { DemandeConge } from "@/lib/types";

/** File des demandes de congés du dossier (client) ou tous dossiers (cabinet). */
export async function GET() {
  const profile = await getApiProfile([
    "client",
    "admin_cabinet",
    "collaborateur",
  ]);
  if (!profile) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 403 });
  }

  const admin = createAdminClient();
  let query = admin
    .from("demandes_conge")
    .select(
      "*, salaries(nom, prenom), profiles!demandes_conge_demandeur_id_fkey(prenom, nom)"
    )
    .order("created_at", { ascending: false })
    .limit(100);

  if (profile.role === "client") {
    if (!profile.dossier_id) {
      return NextResponse.json({ error: "Dossier manquant" }, { status: 400 });
    }
    query = query.eq("dossier_id", profile.dossier_id);
  }

  const { data, error } = await query;
  const lignes = (data ?? []) as (DemandeConge & { salarie_id: string })[];
  if (!error && lignes.length > 0) {
    const ids = [...new Set(lignes.map((l) => l.salarie_id))];
    const { data: soldes } = await admin
      .from("soldes_cp")
      .select("salarie_id, restant")
      .in("salarie_id", ids);
    const parSalarie = new Map(
      (soldes ?? []).map((s) => [s.salarie_id as string, s.restant as number | null])
    );
    return NextResponse.json(
      lignes.map((l) => ({ ...l, solde_restant: parSalarie.get(l.salarie_id) ?? null }))
    );
  }
  if (error) {
    // Fallback sans jointure si le nom de FK diffère
    let q2 = admin
      .from("demandes_conge")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100);
    if (profile.role === "client" && profile.dossier_id) {
      q2 = q2.eq("dossier_id", profile.dossier_id);
    }
    const { data: plain } = await q2;
    return NextResponse.json((plain ?? []) as DemandeConge[]);
  }

  return NextResponse.json(data ?? []);
}
