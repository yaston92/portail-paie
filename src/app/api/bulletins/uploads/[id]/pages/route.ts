import { NextResponse } from "next/server";
import { getApiProfile } from "@/lib/auth";
import { compterPagesPdf } from "@/lib/pdf-bulletins";
import { telechargerFichier } from "@/lib/storage";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

/** Pose une page par bulletin, tout de suite, pour un découpage manuel. */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const profile = await getApiProfile(["directeur", "admin_cabinet", "collaborateur"]);
  if (!profile) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  const { id } = await params;
  const admin = createAdminClient();
  const { data: upload } = await admin
    .from("bulletin_uploads")
    .select("id, chemin, statut")
    .eq("id", id)
    .maybeSingle();
  if (!upload) return NextResponse.json({ error: "Dépôt introuvable" }, { status: 404 });
  if (upload.statut === "publie") {
    return NextResponse.json({ error: "Ce dépôt est déjà publié." }, { status: 400 });
  }

  const pdf = await telechargerFichier("bulletins", upload.chemin as string);
  const nbPages = await compterPagesPdf(pdf);
  await admin.from("bulletin_segments").delete().eq("upload_id", id);
  if (nbPages > 0) {
    const { error } = await admin.from("bulletin_segments").insert(
      Array.from({ length: nbPages }, (_, i) => ({
        upload_id: id,
        page_debut: i + 1,
        page_fin: i + 1,
        salarie_id: null,
      }))
    );
    if (error) return NextResponse.json({ error: "Découpage impossible" }, { status: 500 });
  }
  await admin.from("bulletin_uploads").update({ nb_pages: nbPages }).eq("id", id);
  return NextResponse.json({ ok: true, pages: nbPages });
}
