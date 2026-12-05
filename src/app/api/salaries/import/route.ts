import { NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { getApiProfile, cabinetPeutAccederDossier } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { chiffrer } from "@/lib/crypto";
import { journaliser } from "@/lib/audit";
import { normaliserNir } from "@/lib/format";
import {
  colonneNir,
  ligneEntete,
  lireCellule,
  lireNombreCellule,
  lireTitres,
  nettoyerMatricule,
  trouverColonne,
} from "@/lib/import-excel";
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

  const modeBrut = String(form.get("mode") ?? "");
  const mode: "ajouter" | "ecraser" | "fusion" =
    modeBrut === "ajouter" || modeBrut === "ecraser" ? modeBrut : "fusion";

  const admin = createAdminClient();
  let importes = 0;
  let ajoutes = 0;
  let remplaces = 0;
  let ignores = 0;
  let retires = 0;
  let conserves = 0;
  let soldes = 0;
  let nirImportes = 0;
  const erreurs: string[] = [];
  const avertissements: string[] = [];
  const vus = new Set<string>();

  const enteteIndex = ligneEntete(feuille);
  const titres = lireTitres(feuille.getRow(enteteIndex), 40);
  const aUnEntete = titres.some(
    (h) => h === "nom" || h.startsWith("nom ") || h === "prenom" || h === "matricule" || h.includes("securite")
  );

  function celluleTexte(row: ExcelJS.Row, index: number | null): string {
    if (!index) return "";
    return lireCellule(row.getCell(index)).texte;
  }

  const col = aUnEntete
    ? {
        matricule: trouverColonne(titres, ["matricule"], 1),
        nom: trouverColonne(titres, ["nom de famille", "nom"], 2),
        prenom: trouverColonne(titres, ["prenom"], 3),
        email: trouverColonne(titres, ["email", "e mail", "mail", "courriel"], 4),
        nir: colonneNir(titres),
        date: trouverColonne(titres, ["date d entree", "date entree", "entree"], 6),
        contrat: trouverColonne(titres, ["type de contrat", "contrat"], 7),
        duree: trouverColonne(titres, ["duree hebdo", "duree", "horaire"], 8),
        poste: trouverColonne(titres, ["poste", "emploi", "fonction"], 9),
      }
    : {
        matricule: 1,
        nom: 2,
        prenom: 3,
        email: 4,
        nir: colonneNir(titres) ?? 5,
        date: 6,
        contrat: 7,
        duree: 8,
        poste: 9,
      };

  function colonneExacte(alias: string[]): number | null {
    for (let i = 0; i < titres.length; i++) {
      if (titres[i] && alias.includes(titres[i])) return i + 1;
    }
    return null;
  }

  const colCp = {
    acquisN: colonneExacte(["cp n acquis", "cp acquis n", "acquis n", "conges n acquis"]),
    prisN: colonneExacte(["cp n pris", "cp pris n", "pris n", "conges n pris"]),
    soldeN: colonneExacte(["cp n solde", "cp solde n", "solde n", "conges n solde", "solde cp"]),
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

  function lireNir(row: ExcelJS.Row, ligne: number): { nir: string | null; avertissement: string | null } {
    const index = col.nir;
    if (!index) return { nir: null, avertissement: null };
    const lu = lireCellule(row.getCell(index));
    if (lu.formuleSansCache && !lu.texte) {
      return { nir: null, avertissement: `Ligne ${ligne} : NIR, formule sans valeur calculée.` };
    }
    const resultat = normaliserNir(lu.texte);
    if (!lu.texte) return { nir: null, avertissement: null };
    if (!resultat.nir) {
      return {
        nir: null,
        avertissement: `Ligne ${ligne} : NIR non reconnu (${lu.texte.length} caractères lus).`,
      };
    }
    if (resultat.avertissement) {
      return { nir: resultat.nir, avertissement: `Ligne ${ligne} : ${resultat.avertissement}.` };
    }
    return { nir: resultat.nir, avertissement: null };
  }

  function lireNombre(row: ExcelJS.Row, index: number | null): number | null {
    if (!index) return null;
    const lu = lireCellule(row.getCell(index));
    if (lu.formuleSansCache && !lu.texte) return null;
    return lireNombreCellule(row.getCell(index));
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

  if (aUnEntete && !col.nir) {
    avertissements.push("Colonne NIR introuvable : aucun numéro de sécurité sociale n'a été lu.");
  }

  function memeMatricule(a: string, b: string): boolean {
    return a.trim().localeCompare(b.trim(), "fr", { numeric: true, sensitivity: "base" }) === 0;
  }

  for (let i = enteteIndex + 1; i <= feuille.rowCount; i++) {
    const row = feuille.getRow(i);
    const nom = celluleTexte(row, col.nom);
    const prenom = celluleTexte(row, col.prenom);
    if (!nom && !prenom) continue;

    if (!nom || !prenom) {
      erreurs.push(`Ligne ${i} : nom ou prénom manquant.`);
      continue;
    }
    const matricule = nettoyerMatricule(celluleTexte(row, col.matricule));
    const deja = matricule
      ? presents.find((s) => s.matricule && memeMatricule(s.matricule, matricule))
      : presents.find(
          (s) =>
            s.nom.trim().toUpperCase() === nom.toUpperCase() &&
            s.prenom.trim().toLowerCase() === prenom.trim().toLowerCase()
        );
    if (mode === "ajouter" && deja) {
      ignores++;
      continue;
    }
    const lectureNir = lireNir(row, i);
    const nir = lectureNir.nir;
    if (lectureNir.avertissement) {
      if (lectureNir.avertissement.includes("à vérifier")) avertissements.push(lectureNir.avertissement);
      else erreurs.push(lectureNir.avertissement);
    }
    const dureeLu = col.duree ? lireCellule(row.getCell(col.duree)) : null;
    if (dureeLu?.formuleSansCache && !dureeLu.texte) {
      avertissements.push(`Ligne ${i} : durée hebdo, formule sans valeur calculée.`);
    }
    const contratBrut = celluleTexte(row, col.contrat)
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    const contrat = estContrat(contratBrut)
      ? contratBrut
      : contratBrut.includes("apprentissage")
        ? "apprentissage"
        : null;
    const dureeHebdo = lireNombre(row, col.duree);
    const dateEntree = celluleTexte(row, col.date);
    const email = celluleTexte(row, col.email) || null;
    const poste = celluleTexte(row, col.poste) || null;
    const dateEntreeSql = /^\d{4}-\d{2}-\d{2}$/.test(dateEntree) ? dateEntree : null;

    let salarieId = deja?.id ?? null;
    if (!salarieId) {
      const { data: salarie, error } = await admin
        .from("salaries")
        .insert({
          dossier_id: dossierId,
          matricule,
          nom: nom.toUpperCase(),
          prenom,
          email,
          date_entree: dateEntreeSql,
          type_contrat: contrat,
          duree_hebdo: dureeHebdo,
          poste,
        })
        .select("id")
        .single();
      if (error || !salarie) {
        erreurs.push(`Ligne ${i} (${nom} ${prenom}) : ${error?.message ?? "échec"}`);
        continue;
      }
      salarieId = salarie.id;
      ajoutes++;
      presents.push({
        id: salarie.id,
        nom: nom.toUpperCase(),
        prenom,
        matricule,
      });
    } else if (mode === "ecraser") {
      vus.add(salarieId);
      const { error: majError } = await admin
        .from("salaries")
        .update({
          matricule,
          nom: nom.toUpperCase(),
          prenom,
          email,
          date_entree: dateEntreeSql,
          type_contrat: contrat,
          duree_hebdo: dureeHebdo,
          poste,
          statut: "actif",
          date_sortie: null,
          motif_sortie: null,
        })
        .eq("id", salarieId)
        .eq("dossier_id", dossierId);
      if (majError) {
        erreurs.push(`Ligne ${i} (${nom} ${prenom}) : ${majError.message}`);
        continue;
      }
      if (deja) {
        deja.nom = nom.toUpperCase();
        deja.prenom = prenom;
        deja.matricule = matricule;
      }
      remplaces++;
      if (col.nir && !nir) {
        await admin.from("salaries_sensibles").delete().eq("salarie_id", salarieId);
      }
    } else if (matricule && (deja?.matricule ?? "").trim() !== matricule) {
      await admin.from("salaries").update({ matricule }).eq("id", salarieId);
      if (deja) deja.matricule = matricule;
    }
    if (!salarieId) continue;
    vus.add(salarieId);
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
      } else {
        nirImportes++;
      }
    }
    for (const index of Object.values(colCp)) {
      if (!index) continue;
      const lu = lireCellule(row.getCell(index));
      if (lu.formuleSansCache && !lu.texte) {
        avertissements.push(`Ligne ${i} : solde de CP, formule sans valeur calculée.`);
        break;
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

  if (mode === "ecraser" && importes === 0) {
    avertissements.push(
      "Aucun salarié lu dans le fichier : la liste actuelle n'a pas été modifiée."
    );
  } else if (mode === "ecraser") {
    const idsAbsents = presents.filter((s) => !vus.has(s.id)).map((s) => s.id);
    if (idsAbsents.length > 0) {
      const gardes = new Set<string>();
      const { data: avecBulletins, error: errBulletins } = await admin
        .from("bulletins")
        .select("salarie_id")
        .in("salarie_id", idsAbsents);
      const { data: avecProfil, error: errProfils } = await admin
        .from("profiles")
        .select("salarie_id")
        .in("salarie_id", idsAbsents);
      if (errBulletins || errProfils) {
        avertissements.push(
          "Les salariés absents du fichier n'ont pas été retirés : vérification des bulletins impossible."
        );
      } else {
        for (const row of avecBulletins ?? []) {
          if (row.salarie_id) gardes.add(row.salarie_id);
        }
        for (const row of avecProfil ?? []) {
          if (row.salarie_id) gardes.add(row.salarie_id);
        }
        const aSupprimer = idsAbsents.filter((id) => !gardes.has(id));
        conserves = gardes.size;
        if (aSupprimer.length > 0) {
          const { error } = await admin
            .from("salaries")
            .delete()
            .in("id", aSupprimer)
            .eq("dossier_id", dossierId);
          if (error) {
            conserves += aSupprimer.length;
            avertissements.push(
              "Certains salariés absents du fichier n'ont pas pu être retirés."
            );
          } else {
            retires = aSupprimer.length;
          }
        }
      }
    }
  }

  await journaliser({
    userId: profile.id,
    action: "import_excel_salaries",
    cibleType: "dossier",
    cibleId: dossierId,
    dossierId,
    details: {
      mode,
      importes,
      ajoutes,
      remplaces,
      ignores,
      retires,
      conserves,
      soldes,
      nir: nirImportes,
      erreurs: erreurs.length,
      avertissements: avertissements.length,
    },
  });

  return NextResponse.json({
    ok: true,
    mode,
    importes,
    ajoutes,
    remplaces,
    ignores,
    retires,
    conserves,
    soldes,
    nir: nirImportes,
    erreurs,
    avertissements,
  });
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
