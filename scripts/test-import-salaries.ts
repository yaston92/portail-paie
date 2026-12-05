/**
 * Lecture Excel des salariés : NIR, matricule, formules.
 *   npx tsx scripts/test-import-salaries.ts
 */
import fs from "fs";
import ExcelJS from "exceljs";
import { normaliserNir } from "../src/lib/format";
import {
  colonneNir,
  ligneEntete,
  lireCellule,
  lireTitres,
  nettoyerMatricule,
  trouverColonne,
} from "../src/lib/import-excel";

function assert(cond: unknown, message: string) {
  if (!cond) {
    console.error("ÉCHEC :", message);
    process.exitCode = 1;
  } else {
    console.log("OK :", message);
  }
}

async function main() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Salariés");
  ws.addRow(["Export du cabinet"]);
  ws.addRow([
    "Matricule",
    "Nom",
    "Prénom",
    "N.I.R",
    "Durée hebdo",
    "Solde CP",
  ]);
  const ligne = ws.addRow([
    "         8",
    "DUPONT",
    "Marie",
    "105127862133173",
    { formula: "35+0", result: 35 },
    { formula: "12.5-1", result: 11.5 },
  ]);
  ligne.getCell(4).numFmt = "@";
  const vide = ws.addRow(["9", "MARTIN", "Paul", "", 35, null]);
  const sansCache = ws.addRow(["10", "BERNARD", "Luc", { formula: "A1" }, { formula: "1+1" }, null]);

  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const lu = new ExcelJS.Workbook();
  await lu.xlsx.load(buf);
  const feuille = lu.worksheets[0];
  const entete = ligneEntete(feuille);
  assert(entete === 2, `en-tête en ligne 2 (obtenu : ${entete})`);
  const titres = lireTitres(feuille.getRow(entete));
  assert(titres[3] === "n i r" || titres[3] === "nir", `titre NIR lu (obtenu : ${titres[3]})`);

  const donnees = feuille.getRow(3);
  assert(nettoyerMatricule(lireCellule(donnees.getCell(1)).texte) === "8", "matricule trimé");
  assert(normaliserNir(lireCellule(donnees.getCell(4)).texte).nir === "105127862133173", "NIR texte relu");
  assert(lireCellule(donnees.getCell(5)).texte === "35", "durée = résultat de formule");
  assert(lireCellule(donnees.getCell(6)).texte === "11.5", "solde CP = résultat de formule");
  assert(normaliserNir(lireCellule(feuille.getRow(4).getCell(4)).texte).nir === null, "NIR vide");
  assert(lireCellule(feuille.getRow(5).getCell(5)).formuleSansCache, "formule sans cache signalée");
  void vide;
  void sansCache;

  const liste =
    process.env.LISTE_SALARIES ?? "/Users/yassiryamani/Downloads/LISTE.xlsx";
  if (fs.existsSync(liste)) {
    const reel = new ExcelJS.Workbook();
    await reel.xlsx.readFile(liste);
    const feuille = reel.worksheets[0];
    const entete = ligneEntete(feuille);
    const titres = lireTitres(feuille.getRow(entete), 40);
    const colNom = trouverColonne(titres, ["nom"], 2)!;
    const colNir = colonneNir(titres);
    const avec: string[] = [];
    const sans: string[] = [];
    for (let i = entete + 1; i <= feuille.rowCount; i++) {
      const row = feuille.getRow(i);
      const nom = lireCellule(row.getCell(colNom)).texte;
      if (!nom) continue;
      const nir = colNir ? normaliserNir(lireCellule(row.getCell(colNir)).texte).nir : null;
      (nir ? avec : sans).push(nom);
    }
    const attenduAvec = ["CHARLES", "HAZOUT", "BOUSSANA", "MAYO MAKOMBO", "ABDOU"];
    const attenduSans = ["ASSANGA", "PORAN", "MD MAHMUD", "KNIS"];
    assert(avec.length + sans.length === 9, `9 salariés (obtenu : ${avec.length + sans.length})`);
    assert(
      attenduAvec.every((n) => avec.includes(n)) && avec.length === 5,
      `5 NIR lus (obtenu : ${avec.join(", ")})`
    );
    assert(
      attenduSans.every((n) => sans.includes(n)) && sans.length === 4,
      `4 sans NIR (obtenu : ${sans.join(", ")})`
    );
  }

  console.log(process.exitCode === 1 ? "\nDes tests ont échoué." : "\nTous les tests passent.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
