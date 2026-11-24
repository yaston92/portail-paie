import { NextResponse } from "next/server";
import { getApiProfile } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";

/** Documents du salarié connecté. La lecture directe est réservée au cabinet et à l'employeur. */
export async function GET() {
  const profile = await getApiProfile(["salarie"]);
  if (!profile?.salarie_id) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 403 });
  }
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("salarie_documents")
    .select("id, type_document, nom_fichier, chemin, created_at")
    .eq("salarie_id", profile.salarie_id)
    .order("created_at", { ascending: false });
  if (error) return NextResponse.json({ error: "Lecture impossible" }, { status: 500 });
  return NextResponse.json(data ?? []);
}
