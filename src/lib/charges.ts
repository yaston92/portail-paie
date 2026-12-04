import { createAdminClient } from "@/lib/supabase/admin";

export interface ChargesSaisies {
  montant: number;
  periodicite: "mois" | "trimestre";
  montantTrimestre: number | null;
}

export function tableChargesAbsente(message: string): boolean {
  return /charges_prelevement|schema cache|does not exist/i.test(message);
}

export function messageTableChargesAbsente(): string {
  return "Les charges à prélever ne peuvent pas encore être enregistrées. Collez le SQL des charges dans Supabase, puis réessayez.";
}

/**
 * Montant absent : les charges seront saisies plus tard.
 * Montant présent mais invalide : erreur, pour ne pas publier un chiffre faux.
 */
export function normaliserCharges(
  brut:
    | {
        montant?: unknown;
        periodicite?: unknown;
        montantTrimestre?: unknown;
      }
    | null
    | undefined
): { ok: true; charges: ChargesSaisies | null } | { ok: false; erreur: string } {
  if (brut == null || brut.montant == null || brut.montant === "") {
    return { ok: true, charges: null };
  }
  const montant = typeof brut.montant === "number" ? brut.montant : Number(brut.montant);
  const periodicite =
    brut.periodicite === "trimestre"
      ? "trimestre"
      : brut.periodicite === "mois"
        ? "mois"
        : null;
  const trimestreBrut = brut.montantTrimestre;
  const montantTrimestre =
    trimestreBrut == null || trimestreBrut === ""
      ? null
      : typeof trimestreBrut === "number"
        ? trimestreBrut
        : Number(trimestreBrut);
  if (!Number.isFinite(montant) || montant < 0) {
    return { ok: false, erreur: "Le montant des charges n'est pas valide." };
  }
  if (!periodicite) {
    return { ok: false, erreur: "Indiquez si le prélèvement est mensuel ou trimestriel." };
  }
  if (periodicite === "trimestre") {
    if (montantTrimestre == null || !Number.isFinite(montantTrimestre) || montantTrimestre < 0) {
      return { ok: false, erreur: "Indiquez le montant total du trimestre." };
    }
  }
  return {
    ok: true,
    charges: {
      montant: Math.round(montant * 100) / 100,
      periodicite,
      montantTrimestre:
        periodicite === "trimestre" && montantTrimestre != null
          ? Math.round(montantTrimestre * 100) / 100
          : null,
    },
  };
}

export async function lireChargesEnregistrees(
  dossierId: string,
  mois: string
): Promise<ChargesSaisies | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("charges_prelevement")
    .select("montant, periodicite, montant_trimestre")
    .eq("dossier_id", dossierId)
    .eq("mois", mois)
    .maybeSingle();
  if (error || !data) return null;
  if (data.periodicite !== "mois" && data.periodicite !== "trimestre") return null;
  return {
    montant: Number(data.montant),
    periodicite: data.periodicite,
    montantTrimestre:
      data.montant_trimestre == null ? null : Number(data.montant_trimestre),
  };
}

export async function enregistrerCharges(
  dossierId: string,
  mois: string,
  charges: ChargesSaisies
): Promise<{ ok: true } | { ok: false; erreur: string; statut: number }> {
  const admin = createAdminClient();
  const { error } = await admin.from("charges_prelevement").upsert(
    {
      dossier_id: dossierId,
      mois,
      montant: charges.montant,
      periodicite: charges.periodicite,
      montant_trimestre: charges.montantTrimestre,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "dossier_id,mois" }
  );
  if (error && tableChargesAbsente(error.message)) {
    return { ok: false, erreur: messageTableChargesAbsente(), statut: 503 };
  }
  if (error) {
    return { ok: false, erreur: "Les charges n'ont pas été enregistrées.", statut: 500 };
  }
  return { ok: true };
}
