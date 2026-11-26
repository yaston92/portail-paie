import { NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { getApiProfile, cabinetPeutAccederDossier } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { chiffrer } from "@/lib/crypto";
import { journaliser } from "@/lib/audit";
import { estEnteteNir, nirCanonique } from "@/lib/format";
import { refuserSansDroit } from "@/lib/droits-serveur";
import { estContrat } from "@/lib/types";

export const runtime = "nodejs";

/**
 * Import Excel d'initialisation des salariés d'un dossier.
 * Colonnes attendues (ligne 1 = en-têtes) :
 * Matricule | Nom | Prénom | Email | NIR | Date d'entrée | Contrat (CDI/CDD/apprentissage) | Durée hebdo | Poste
 * CP N acquis | CP N pris | CP N solde | CP N-1 acquis | CP N-1 pris | CP N-1 solde
 */
export async function POST(request: Request) {
  const profile = await getApiProfile(["admin_cabinet", "collaborateur"]);
  if (!profile) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 403 });
  }
  const refus = await refuserSansDroit(profile, "salaries");
  if (refus) return refus;

  const form = await request.formData();
  const dossierId = form.get("dossier_id") as string | null;
  const fichier = form.get("fichier") as File | null;
  if (!dossierId || !fichier) {
    return NextResponse.json({ error: "Fichier ou dossier manquant" }, { status: 400 });
  }
  if (!(await cabinetPeutAccederDossier(dossierId))) {
    return NextResponse.json({ error: "Dossier inaccessible" }, { status: 403 });
  }
  if (fichier.size > 8 * 1024 * 1024) {
    return NextResponse.json({ error: "Fichier trop volumineux (8 Mo maximum)." }, { status: 400 });
  }

  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(await fichier.arrayBuffer());
  } catch {
    return NextResponse.json(
      { error: "Fichier illisible : format .xlsx attendu." },
      { status: 400 }
    );
  }

  const feuille = workbook.worksheets[0];
  if (!feuille) {
    return NextResponse.json({ error: "Classeur vide." }, { status: 400 });
  }

  const admin = createAdminClient();
  let importes = 0;
  let soldes = 0;
  const erreurs: string[] = [];

  function valeurTexte(val: ExcelJS.CellValue): string {
    if (val === null || val === undefined) return "";
    if (val instanceof Date) return val.toISOString().slice(0, 10);
    if (typeof val === "number") {
      if (!Number.isFinite(val)) return "";
      if (Math.abs(val) >= 1e10) return Math.round(val).toFixed(0);
      return Number.isInteger(val) ? String(val) : String(val);
    }
    if (typeof val === "object") {
      if ("richText" in val && Array.isArray(val.richText)) {
        return val.richText.map((part) => part.text ?? "").join("").trim();
      }
      if ("result" in val && val.result !== undefined && val.result !== null) {
        return valeurTexte(val.result as ExcelJS.CellValue);
      }
      if ("text" in val && val.text != null) return String(val.text).trim();
    }
    const texte = String(val).trim();
    return texte === "[object Object]" ? "" : texte;
  }

  function celluleTexte(row: ExcelJS.Row, index: number): string {
    const cell = row.getCell(index);
    const depuisValeur = valeurTexte(cell.value);
    const affiche = (cell.text ?? "").trim();
    if (!depuisValeur) return affiche;
    if (/E\+?[0-9]+$/i.test(affiche) && /[0-9]/.test(depuisValeur)) return depuisValeur;
    if (affiche && nirCanonique(affiche) && !nirCanonique(depuisValeur)) return affiche;
    return depuisValeur;
  }

  function normEntete(valeur: string): string {
    return valeur
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  const entetes = feuille.getRow(1);
  const titres: string[] = [];
  for (let c = 1; c <= Math.max(entetes.cellCount, 20); c++) {
    titres.push(normEntete(celluleTexte(entetes, c)));
  }

  function trouverColonne(alias: string[], defaut: number): number {
    for (let i = 0; i < titres.length; i++) {
      const h = titres[i];
      if (!h) continue;
      if (alias.some((a) => (a.length < 8 ? h === a : h === a || h.includes(a)))) {
        return i + 1;
      }
    }
    return defaut;
  }

  const aUnEntete = titres.some((h) => h === "nom" || h.startsWith("nom ") || h.includes("securite") || h === "nir");
  const col = aUnEntete
    ? {
        matricule: trouverColonne(["matricule"], 1),
        nom: trouverColonne(["nom de famille", "nom"], 2),
        prenom: trouverColonne(["prenom"], 3),
        email: trouverColonne(["email", "e mail", "mail", "courriel"], 4),
        nir: (() => {
          for (let i = 0; i < titres.length; i++) {
            if (estEnteteNir(titres[i] ?? "")) return i + 1;
          }
          return 5;
        })(),
        date: trouverColonne(["date d entree", "date entree", "entree"], 6),
        contrat: trouverColonne(["type de contrat", "contrat"], 7),
        duree: trouverColonne(["duree hebdo", "duree", "horaire"], 8),
        poste: trouverColonne(["poste", "emploi", "fonction"], 9),
      }
    : { matricule: 1, nom: 2, prenom: 3, email: 4, nir: 5, date: 6, contrat: 7, duree: 8, poste: 9 };

  function colonneExacte(alias: string[]): number | null {
    for (let i = 0; i < titres.length; i++) {
      const h = titres[i];
      if (h && alias.includes(h)) return i + 1;
    }
    return null;
  }

  const colCp = {
    acquisN: colonneExacte(["cp n acquis", "cp acquis n", "acquis n", "conges n acquis"]),
    prisN: colonneExacte(["cp n pris", "cp pris n", "pris n", "conges n pris"]),
    soldeN: colonneExacte(["cp n solde", "cp solde n", "solde n", "conges n solde"]),
    acquisN1: colonneExacte([
      "cp n 1 acquis",
      "cp n1 acquis",
      "cp acquis n 1",
      "cp acquis n1",
      "acquis n 1",
      "acquis n1",
    ]),
    prisN1: colonneExacte([
      "cp n 1 pris",
      "cp n1 pris",
      "cp pris n 1",
      "cp pris n1",
      "pris n 1",
      "pris n1",
    ]),
    soldeN1: colonneExacte([
      "cp n 1 solde",
      "cp n1 solde",
      "cp solde n 1",
      "cp solde n1",
      "solde n 1",
      "solde n1",
    ]),
  };

  function lireNirCellule(row: ExcelJS.Row, index: number): string {
    if (index < 1) return "";
    const cell = row.getCell(index);
    const candidats = [celluleTexte(row, index), (cell.text ?? "").trim(), valeurTexte(cell.value)];
    for (const candidat of candidats) {
      const nir = candidat ? nirCanonique(candidat) : null;
      if (nir) return nir;
    }
    return "";
  }

  function nirDeLaLigne(row: ExcelJS.Row): string {
    const depuisColonne = lireNirCellule(row, col.nir);
    if (depuisColonne) return depuisColonne;
    const largeur = Math.max(row.cellCount, titres.length, 12);
    for (let c = 1; c <= largeur; c++) {
      if (c === col.nir) continue;
      const trouve = lireNirCellule(row, c);
      if (trouve) return trouve;
    }
    return "";
  }

  function lireNombre(row: ExcelJS.Row, index: number | null): number | null {
    if (!index) return null;
    const brut = celluleTexte(row, index).replace(/\s/g, "").replace(",", ".");
    if (!brut) return null;
    const n = Number(brut);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
  }

  const { data: dejaLa } = await admin
    .from("salaries")
    .select("id, nom, prenom, matricule")
    .eq("dossier_id", dossierId);
  const presents = (dejaLa ?? []) as {
    id: string;
    nom: string;
    prenom: string;
    matricule: string | null;
  }[];

  function memeMatricule(a: string, b: string): boolean {
    return a.trim().localeCompare(b.trim(), "fr", { numeric: true, sensitivity: "base" }) === 0;
  }

  for (let i = 2; i <= feuille.rowCount; i++) {
    const row = feuille.getRow(i);
    const nom = celluleTexte(row, col.nom);
    const prenom = celluleTexte(row, col.prenom);
    if (!nom && !prenom) continue;

    if (!nom || !prenom) {
      erreurs.push(`Ligne ${i} : nom ou prénom manquant.`);
      continue;
    }
    const nir = nirDeLaLigne(row);
    const matricule = celluleTexte(row, col.matricule) || null;
    const deja = matricule
      ? presents.find((s) => s.matricule && memeMatricule(s.matricule, matricule))
      : presents.find(
          (s) =>
            s.nom.trim().toUpperCase() === nom.toUpperCase() &&
            s.prenom.trim().toLowerCase() === prenom.trim().toLowerCase()
        );
    const contratBrut = celluleTexte(row, col.contrat)
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    const contrat = estContrat(contratBrut)
      ? contratBrut
      : contratBrut.includes("apprentissage")
        ? "apprentissage"
        : null;
    const dureeHebdo = parseFloat(celluleTexte(row, col.duree).replace(",", "."));
    const dateEntree = celluleTexte(row, col.date);

    let salarieId = deja?.id ?? null;
    if (!salarieId) {
      const { data: salarie, error } = await admin
        .from("salaries")
        .insert({
          dossier_id: dossierId,
          matricule,
          nom: nom.toUpperCase(),
          prenom,
          email: celluleTexte(row, col.email) || null,
          date_entree: /^\d{4}-\d{2}-\d{2}$/.test(dateEntree) ? dateEntree : null,
          type_contrat: contrat,
          duree_hebdo: Number.isFinite(dureeHebdo) ? dureeHebdo : null,
          poste: celluleTexte(row, col.poste) || null,
        })
        .select("id")
        .single();
      if (error || !salarie) {
        erreurs.push(`Ligne ${i} (${nom} ${prenom}) : ${error?.message ?? "échec"}`);
        continue;
      }
      salarieId = salarie.id;
      presents.push({
        id: salarie.id,
        nom: nom.toUpperCase(),
        prenom,
        matricule,
      });
    }
    if (!salarieId) continue;
    if (nir) {
      const { error: nirError } = await admin.from("salaries_sensibles").upsert(
        {
          salarie_id: salarieId,
          nir_chiffre: chiffrer(nir),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "salarie_id" }
      );
      if (nirError) {
        erreurs.push(`Ligne ${i} (${nom} ${prenom}) : numéro de sécurité sociale non enregistré.`);
      }
    }
    const soldeErreur = await enregistrerSoldes(admin, dossierId, salarieId, row, colCp, lireNombre);
    if (soldeErreur) {
      erreurs.push(`Ligne ${i} (${nom} ${prenom}) : ${soldeErreur}`);
    } else if (aDesCp(row, colCp, lireNombre)) {
      soldes++;
    }
    importes++;
  }

  await journaliser({
    userId: profile.id,
    action: "import_excel_salaries",
    cibleType: "dossier",
    cibleId: dossierId,
    dossierId,
    details: { importes, soldes, erreurs: erreurs.length },
  });

  return NextResponse.json({ ok: true, importes, soldes, erreurs });
}

function aDesCp(
  row: ExcelJS.Row,
  colCp: Record<string, number | null>,
  lireNombre: (row: ExcelJS.Row, index: number | null) => number | null
): boolean {
  return Object.values(colCp).some((index) => lireNombre(row, index) != null);
}

async function enregistrerSoldes(
  admin: ReturnType<typeof createAdminClient>,
  dossierId: string,
  salarieId: string,
  row: ExcelJS.Row,
  colCp: {
    acquisN: number | null;
    prisN: number | null;
    soldeN: number | null;
    acquisN1: number | null;
    prisN1: number | null;
    soldeN1: number | null;
  },
  lireNombre: (row: ExcelJS.Row, index: number | null) => number | null
): Promise<string | null> {
  const acquisN = lireNombre(row, colCp.acquisN);
  const prisN = lireNombre(row, colCp.prisN);
  const soldeN = lireNombre(row, colCp.soldeN);
  const acquisN1 = lireNombre(row, colCp.acquisN1);
  const prisN1 = lireNombre(row, colCp.prisN1);
  const soldeN1 = lireNombre(row, colCp.soldeN1);
  const rien =
    acquisN == null &&
    prisN == null &&
    soldeN == null &&
    acquisN1 == null &&
    prisN1 == null &&
    soldeN1 == null;
  if (rien) return null;

  const soldeCalcule = (acquis: number | null, pris: number | null, solde: number | null) => {
    if (solde != null) return solde;
    if (acquis == null && pris == null) return null;
    return Math.round(((acquis ?? 0) - (pris ?? 0)) * 100) / 100;
  };
  const restantN = soldeCalcule(acquisN, prisN, soldeN);
  const restantN1 = soldeCalcule(acquisN1, prisN1, soldeN1);
  const acquis =
    acquisN == null && acquisN1 == null ? null : Math.round(((acquisN ?? 0) + (acquisN1 ?? 0)) * 100) / 100;
  const pris =
    prisN == null && prisN1 == null ? null : Math.round(((prisN ?? 0) + (prisN1 ?? 0)) * 100) / 100;
  const restant =
    restantN == null && restantN1 == null
      ? acquis != null || pris != null
        ? Math.round(((acquis ?? 0) - (pris ?? 0)) * 100) / 100
        : null
      : Math.round(((restantN ?? 0) + (restantN1 ?? 0)) * 100) / 100;

  const { error } = await admin.from("soldes_cp").upsert(
    {
      salarie_id: salarieId,
      dossier_id: dossierId,
      acquis,
      pris,
      restant,
      acquis_n: acquisN,
      pris_n: prisN,
      acquis_n1: acquisN1,
      pris_n1: prisN1,
      source: "manuel",
      updated_at: new Date().toISOString(),
    },
    { onConflict: "salarie_id" }
  );
  return error ? "soldes de CP non enregistrés." : null;
}
