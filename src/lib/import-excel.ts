import ExcelJS from "exceljs";
import { estEnteteNir, normaliserEntete, normaliserNir } from "@/lib/format";

/** Nombre Excel en texte, sans notation scientifique. */
export function texteSansScientifique(valeur: number): string {
  if (!Number.isFinite(valeur)) return "";
  if (Number.isSafeInteger(valeur)) return String(Math.trunc(valeur));
  return valeur.toFixed(8).replace(/\.?0+$/, "");
}

/** Valeur affichée d'une cellule, résultat de formule compris. Jamais la formule elle-même. */
export function valeurCalculee(val: ExcelJS.CellValue): { texte: string; formuleSansCache: boolean } {
  if (val === null || val === undefined) return { texte: "", formuleSansCache: false };
  if (val instanceof Date) return { texte: val.toISOString().slice(0, 10), formuleSansCache: false };
  if (typeof val === "number") return { texte: texteSansScientifique(val), formuleSansCache: false };
  if (typeof val === "string") return { texte: val.trim(), formuleSansCache: false };
  if (typeof val === "boolean") return { texte: val ? "1" : "0", formuleSansCache: false };
  if (typeof val === "object") {
    if ("richText" in val && Array.isArray(val.richText)) {
      return {
        texte: val.richText.map((part) => part.text ?? "").join("").trim(),
        formuleSansCache: false,
      };
    }
    if ("formula" in val || "sharedFormula" in val) {
      const result = "result" in val ? val.result : undefined;
      if (result === undefined || result === null || result === "") {
        return { texte: "", formuleSansCache: true };
      }
      return valeurCalculee(result as ExcelJS.CellValue);
    }
    if ("result" in val && val.result !== undefined && val.result !== null) {
      return valeurCalculee(val.result as ExcelJS.CellValue);
    }
    if ("text" in val && val.text != null) {
      return { texte: String(val.text).trim(), formuleSansCache: false };
    }
    if ("error" in val) return { texte: "", formuleSansCache: false };
  }
  return { texte: "", formuleSansCache: false };
}

/** Texte de la cellule. Si l'affichage est un NIR et pas la valeur brute, on garde l'affichage. */
export function lireCellule(cell: ExcelJS.Cell): { texte: string; formuleSansCache: boolean } {
  const depuis = valeurCalculee(cell.value);
  const affiche = (cell.text ?? "").trim();
  if (depuis.formuleSansCache && affiche && !affiche.startsWith("=")) {
    return { texte: affiche, formuleSansCache: false };
  }
  if (!depuis.texte) return { texte: affiche, formuleSansCache: depuis.formuleSansCache };
  if (normaliserNir(affiche).nir && !normaliserNir(depuis.texte).nir) {
    return { texte: affiche, formuleSansCache: false };
  }
  return depuis;
}

export function lireTitres(row: ExcelJS.Row, largeur = 40): string[] {
  const n = Math.max(row.cellCount, largeur);
  const titres: string[] = [];
  for (let c = 1; c <= n; c++) {
    titres.push(normaliserEntete(lireCellule(row.getCell(c)).texte));
  }
  return titres;
}

/** La ligne d'en-têtes n'est pas toujours la première (ligne de titre au-dessus). */
export function ligneEntete(feuille: ExcelJS.Worksheet): number {
  const max = Math.min(Math.max(feuille.rowCount, 1), 8);
  for (let r = 1; r <= max; r++) {
    const titres = lireTitres(feuille.getRow(r), 30);
    if (
      titres.some(
        (h) => h === "nom" || h === "prenom" || h === "matricule" || estEnteteNir(h)
      )
    ) {
      return r;
    }
  }
  return 1;
}

export function trouverColonne(titres: string[], alias: string[], defaut: number | null): number | null {
  for (let i = 0; i < titres.length; i++) {
    const h = titres[i];
    if (!h) continue;
    if (alias.some((a) => h === a || (a.length >= 8 && h.includes(a)))) return i + 1;
  }
  return defaut;
}

export function colonneNir(titres: string[]): number | null {
  for (let i = 0; i < titres.length; i++) {
    if (estEnteteNir(titres[i] ?? "")) return i + 1;
  }
  return null;
}

/** Espaces en trop, y compris devant : «         8 » devient « 8 ». */
export function nettoyerMatricule(valeur: string): string | null {
  const texte = valeur.trim();
  return texte || null;
}

export function lireNombreCellule(cell: ExcelJS.Cell): number | null {
  const lu = lireCellule(cell);
  const brut = lu.texte.replace(/\s/g, "").replace(",", ".");
  if (!brut) return null;
  const n = Number(brut);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}
