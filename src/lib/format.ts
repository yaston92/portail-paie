export const MOIS_FR = [
  "Janvier",
  "Février",
  "Mars",
  "Avril",
  "Mai",
  "Juin",
  "Juillet",
  "Août",
  "Septembre",
  "Octobre",
  "Novembre",
  "Décembre",
];

/** Numéro de matricule, puis nom. Les matricules vides passent à la fin. */
export function comparerSalaries<
  T extends { matricule?: string | null; nom?: string | null; prenom?: string | null },
>(a: T, b: T): number {
  const ma = (a.matricule ?? "").trim();
  const mb = (b.matricule ?? "").trim();
  if (ma && mb) {
    const cmp = ma.localeCompare(mb, "fr", { numeric: true, sensitivity: "base" });
    if (cmp !== 0) return cmp;
  } else if (ma !== mb) {
    return ma ? -1 : 1;
  }
  const nom = (a.nom ?? "").localeCompare(b.nom ?? "", "fr", { sensitivity: "base" });
  if (nom !== 0) return nom;
  return (a.prenom ?? "").localeCompare(b.prenom ?? "", "fr", { sensitivity: "base" });
}

/** Suite de saisie : on part du salarié ouvert, on fait le tour, et on s'arrête juste avant lui. */
export function salarieSuivantBoucle<T extends { id: string }>(
  ordre: T[],
  actuelId: string,
  departId: string | null
): { id: string; depart: string } | null {
  if (ordre.length <= 1) return null;
  const index = ordre.findIndex((s) => s.id === actuelId);
  if (index < 0) return null;
  const origine =
    departId && ordre.some((s) => s.id === departId) ? departId : actuelId;
  const origineIndex = ordre.findIndex((s) => s.id === origine);
  const next = ordre[(index + 1) % ordre.length];
  if (ordre.findIndex((s) => s.id === next.id) === origineIndex) return null;
  return { id: next.id, depart: origine };
}

/** '2026-09-01' -> 'Septembre 2026' */
export function moisLabel(mois: string): string {
  const d = new Date(mois + "T00:00:00");
  return `${MOIS_FR[d.getMonth()]} ${d.getFullYear()}`;
}

/** '2026-09-01' -> '09.2026' (format des noms de fichiers bulletins) */
export function moisFichier(mois: string): string {
  const [y, m] = mois.split("-");
  return `${m}.${y}`;
}

/** '2026-09-01' -> '2026-09' (segment d'URL) */
export function moisVersParam(mois: string): string {
  return mois.slice(0, 7);
}

/** '2026-09' ou '2026-09-01' -> '2026-09-01', sinon null */
export function moisDepuisParam(param: string): string | null {
  if (/^\d{4}-\d{2}-01$/.test(param)) return param;
  if (/^\d{4}-\d{2}$/.test(param)) return `${param}-01`;
  return null;
}

/** Premier jour du mois courant, en 'YYYY-MM-01' */
export function moisCourant(offset = 0): string {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

export function formatDate(date: string | null | undefined): string {
  if (!date) return "-";
  const d = new Date(date + (date.length === 10 ? "T00:00:00" : ""));
  return d.toLocaleDateString("fr-FR");
}

export function formatDateTime(date: string | null | undefined): string {
  if (!date) return "-";
  return new Date(date).toLocaleString("fr-FR", {
    dateStyle: "short",
    timeStyle: "short",
  });
}

/** Date courte (année sur 2 chiffres), ex. 17/08/26. */
export function formatDateCourte(date: string | null | undefined): string {
  if (!date) return "-";
  const d = new Date(date + (date.length === 10 ? "T00:00:00" : ""));
  return d.toLocaleDateString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
  });
}

export function texteChargesPrelevement(charges: {
  montant: number;
  periodicite: "mois" | "trimestre";
  montantTrimestre?: number | null;
}): string {
  const montant = formatMontant(charges.montant);
  if (charges.periodicite === "trimestre") {
    return `${montant} seront prélevés (URSSAF, retraite, prévoyance, mutuelle). Paiement trimestriel, total du trimestre : ${formatMontant(charges.montantTrimestre)}.`;
  }
  return `${montant} seront prélevés ce mois-ci (URSSAF, retraite, prévoyance, mutuelle).`;
}

export function formatMontant(montant: number | null | undefined): string {
  if (montant === null || montant === undefined) return "-";
  return montant.toLocaleString("fr-FR", {
    style: "currency",
    currency: "EUR",
  });
}

export function formatHeures(heures: number | null | undefined): string {
  if (heures === null || heures === undefined) return "-";
  return formaterHeuresMinutes(Number(heures));
}

/** Heures déjà enregistrées, séparées pour les deux cases du formulaire. */
export function partiesHeures(heures: number | null | undefined): {
  heures: string;
  minutes: string;
} {
  if (heures == null || !Number.isFinite(Number(heures)) || Number(heures) <= 0) {
    return { heures: "", minutes: "" };
  }
  const total = Math.round(Number(heures) * 60);
  return {
    heures: String(Math.floor(total / 60)),
    minutes: String(total % 60).padStart(2, "0"),
  };
}

/** Heures et minutes écrites telles quelles. Les minutes vont de 0 à 59. */
export function lireHeuresMinutes(
  heures: string,
  minutes: string
): { valeur: number | null; erreur: string | null } {
  const hBrut = heures.trim();
  const mBrut = minutes.trim();
  if (!hBrut && !mBrut) return { valeur: null, erreur: null };
  if ((hBrut && !/^\d+$/.test(hBrut)) || (mBrut && !/^\d+$/.test(mBrut))) {
    return { valeur: null, erreur: "Indiquez les heures et les minutes en nombres entiers." };
  }
  const h = hBrut ? Number(hBrut) : 0;
  const m = mBrut ? Number(mBrut) : 0;
  if (m > 59) return { valeur: null, erreur: "Les minutes vont de 0 à 59." };
  if (h === 0 && m === 0) return { valeur: null, erreur: null };
  return { valeur: Math.round((h + m / 60) * 100) / 100, erreur: null };
}

/** « 2,5 » ou « 2.5 » → 2.5. Vide ou invalide → null. */
export function parseNombreFr(valeur: string): number | null {
  const brut = valeur.trim().replace(/\s/g, "").replace(",", ".");
  if (!brut) return null;
  const n = Number(brut);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

/** 2.5 → « 2 h 30 min ». Pour la saisie, pas pour le récap collaborateur. */
export function formaterHeuresMinutes(heures: number): string {
  if (!Number.isFinite(heures) || heures <= 0) return "0 h";
  const total = Math.round(heures * 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (m === 0) return `${h} h`;
  if (h === 0) return `${m} min`;
  return `${h} h ${String(m).padStart(2, "0")} min`;
}

/** 9 h 30, stockées 9.5, → « 9.5 h ». Le récap collaborateur est en centièmes. */
export function formaterHeuresCentiemes(heures: number): string {
  if (!Number.isFinite(heures) || heures <= 0) return "0 h";
  const n = Math.round(heures * 100) / 100;
  const texte = n.toFixed(2).replace(/\.?0+$/, "");
  return `${texte} h`;
}

export function nombreVersSaisieFr(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(Number(n))) return "";
  return String(n).replace(".", ",");
}

/** Nom de fichier bulletin : 'OPT - DUPONT Marie 09.2026.pdf' */
export function nomFichierBulletin(
  sigle: string,
  nom: string,
  prenom: string,
  mois: string
): string {
  return `${sigle.toUpperCase()} - ${nom.toUpperCase()} ${prenom} ${moisFichier(mois)}.pdf`;
}

/**
 * Un salarié sorti reste visible sur son mois de sortie (solde de tout compte)
 * et disparaît de la liste active le mois suivant.
 */
export function estPresentSurMois(
  salarie: { date_entree: string | null; date_sortie: string | null },
  mois: string
): boolean {
  const finMois = new Date(mois + "T00:00:00");
  finMois.setMonth(finMois.getMonth() + 1);
  if (salarie.date_entree && new Date(salarie.date_entree) >= finMois) return false;
  if (salarie.date_sortie) {
    const moisSortie = salarie.date_sortie.slice(0, 7);
    if (mois.slice(0, 7) > moisSortie) return false;
  }
  return true;
}

/** En-tête Excel : minuscules, sans accent, ponctuation et espaces unifiés. */
export function normaliserEntete(entete: string): string {
  return entete
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Clé NIR : 97 − (les 13 caractères mod 97). 2A vaut 19, 2B vaut 18. */
export function cleNir(racine13: string): number | null {
  const racine = racine13.toUpperCase();
  if (racine.length !== 13) return null;
  const dep = racine.slice(5, 7);
  const numerique =
    dep === "2A"
      ? `${racine.slice(0, 5)}19${racine.slice(7)}`
      : dep === "2B"
        ? `${racine.slice(0, 5)}18${racine.slice(7)}`
        : racine;
  if (!/^\d+$/.test(numerique)) return null;
  return 97 - Number(BigInt(numerique) % BigInt(97));
}

/**
 * NIR lu dans une cellule : 13 caractères, ou 15 avec la clé.
 * Une clé fausse ne bloque pas : le numéro est gardé avec un avertissement.
 * Une cellule vide donne null, sans avertissement.
 */
export function normaliserNir(brut: string): { nir: string | null; avertissement: string | null } {
  if (!brut || !brut.trim()) return { nir: null, avertissement: null };
  let s = brut.trim().toUpperCase().replace(/[\s\u00a0\u202f]/g, "");
  const sci = s.match(/^([0-9]+)(?:[.,]([0-9]+))?E\+?([0-9]+)$/i);
  if (sci) {
    const chiffres = `${sci[1] ?? ""}${sci[2] ?? ""}`;
    const exp = Number(sci[3]);
    const zeros = exp - (sci[2] ?? "").length;
    if (!Number.isFinite(exp) || zeros < 0 || chiffres.length < 13) {
      return { nir: null, avertissement: "NIR non reconnu" };
    }
    s = chiffres + "0".repeat(zeros);
  } else {
    s = s.replace(/[.,]0+$/, "");
    s = s.replace(/[\s.\u00a0\u202f\-/]/g, "").replace(/[^0-9AB]/g, "");
  }
  const forme =
    /^[123478][0-9]{12}([0-9]{2})?$/.test(s) || /^[12][0-9]{4}2[AB][0-9]{6}([0-9]{2})?$/.test(s);
  if (!forme) return { nir: null, avertissement: "NIR non reconnu" };
  if (s.length === 15) {
    const cle = cleNir(s.slice(0, 13));
    if (cle == null || cle !== Number(s.slice(13))) {
      return { nir: s, avertissement: "NIR à vérifier" };
    }
  }
  return { nir: s, avertissement: null };
}

/**
 * NIR canonique : 13 caractères (ou 15 avec la clé), chiffres,
 * ou département corse 2A / 2B. Accepte les espaces, points, tirets
 * et la notation scientifique qu'Excel produit sur un grand nombre.
 * Retourne null si le format n'est pas reconnu. Une clé fausse est conservée.
 */
export function nirCanonique(nir: string): string | null {
  return normaliserNir(nir).nir;
}

/** En-tête Excel d'un numéro de sécurité sociale (NIR, N° S.S., N° sécu, N.I.R…). */
export function estEnteteNir(entete: string): boolean {
  const h = normaliserEntete(entete);
  if (!h) return false;
  const compact = h.replace(/ /g, "");
  const compacts = new Set([
    "nir",
    "nss",
    "noss",
    "nosecu",
    "numsecu",
    "numerosecu",
    "insee",
    "securitesociale",
    "numerodesecuritesociale",
    "numsecuritesociale",
    "nossociale",
  ]);
  if (compacts.has(compact)) return true;
  if (h.includes("securite sociale") || h.includes("secu") || h.includes("insee")) return true;
  const tokens = h.split(" ").filter(Boolean);
  if (tokens.some((t) => t === "nir" || t === "nss" || t === "ss" || t === "secu")) return true;
  return /^(n|no|num|numero) s s$/.test(h);
}

/** Les 13 premiers caractères, clé exclue : c'est eux qui identifient la personne. */
export function racineNir(nir: string): string | null {
  const c = nirCanonique(nir);
  return c ? c.slice(0, 13) : null;
}

/** Validation d'un NIR (13 ou 15 caractères, clé non vérifiée, Corse acceptée). */
export function nirValide(nir: string): boolean {
  return nirCanonique(nir) !== null;
}
