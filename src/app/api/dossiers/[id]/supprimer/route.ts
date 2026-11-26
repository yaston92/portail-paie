import { NextResponse } from "next/server";
import { journaliser } from "@/lib/audit";
import { getCabinetActif, peutAdminCabinet } from "@/lib/cabinet";
import { getApiProfile } from "@/lib/auth";
import { supprimerFichiers } from "@/lib/storage";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

function chemins(
  lignes: Record<string, unknown>[] | null,
  champs: string[]
): string[] {
  const trouves: string[] = [];
  for (const ligne of lignes ?? []) {
    for (const champ of champs) {
      const valeur = ligne[champ];
      if (typeof valeur === "string" && valeur.length > 0) trouves.push(valeur);
    }
  }
  return trouves;
}

/** Supprime un dossier client et les fichiers qui lui sont rattachés. */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const profile = await getApiProfile(["admin_cabinet"]);
  if (!profile) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 403 });
  }
  const cabinet = await getCabinetActif();
  if (!cabinet || !peutAdminCabinet(profile, cabinet)) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 403 });
  }
  const { id } = await params;
  const admin = createAdminClient();
  const { data: dossier } = await admin
    .from("dossiers")
    .select("id, cabinet_id, sigle")
    .eq("id", id)
    .maybeSingle();
  if (!dossier || dossier.cabinet_id !== cabinet.id) {
    return NextResponse.json({ error: "Dossier inaccessible" }, { status: 403 });
  }

  const [
    bulletins,
    uploads,
    documents,
    embauches,
    arrets,
    attestations,
    notes,
    campagnes,
  ] = await Promise.all([
    admin.from("bulletins").select("chemin").eq("dossier_id", id),
    admin.from("bulletin_uploads").select("chemin").eq("dossier_id", id),
    admin.from("salarie_documents").select("chemin").eq("dossier_id", id),
    admin
      .from("embauches")
      .select("carte_vitale_chemin, piece_identite_recto_chemin, piece_identite_verso_chemin")
      .eq("dossier_id", id),
    admin.from("arrets_maladie").select("justificatif_chemin").eq("dossier_id", id),
    admin.from("dossier_attestations").select("chemin").eq("dossier_id", id),
    admin.from("notes").select("piece_chemin").eq("dossier_id", id),
    admin.from("campagnes").select("recap_chemin").eq("dossier_id", id),
  ]);

  const fichiersBulletins = [
    ...chemins(bulletins.data as Record<string, unknown>[] | null, ["chemin"]),
    ...chemins(uploads.data as Record<string, unknown>[] | null, ["chemin"]),
  ];
  const fichiersDocuments = [
    ...chemins(documents.data as Record<string, unknown>[] | null, ["chemin"]),
    ...chemins(embauches.data as Record<string, unknown>[] | null, [
      "carte_vitale_chemin",
      "piece_identite_recto_chemin",
      "piece_identite_verso_chemin",
    ]),
    ...chemins(arrets.data as Record<string, unknown>[] | null, ["justificatif_chemin"]),
    ...chemins(attestations.data as Record<string, unknown>[] | null, ["chemin"]),
    ...chemins(notes.data as Record<string, unknown>[] | null, ["piece_chemin"]),
    ...chemins(campagnes.data as Record<string, unknown>[] | null, ["recap_chemin"]),
  ];

  await journaliser({
    userId: profile.id,
    action: "suppression_dossier",
    cibleType: "dossier",
    cibleId: id,
    dossierId: id,
    details: { sigle: dossier.sigle },
  });

  const { error } = await admin.from("dossiers").delete().eq("id", id).eq("cabinet_id", cabinet.id);
  if (error) {
    return NextResponse.json({ error: "La suppression a échoué." }, { status: 500 });
  }

  await supprimerFichiers("bulletins", fichiersBulletins);
  await supprimerFichiers("documents", fichiersDocuments);
  return NextResponse.json({ ok: true });
}
