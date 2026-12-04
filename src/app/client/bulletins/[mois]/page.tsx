import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { moisDepuisParam, moisLabel, texteChargesPrelevement } from "@/lib/format";
import {
  Card,
  CardBody,
  EmptyState,
  PageHeader,
} from "@/components/ui";
import { ActionsBulletin } from "@/components/actions-bulletin";
import { ValiderEnvoiSalaries } from "@/components/valider-envoi-salaries";
import type { Bulletin } from "@/lib/types";

export default async function ClientBulletinsMoisPage({
  params,
}: {
  params: Promise<{ mois: string }>;
}) {
  const profile = await requireRole(["client"]);
  const { mois: moisParam } = await params;
  const mois = moisDepuisParam(moisParam);
  if (!mois) notFound();

  const supabase = await createClient();
  const { data } = await supabase
    .from("bulletins")
    .select("*")
    .eq("dossier_id", profile.dossier_id!)
    .eq("mois", mois)
    .order("nom_fichier");
  const bulletins = (data ?? []) as Bulletin[];
  const enAttente = bulletins.filter((b) => b.diffuse_aux_salaries === false).length;
  const { data: chargesRow } = await supabase
    .from("charges_prelevement")
    .select("montant, periodicite, montant_trimestre")
    .eq("dossier_id", profile.dossier_id!)
    .eq("mois", mois)
    .maybeSingle();
  const charges =
    chargesRow && (chargesRow.periodicite === "mois" || chargesRow.periodicite === "trimestre")
      ? texteChargesPrelevement({
          montant: Number(chargesRow.montant),
          periodicite: chargesRow.periodicite,
          montantTrimestre:
            chargesRow.montant_trimestre == null ? null : Number(chargesRow.montant_trimestre),
        })
      : null;

  return (
    <div className="space-y-6">
      <PageHeader
        titre={moisLabel(mois)}
        sousTitre="Chaque salarié a son bulletin. Le PDF complet regroupe toutes les pages."
        actions={
          <Link
            href="/client/bulletins"
            className="text-sm text-blue-700 hover:underline"
          >
            ← Tous les mois
          </Link>
        }
      />
      {charges && (
        <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm">
          <p className="font-medium mb-1">Charges à prélever</p>
          <p>{charges}</p>
        </div>
      )}
      {enAttente > 0 && <ValiderEnvoiSalaries mois={mois} nombre={enAttente} />}
      {bulletins.length === 0 ? (
        <EmptyState message="Aucun bulletin pour ce mois." />
      ) : (
        <Card>
          <CardBody>
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-semibold">
                {bulletins.length} bulletin
                {bulletins.length > 1 ? "s" : ""}
              </h2>
              <span className="flex flex-wrap gap-4">
                <a
                  href={`/api/bulletins/complet?dossier=${profile.dossier_id}&mois=${mois}`}
                  className="text-sm text-blue-700 hover:underline"
                >
                  PDF complet
                </a>
                <a
                  href={`/api/bulletins/zip?dossier=${profile.dossier_id}&mois=${mois}`}
                  className="text-sm text-blue-700 hover:underline"
                >
                  Tout télécharger (ZIP)
                </a>
              </span>
            </div>
            <ul className="divide-y divide-gray-100 text-sm">
              {bulletins.map((b) => (
                <li
                  key={b.id}
                  className="py-2 flex items-center justify-between gap-3"
                >
                  <span>{b.nom_fichier}</span>
                  <ActionsBulletin id={b.id} />
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      )}
    </div>
  );
}
