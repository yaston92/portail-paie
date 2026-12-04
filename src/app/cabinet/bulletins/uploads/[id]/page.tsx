import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { getCabinetActif } from "@/lib/cabinet";
import { aLeDroit } from "@/lib/droits";
import { createClient } from "@/lib/supabase/server";
import { salariesAttendus } from "@/lib/campagne";
import { moisLabel, moisVersParam } from "@/lib/format";
import { DecoupageEnCours } from "@/components/decoupage-en-cours";
import { SegmentsControle, type ChargesAnnoncees } from "@/components/segments-controle";
import { SupprimerDepotBulletin } from "@/components/supprimer-depot-bulletin";
import { Alert, PageHeader } from "@/components/ui";
import type { BulletinSegment, BulletinUpload, Dossier } from "@/lib/types";

export default async function ControleUploadPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const profile = await requireRole(["admin_cabinet", "collaborateur"]);
  const { id } = await params;
  const supabase = await createClient();

  const [cabinet, { data: uploadData }] = await Promise.all([
    getCabinetActif(),
    supabase.from("bulletin_uploads").select("*").eq("id", id).maybeSingle(),
  ]);
  const peutBulletins = aLeDroit(profile, cabinet, "bulletins");
  if (!uploadData) notFound();
  const upload = uploadData as BulletinUpload;

  const [{ data: dossier }, { data: segments }, salaries] = await Promise.all([
    supabase.from("dossiers").select("*").eq("id", upload.dossier_id).single(),
    supabase
      .from("bulletin_segments")
      .select("*")
      .eq("upload_id", id)
      .order("page_debut"),
    salariesAttendus(supabase, upload.dossier_id, upload.mois),
  ]);
  if (!dossier) notFound();
  const d = dossier as Dossier;
  const listeSegments = (segments ?? []) as BulletinSegment[];
  const { data: chargesRow } = await supabase
    .from("charges_prelevement")
    .select("montant, periodicite, montant_trimestre")
    .eq("dossier_id", upload.dossier_id)
    .eq("mois", upload.mois)
    .maybeSingle();
  const charges: ChargesAnnoncees | null =
    chargesRow && (chargesRow.periodicite === "mois" || chargesRow.periodicite === "trimestre")
      ? {
          montant: Number(chargesRow.montant),
          periodicite: chargesRow.periodicite,
          montantTrimestre:
            chargesRow.montant_trimestre == null ? null : Number(chargesRow.montant_trimestre),
        }
      : null;

  return (
    <div className="space-y-6">
      <PageHeader
        titre={`Contrôle des bulletins : ${d.sigle} (${moisLabel(upload.mois)})`}
        sousTitre="Confirmez que chaque bulletin correspond aux bonnes pages, corrigez le découpage, puis publiez."
        actions={
          <span className="flex items-center gap-4">
            {peutBulletins && (
              <SupprimerDepotBulletin
                id={id}
                publie={upload.statut === "publie"}
                libelle="Supprimer le dépôt"
                redirigerVers={`/cabinet/bulletins/mois/${moisVersParam(upload.mois)}`}
              />
            )}
            <Link
              href="/cabinet/bulletins"
              className="text-sm text-blue-700 hover:underline"
            >
              Retour aux dépôts
            </Link>
          </span>
        }
      />

      {upload.statut === "publie" && (
        <Alert variant="success">
          Bulletins publiés. Ils sont visibles par le client et par chaque
          salarié dans son espace.
        </Alert>
      )}

      {upload.nb_pages == null ? (
        <DecoupageEnCours id={id} />
      ) : (
      <SegmentsControle
        uploadId={id}
        segments={listeSegments}
        salaries={salaries.map((s) => ({
          id: s.id,
          nom: s.nom,
          prenom: s.prenom,
          matricule: s.matricule,
        }))}
        publie={upload.statut === "publie"}
        peutModifier={peutBulletins}
        nbPages={upload.nb_pages ?? Math.max(1, ...listeSegments.map((s) => s.page_fin))}
        charges={charges}
      />
      )}
    </div>
  );
}
