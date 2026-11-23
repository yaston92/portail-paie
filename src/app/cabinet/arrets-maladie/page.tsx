import Link from "next/link";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { chargerAvecCabinet } from "@/lib/cabinet";
import { aLeDroit } from "@/lib/droits";
import { createClient } from "@/lib/supabase/server";
import { formatDateCourte } from "@/lib/format";
import { ReclamerJustificatifArret } from "@/components/reclamer-justificatif-arret";
import { TraiterArretButton } from "@/components/traiter-arret-button";
import {
  EmptyState,
  PageHeader,
  TableWrap,
  Td,
  Th,
} from "@/components/ui";
import type { ArretMaladie } from "@/lib/types";

type ArretLigne = ArretMaladie & {
  salaries?: { nom: string; prenom: string } | null;
  dossiers?: { sigle: string } | null;
};

function Tableau({
  lignes,
  peutAgir,
}: {
  lignes: ArretLigne[];
  peutAgir: boolean;
}) {
  return (
    <TableWrap>
      <thead className="bg-gray-50">
        <tr>
          <Th className="whitespace-nowrap">Dossier</Th>
          <Th className="whitespace-nowrap">Salarié</Th>
          <Th className="whitespace-nowrap">Début</Th>
          <Th className="whitespace-nowrap">Fin</Th>
          <Th className="whitespace-nowrap text-center">Jours</Th>
          <Th className="whitespace-nowrap">Déclaré le</Th>
          <Th className="whitespace-nowrap">Justificatif</Th>
          <Th className="whitespace-nowrap">Suivi</Th>
        </tr>
      </thead>
      <tbody className="divide-y divide-gray-100">
        {lignes.map((a) => {
          const nom = a.salaries
            ? `${a.salaries.prenom} ${a.salaries.nom}`
            : "-";
          return (
            <tr key={a.id} className="hover:bg-gray-50">
              <Td className="font-semibold whitespace-nowrap align-middle">
                {a.dossiers?.sigle ?? "-"}
              </Td>
              <Td className="align-middle whitespace-nowrap">
                <Link
                  href={`/cabinet/salaries/${a.salarie_id}`}
                  className="font-medium text-blue-700 hover:underline"
                >
                  {nom}
                </Link>
              </Td>
              <Td className="whitespace-nowrap align-middle">
                {formatDateCourte(a.date_debut)}
              </Td>
              <Td className="whitespace-nowrap align-middle">
                {formatDateCourte(a.date_fin)}
              </Td>
              <Td className="whitespace-nowrap align-middle text-center">
                {Number(a.jours)}
              </Td>
              <Td className="whitespace-nowrap align-middle">
                {formatDateCourte(a.created_at.slice(0, 10))}
              </Td>
              <Td className="align-middle whitespace-nowrap">
                {a.justificatif_chemin ? (
                  <a
                    href={`/voir-piece?kind=arret&id=${a.id}`}
                    className="text-sm text-blue-700 hover:underline"
                  >
                    Voir le justificatif
                  </a>
                ) : peutAgir ? (
                  <ReclamerJustificatifArret arretId={a.id} />
                ) : (
                  <span className="text-sm text-gray-400">Manquant</span>
                )}
              </Td>
              <Td className="align-middle whitespace-nowrap">
                {a.traite_at ? (
                  <span className="text-sm text-gray-500">Traité</span>
                ) : peutAgir ? (
                  <TraiterArretButton arretId={a.id} />
                ) : (
                  <span className="text-sm text-gray-400">À traiter</span>
                )}
              </Td>
            </tr>
          );
        })}
      </tbody>
    </TableWrap>
  );
}

/** Arrêts maladie transmis par les salariés ou clients (cabinet). */
export default async function CabinetArretsMaladiePage() {
  const profile = await requireRole(["admin_cabinet", "collaborateur"]);
  const { cabinet, data } = await chargerAvecCabinet(async (cabinetId) => {
    const supabase = await createClient();
    const { data: lignes } = await supabase
      .from("arrets_maladie")
      .select("*, salaries(nom, prenom), dossiers!inner(sigle, cabinet_id)")
      .eq("dossiers.cabinet_id", cabinetId)
      .order("created_at", { ascending: false })
      .limit(200);
    return lignes;
  });
  if (!cabinet) redirect("/cabinet/cabinets");

  const peutAgir = aLeDroit(profile, cabinet, "absences");
  const liste = (data ?? []) as ArretLigne[];
  const enCours = liste.filter((a) => !a.traite_at);
  const historique = liste.filter((a) => !!a.traite_at);

  return (
    <div className="space-y-6">
      <PageHeader
        titre="Arrêts maladie"
        sousTitre={`${enCours.length} arrêt(s) à traiter`}
      />
      {enCours.length === 0 && historique.length === 0 ? (
        <EmptyState message="Aucun arrêt maladie déclaré." />
      ) : (
        <>
          {enCours.length > 0 && (
            <section>
              <h2 className="font-semibold mb-3">En cours</h2>
              <Tableau lignes={enCours} peutAgir={peutAgir} />
            </section>
          )}
          {historique.length > 0 && (
            <section>
              <h2 className="font-semibold mb-3">Historique</h2>
              <Tableau lignes={historique} peutAgir={peutAgir} />
            </section>
          )}
        </>
      )}
    </div>
  );
}
