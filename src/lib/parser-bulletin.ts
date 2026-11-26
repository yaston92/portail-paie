import { nirCanonique, racineNir } from "@/lib/format";
import {
  lirePagesPositionnees,
  type GlypheBulletin,
  type PagePositionnee,
  type SalarieAppariable,
  type SegmentDetecte,
} from "@/lib/pdf-bulletins";

/**
 * Lecture d'un bulletin Cegid Quadra Paie (Microsoft Print to PDF).
 * Une page = un salarié. Les glyphes en gras sont écrits deux fois :
 * on les retire avant de découper la page en zones.
 */

export interface CompteursCp {
  acquis: number | null;
  pris: number | null;
  solde: number | null;
}

export interface BulletinLu {
  page: number;
  periode: string | null;
  siret: string | null;
  matricule: string | null;
  nir: string | null;
  civilite: string | null;
  nom: string | null;
  prenom: string | null;
  cp: { n1: CompteursCp; n: CompteursCp } | null;
  salarieId: string | null;
  statut: string;
  erreurs: string[];
  /** La page contient du texte sélectionnable. */
  aDuTexte: boolean;
}

const NOM_RE =
  /^(M\.?|MME\.?|Mme\.?|MLLE\.?|Mlle\.?)\s+([A-ZÀ-Ÿ' -]+?)\s+([A-ZÀ-Ÿ][a-zà-ÿ'-]+(?:[ -][A-ZÀ-Ÿ][a-zà-ÿ'-]+)*)$/;
const CP_RE =
  /(Acquis|Total pris|Solde)\s*:\s*(-?\d+[.,]\d+)\s*\/\s*(-?\d+[.,]\d+)/i;

interface Ligne {
  y: number;
  x: number;
  texte: string;
}

function memeTaille(a: number, b: number): boolean {
  if (a <= 0 || b <= 0) return true;
  return Math.abs(a - b) < 0.5;
}

/** Retire un glyphe identique décalé de moins de 1 pt (gras imprimé deux fois). */
export function dedoublonnerGlyphes(glyphes: GlypheBulletin[]): GlypheBulletin[] {
  const gardes: GlypheBulletin[] = [];
  const tries = [...glyphes].sort((a, b) => a.y - b.y || a.x - b.x);
  for (const g of tries) {
    const doublon = gardes.some(
      (k) =>
        k.str === g.str &&
        memeTaille(k.hauteur, g.hauteur) &&
        Math.abs(k.x - g.x) < 1 &&
        Math.abs(k.y - g.y) < 1
    );
    if (!doublon) gardes.push(g);
  }
  return gardes;
}

/**
 * Le gras est parfois fusionné en une seule chaîne « MM AADD… ».
 * On ne réduit que si chaque lettre est écrite deux fois de suite.
 */
export function reduireSiDoublon(texte: string): { texte: string; reduit: boolean } {
  const lettres = texte.replace(/\s/g, "");
  if (lettres.length < 4 || lettres.length % 2 !== 0) return { texte, reduit: false };
  for (let i = 0; i < lettres.length; i += 2) {
    if (lettres[i] !== lettres[i + 1]) return { texte, reduit: false };
  }
  let out = "";
  for (let i = 0; i < texte.length; ) {
    if (i + 1 < texte.length && texte[i] === texte[i + 1]) {
      out += texte[i];
      i += 2;
    } else {
      out += texte[i];
      i += 1;
    }
  }
  return { texte: out, reduit: true };
}

/** Deux paires de lettres identiques d'affilée : la suppression des doublons a échoué. */
export function lettresEncoreDoublees(valeur: string): boolean {
  return /([A-Za-zÀ-ÿ])\1([A-Za-zÀ-ÿ])\2/.test(valeur);
}

function lignesDepuisGlyphes(glyphes: GlypheBulletin[], hauteurPage: number): Ligne[] {
  interface Car {
    c: string;
    x: number;
    y: number;
    h: number;
    item: number;
  }
  const cars: Car[] = [];
  glyphes.forEach((g, item) => {
    const chars = [...g.str];
    const pas = chars.length > 0 && g.largeur > 0 ? g.largeur / chars.length : 0;
    const y = hauteurPage - g.y;
    chars.forEach((c, i) => {
      cars.push({ c, x: g.x + i * pas, y, h: g.hauteur, item });
    });
  });
  cars.sort((a, b) => a.y - b.y || a.x - b.x);

  const gardes: Car[] = [];
  for (const car of cars) {
    const doublon = gardes.some(
      (k) =>
        k.c === car.c &&
        memeTaille(k.h, car.h) &&
        Math.abs(k.x - car.x) < 1 &&
        Math.abs(k.y - car.y) < 1
    );
    if (!doublon) gardes.push(car);
  }

  const groupes: Car[][] = [];
  for (const car of gardes) {
    const dernier = groupes[groupes.length - 1];
    if (dernier && Math.abs(car.y - dernier[0].y) <= 2) dernier.push(car);
    else groupes.push([car]);
  }

  return groupes.map((groupe) => {
    groupe.sort((a, b) => a.x - b.x);
    let texte = "";
    for (let i = 0; i < groupe.length; i++) {
      if (i > 0 && groupe[i].item !== groupe[i - 1].item && groupe[i].x - groupe[i - 1].x > 1.2) {
        texte += " ";
      }
      texte += groupe[i].c;
    }
    return {
      y: groupe[0].y,
      x: groupe[0].x,
      texte: texte.replace(/[ \t]+/g, " ").trim(),
    };
  });
}

function nombre(valeur: string): number {
  return Math.round(parseFloat(valeur.replace(",", ".")) * 100) / 100;
}

function controlerSolde(bloc: CompteursCp, libelle: string, erreurs: string[]) {
  if (bloc.acquis == null || bloc.pris == null || bloc.solde == null) return;
  if (Math.abs(bloc.acquis - bloc.pris - bloc.solde) > 0.01) {
    erreurs.push(`Le solde ${libelle} ne correspond pas à acquis − pris`);
  }
}

function lireCompteurs(lignes: Ligne[], erreurs: string[]): BulletinLu["cp"] {
  const trouve = new Map<string, [number, number]>();
  for (const ligne of lignes) {
    const m = reduireSiDoublon(ligne.texte).texte.match(CP_RE);
    if (!m?.[1] || !m[2] || !m[3]) continue;
    const a = nombre(m[2]);
    const b = nombre(m[3]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    trouve.set(m[1].toLowerCase(), [a, b]);
  }
  if (!trouve.has("acquis") && !trouve.has("total pris") && !trouve.has("solde")) return null;
  const acquis = trouve.get("acquis");
  const pris = trouve.get("total pris");
  const solde = trouve.get("solde");
  const n1: CompteursCp = {
    acquis: acquis?.[0] ?? null,
    pris: pris?.[0] ?? null,
    solde: solde?.[0] ?? null,
  };
  const n: CompteursCp = {
    acquis: acquis?.[1] ?? null,
    pris: pris?.[1] ?? null,
    solde: solde?.[1] ?? null,
  };
  controlerSolde(n1, "CP N-1", erreurs);
  controlerSolde(n, "CP N", erreurs);
  return { n1, n };
}

/** Majuscules, sans accents, espaces et tirets équivalents. */
export function identiteCle(nom: string, prenom: string): string {
  return `${nom} ${prenom}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/['’]/g, "")
    .replace(/[-‐‑–—]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function matriculesEgaux(a: string, b: string): boolean {
  const na = a.trim();
  const nb = b.trim();
  if (/^\d+$/.test(na) && /^\d+$/.test(nb)) {
    return String(parseInt(na, 10)) === String(parseInt(nb, 10));
  }
  return na.toUpperCase() === nb.toUpperCase();
}

function nirEgaux(a: string, b: string): boolean {
  const ca = nirCanonique(a);
  const cb = nirCanonique(b);
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  const ra = racineNir(ca);
  const rb = racineNir(cb);
  if (!ra || ra !== rb) return false;
  if (ca.length === 15 && cb.length === 15) return false;
  return true;
}

export function parserPageBulletin(page: PagePositionnee, numero: number): BulletinLu {
  const erreurs: string[] = [];
  const glyphes = dedoublonnerGlyphes(page.glyphes.filter((g) => g.str.trim()));
  const aDuTexte = glyphes.length > 0;
  const yTop = (g: GlypheBulletin) => page.hauteur - g.y;
  const lignesNom = lignesDepuisGlyphes(
    glyphes.filter((g) => g.x > page.largeur * 0.5 && yTop(g) >= 95 && yTop(g) <= 200),
    page.hauteur
  );
  const lignesCp = lignesDepuisGlyphes(
    glyphes.filter((g) => g.x <= page.largeur * 0.5 && yTop(g) >= 95 && yTop(g) <= 200),
    page.hauteur
  );
  const tout = lignesDepuisGlyphes(glyphes, page.hauteur)
    .map((l) => reduireSiDoublon(l.texte).texte)
    .join("\n");

  let civilite: string | null = null;
  let nom: string | null = null;
  let prenom: string | null = null;
  for (const ligne of lignesNom) {
    const m = reduireSiDoublon(ligne.texte).texte.match(NOM_RE);
    if (!m?.[1] || !m[2] || !m[3]) continue;
    civilite = m[1];
    nom = m[2].replace(/\s+/g, " ").trim();
    prenom = m[3].replace(/\s+/g, " ").trim();
    break;
  }
  if ((nom && lettresEncoreDoublees(nom)) || (prenom && lettresEncoreDoublees(prenom))) {
    erreurs.push("La suppression des lettres en double a échoué");
  }

  const matricule = tout.match(/Matricule\s*:\s*(\d+)/i)?.[1] ?? null;
  const nirBrut = tout.match(/No\s*S[ée]cu\.?\s*:?\s*(\d{13,15})/i)?.[1] ?? null;
  const nir = nirBrut ? nirCanonique(nirBrut) : null;
  const siret = tout.match(/Siret\s*:?\s*(\d{14})/i)?.[1] ?? null;
  const periode = tout.match(/P[eé]riode\s*:\s*(\p{L}+ \d{4})/iu)?.[1] ?? null;

  return {
    page: numero,
    periode,
    siret,
    matricule,
    nir,
    civilite,
    nom,
    prenom,
    cp: lireCompteurs(lignesCp, erreurs),
    salarieId: null,
    statut: "",
    erreurs,
    aDuTexte,
  };
}

function statutDe(bulletin: BulletinLu, salarieId: string | null): string {
  const morceaux = [
    salarieId ? "" : "à affecter manuellement",
    bulletin.cp ? "" : "pas de compteur CP sur le bulletin",
  ].filter(Boolean);
  return morceaux.join(" · ") || "lu";
}

/**
 * 1) NIR exact, 2) matricule + SIRET de l'employeur, 3) nom et prénom ensemble.
 * Une correspondance ambiguë n'est pas retenue, et le nom de famille seul ne suffit pas.
 */
export function affecterBulletin(
  bulletin: BulletinLu,
  salaries: SalarieAppariable[],
  siretEmployeur: string | null
): BulletinLu {
  let salarieId: string | null = null;

  if (bulletin.nir) {
    const hits = salaries.filter((s) => s.nir && nirEgaux(s.nir, bulletin.nir!));
    if (hits.length > 1) return { ...bulletin, salarieId: null, statut: statutDe(bulletin, null) };
    if (hits.length === 1) salarieId = hits[0].id;
  }

  const siretPage = (bulletin.siret ?? "").replace(/\D/g, "");
  const siretDossier = (siretEmployeur ?? "").replace(/\D/g, "");
  if (!salarieId && bulletin.matricule && siretPage.length === 14 && siretPage === siretDossier) {
    const hits = salaries.filter(
      (s) => s.matricule && matriculesEgaux(s.matricule, bulletin.matricule!)
    );
    if (hits.length > 1) return { ...bulletin, salarieId: null, statut: statutDe(bulletin, null) };
    if (hits.length === 1) salarieId = hits[0].id;
  }

  if (!salarieId && bulletin.nom && bulletin.prenom) {
    const cle = identiteCle(bulletin.nom, bulletin.prenom);
    const hits = salaries.filter((s) => identiteCle(s.nom, s.prenom) === cle);
    if (hits.length === 1) salarieId = hits[0].id;
  }

  return { ...bulletin, salarieId, statut: statutDe(bulletin, salarieId) };
}

export function segmentDepuisBulletin(bulletin: BulletinLu): SegmentDetecte {
  const cp = bulletin.cp;
  const somme = (a: number | null | undefined, b: number | null | undefined) => {
    if (a == null && b == null) return null;
    return Math.round(((a ?? 0) + (b ?? 0)) * 100) / 100;
  };
  const qui = [bulletin.civilite, bulletin.nom, bulletin.prenom].filter(Boolean).join(" ");
  return {
    pageDebut: bulletin.page,
    pageFin: bulletin.page,
    salarieId: bulletin.salarieId,
    cpAcquis: cp ? somme(cp.n1.acquis, cp.n.acquis) : null,
    cpPris: cp ? somme(cp.n1.pris, cp.n.pris) : null,
    cpRestant: cp ? somme(cp.n1.solde, cp.n.solde) : null,
    cpAcquisN1: cp?.n1.acquis ?? null,
    cpAcquisN: cp?.n.acquis ?? null,
    cpPrisN1: cp?.n1.pris ?? null,
    cpPrisN: cp?.n.pris ?? null,
    texteApercu: [qui, bulletin.statut, ...bulletin.erreurs].filter(Boolean).join(" · ").slice(0, 280),
  };
}

/** Lit chaque page et l'affecte. Tableau vide si le PDF n'a pas de texte. */
export async function lireEtAffecterBulletins(
  pdf: Buffer,
  salaries: SalarieAppariable[],
  siretEmployeur: string | null
): Promise<BulletinLu[]> {
  const pages = await lirePagesPositionnees(pdf);
  return pages.map((page, index) =>
    affecterBulletin(parserPageBulletin(page, index + 1), salaries, siretEmployeur)
  );
}
