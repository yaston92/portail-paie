import {
  lirePagesPositionnees,
  type PagePositionnee,
  type SalarieAppariable,
  type SegmentDetecte,
} from "@/lib/pdf-bulletins";

/**
 * Lecture des bulletins Cegid Quadra Paie (PDF « Microsoft Print to PDF »).
 * 1 page = 1 bulletin = 1 salarié. Aucun OCR.
 * Les lettres en gras sont écrites deux fois au même endroit : on ne garde
 * qu'une occurrence avant de regrouper les lignes.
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
  /** Page sans le titre « BULLETIN DE SALAIRE » : on n'en fait pas un bulletin. */
  ignoree: boolean;
}

const RE_NOM =
  /^(M\.?|MME\.?|Mme\.?|MLLE\.?|Mlle\.?)\s+([A-ZÀ-ÖØ-Þ'][A-ZÀ-ÖØ-Þ' -]*?)\s+([A-ZÀ-ÖØ-Þ][a-zß-öø-ÿ'-]+(?:[ -][A-ZÀ-ÖØ-Þ][a-zß-öø-ÿ'-]+)*)$/;

const PARTICULES = /^(de|du|des|d'|la|le|van|von|der|di|da|del|dos|el|al|ben|bin|ou)$/i;

interface ItemZone {
  str: string;
  x: number;
  y: number;
}

const num = (s: string | null | undefined) =>
  s == null ? null : parseFloat(String(s).replace(/\s/g, "").replace(",", "."));

/** Reconstruit les lignes d'une zone : dédoublonne le gras, regroupe par y, trie par x. */
function lignes(
  items: ItemZone[],
  zone: { xMin?: number; xMax?: number; yMin?: number; yMax?: number } = {}
): string[] {
  const xMin = zone.xMin ?? 0;
  const xMax = zone.xMax ?? Infinity;
  const yMin = zone.yMin ?? 0;
  const yMax = zone.yMax ?? Infinity;
  const vus = new Set<string>();
  const gardes: ItemZone[] = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    if (it.x < xMin || it.x >= xMax || it.y < yMin || it.y > yMax) continue;
    const cle = `${it.str}|${Math.round(it.x)}|${Math.round(it.y)}`;
    if (vus.has(cle)) continue;
    vus.add(cle);
    gardes.push(it);
  }
  gardes.sort((a, b) => a.y - b.y || a.x - b.x);
  const out: { y: number; items: ItemZone[] }[] = [];
  for (const it of gardes) {
    const l = out[out.length - 1];
    if (l && Math.abs(l.y - it.y) <= 2.5) l.items.push(it);
    else out.push({ y: it.y, items: [it] });
  }
  return out.map((l) =>
    l.items
      .sort((a, b) => a.x - b.x)
      .map((i) => i.str.trim())
      .join(" ")
      .replace(/\s+/g, " ")
  );
}

function itemsDeLaPage(page: PagePositionnee): ItemZone[] {
  return page.glyphes.map((g) => ({
    str: g.str,
    x: g.x,
    y: page.hauteur - g.y,
  }));
}

export function parserPageBulletin(page: PagePositionnee, numero: number): BulletinLu {
  const erreurs: string[] = [];
  const items = itemsDeLaPage(page);
  const aDuTexte = items.some((it) => it.str.trim());
  const toute = lignes(items).join("\n");
  const droite = lignes(items, { xMin: page.largeur * 0.5, yMin: 95, yMax: 200 });
  const gauche = lignes(items, { xMax: page.largeur * 0.5, yMin: 95, yMax: 200 }).join("\n");

  const vide = (): BulletinLu => ({
    page: numero,
    periode: null,
    siret: null,
    matricule: null,
    nir: null,
    civilite: null,
    nom: null,
    prenom: null,
    cp: null,
    salarieId: null,
    statut: "ok",
    erreurs,
    aDuTexte,
    ignoree: false,
  });
  const b = vide();

  if (!/BULLETIN DE SALAIRE/.test(toute)) {
    b.statut = "page ignorée (pas un bulletin)";
    b.ignoree = true;
    return b;
  }

  b.periode = toute.match(/P[ée]riode\s*:\s*([A-Za-zéû]+ \d{4})/)?.[1] ?? null;
  b.siret = toute.match(/Siret\s*:\s*(\d{14})/)?.[1] ?? null;
  b.matricule = toute.match(/Matricule\s*:\s*(\d+)/)?.[1] ?? null;
  b.nir = toute.match(/NoS[ée]cu\.?\s*:\s*(\d{13,15})/)?.[1] ?? null;

  for (const l of droite) {
    const m = l.match(RE_NOM);
    if (m?.[1] && m[2] && m[3]) {
      b.civilite = m[1];
      b.nom = m[2].trim();
      b.prenom = m[3].trim();
      break;
    }
    const c = l.match(/^(M\.?|MME\.?|Mme\.?|MLLE\.?|Mlle\.?|MR\.?|Mr\.?)\s+(.+)$/);
    if (c?.[1] && c[2]) {
      const mots = c[2].trim().split(/\s+/);
      let i = 0;
      while (i < mots.length - 1 && (mots[i] === mots[i].toUpperCase() || PARTICULES.test(mots[i]))) i++;
      if (i === 0) i = 1;
      b.civilite = c[1];
      b.nom = mots.slice(0, i).join(" ");
      b.prenom = mots.slice(i).join(" ");
      if (mots.slice(i).every((w) => w === w.toUpperCase())) {
        erreurs.push("Nom/prénom tout en majuscules : découpage à vérifier");
      }
      break;
    }
  }
  if (!b.nom) erreurs.push("Nom/prénom introuvable");
  else if (/([A-Z])\1([A-Z])\2/.test(b.nom)) {
    erreurs.push("Lettres doublées dans le nom : dédoublonnage du gras raté");
  }

  const cp: Record<string, [number, number]> = {};
  for (const [k, lab] of [
    ["acquis", "Acquis"],
    ["pris", "Total pris"],
    ["solde", "Solde"],
  ] as const) {
    const m = gauche.match(new RegExp(lab + String.raw`\s*:\s*(-?[\d ]+[.,]\d+)\s*/\s*(-?[\d ]+[.,]\d+)`));
    if (!m?.[1] || !m[2]) continue;
    const a = num(m[1]);
    const c = num(m[2]);
    if (a == null || c == null || !Number.isFinite(a) || !Number.isFinite(c)) continue;
    cp[k] = [a, c];
  }
  if (Object.keys(cp).length) {
    b.cp = {
      n1: { acquis: cp.acquis?.[0] ?? null, pris: cp.pris?.[0] ?? null, solde: cp.solde?.[0] ?? null },
      n: { acquis: cp.acquis?.[1] ?? null, pris: cp.pris?.[1] ?? null, solde: cp.solde?.[1] ?? null },
    };
    for (const [lib, c] of [
      ["N-1", b.cp.n1],
      ["N", b.cp.n],
    ] as const) {
      if (
        c.acquis != null &&
        c.pris != null &&
        c.solde != null &&
        Math.abs(c.acquis - c.pris - c.solde) > 0.01
      ) {
        erreurs.push(`CP ${lib} incohérents : acquis − pris ≠ solde`);
      }
    }
  } else {
    b.statut = "pas de compteur CP sur le bulletin";
  }
  if (erreurs.length) b.statut = "erreur";
  return b;
}

/** Majuscules, sans accents, espaces, tirets et apostrophes équivalents. */
export function normaliserIdentite(valeur: string | null | undefined): string {
  return (valeur ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[-' ]+/g, " ")
    .trim();
}

function chiffres(valeur: string | null | undefined): string {
  return (valeur ?? "").replace(/\D/g, "");
}

/**
 * NIR (13 premiers chiffres), puis matricule + SIRET, puis nom et prénom ensemble.
 * Pas de correspondance unique : null, la page reste à affecter à la main.
 */
export function trouverSalarie(
  bulletin: BulletinLu,
  salaries: (SalarieAppariable & { siret?: string | null })[],
  siretEmployeur: string | null
): string | null {
  const unique = (liste: { id: string }[]) => (liste.length === 1 ? liste[0].id : null);
  if (bulletin.nir) {
    const racine = bulletin.nir.slice(0, 13);
    const r = unique(
      salaries.filter((s) => s.nir && s.nir.replace(/\s/g, "").slice(0, 13) === racine)
    );
    if (r) return r;
  }
  if (bulletin.matricule && bulletin.siret) {
    const siretPage = chiffres(bulletin.siret);
    const r = unique(
      salaries.filter((s) => {
        if ((s.matricule ?? "").trim() !== (bulletin.matricule ?? "").trim()) return false;
        const siret = chiffres(s.siret ?? siretEmployeur);
        return siret.length === 14 && siret === siretPage;
      })
    );
    if (r) return r;
  }
  if (!bulletin.nom || !bulletin.prenom) return null;
  return unique(
    salaries.filter(
      (s) =>
        normaliserIdentite(s.nom) === normaliserIdentite(bulletin.nom) &&
        normaliserIdentite(s.prenom) === normaliserIdentite(bulletin.prenom)
    )
  );
}

export function affecterBulletin(
  bulletin: BulletinLu,
  salaries: SalarieAppariable[],
  siretEmployeur: string | null
): BulletinLu {
  if (bulletin.ignoree) return bulletin;
  return {
    ...bulletin,
    salarieId: trouverSalarie(bulletin, salaries, siretEmployeur),
  };
}

export function segmentDepuisBulletin(bulletin: BulletinLu): SegmentDetecte {
  const cp = bulletin.cp;
  const somme = (a: number | null | undefined, b: number | null | undefined) => {
    if (a == null && b == null) return null;
    return Math.round(((a ?? 0) + (b ?? 0)) * 100) / 100;
  };
  const qui = [bulletin.civilite, bulletin.nom, bulletin.prenom].filter(Boolean).join(" ");
  const statut = bulletin.statut === "ok" ? "" : bulletin.statut;
  const manuel = bulletin.salarieId ? "" : "à affecter manuellement";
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
    texteApercu: [qui, manuel, statut, ...bulletin.erreurs].filter(Boolean).join(" · ").slice(0, 280),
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
