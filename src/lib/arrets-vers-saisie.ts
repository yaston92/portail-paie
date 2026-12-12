import { createAdminClient } from "@/lib/supabase/admin";
import type { Absence } from "@/lib/types";

function jourSuivant(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
  d.setDate(d.getDate() + 1);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const j = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${j}`;
}

/** Recopie les arrêts du mois dans la saisie, pour qu'ils restent visibles en rémunération nette. */
export async function reporterArretsSurSaisie(opts: {
  saisieId: string;
  dossierId: string;
  salarieId: string;
  mois: string;
  heuresParJour: number;
}): Promise<Absence[]> {
  const admin = createAdminClient();
  const ym = opts.mois.slice(0, 7);
  const [annee, moisNum] = ym.split("-").map(Number);
  const debutMois = `${ym}-01`;
  const finMois = `${ym}-${String(new Date(annee, moisNum, 0).getDate()).padStart(2, "0")}`;
  const [{ data: arrets }, { data: deja }] = await Promise.all([
    admin
      .from("arrets_maladie")
      .select("date_debut, date_fin")
      .eq("salarie_id", opts.salarieId)
      .lte("date_debut", finMois)
      .gte("date_fin", debutMois),
    admin.from("absences").select("*").eq("saisie_id", opts.saisieId),
  ]);
  const dejaLignes = (deja ?? []) as Absence[];
  const pris = new Set(dejaLignes.map((a) => String(a.jour).slice(0, 10)));
  const lignes: {
    saisie_id: string;
    dossier_id: string;
    jour: string;
    nature: "maladie";
    heures: number;
  }[] = [];
  for (const arret of arrets ?? []) {
    let cur = String(arret.date_debut).slice(0, 10);
    const fin = String(arret.date_fin).slice(0, 10);
    if (cur < debutMois) cur = debutMois;
    const borne = fin > finMois ? finMois : fin;
    while (cur <= borne) {
      if (!pris.has(cur)) {
        pris.add(cur);
        lignes.push({
          saisie_id: opts.saisieId,
          dossier_id: opts.dossierId,
          jour: cur,
          nature: "maladie",
          heures: opts.heuresParJour,
        });
      }
      cur = jourSuivant(cur);
    }
  }
  if (lignes.length === 0) return dejaLignes;
  const { data: inserees } = await admin.from("absences").insert(lignes).select("*");
  return [...dejaLignes, ...((inserees ?? []) as Absence[])];
}
