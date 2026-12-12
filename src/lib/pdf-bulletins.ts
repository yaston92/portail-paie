import path from "path";
import { pathToFileURL } from "url";
import { DOMMatrix, DOMPoint, DOMRect } from "@napi-rs/canvas/geometry.js";
import { PDFDocument } from "pdf-lib";
import { racineNir } from "@/lib/format";
import type { Salarie } from "@/lib/types";

/**
 * pdfjs lit `DOMMatrix` dès son chargement. Le binaire de canvas n'est pas
 * dans la fonction Vercel : sans ces classes, l'import échoue et le bulletin
 * est enregistré sans texte, donc sans salarié.
 */
/** Prépare pdfjs. Le canvas natif sert à redessiner les PDF dont les lettres sont des courbes. */
async function assurerMoteurPdf(): Promise<boolean> {
  const g = globalThis as unknown as Record<string, unknown>;
  if (typeof g.DOMMatrix !== "function") g.DOMMatrix = DOMMatrix;
  if (typeof g.DOMPoint !== "function") g.DOMPoint = DOMPoint;
  if (typeof g.DOMRect !== "function") g.DOMRect = DOMRect;
  try {
    const canvas = await import("@napi-rs/canvas");
    g.Path2D = canvas.Path2D;
    g.DOMMatrix = canvas.DOMMatrix;
    g.DOMPoint = canvas.DOMPoint;
    g.DOMRect = canvas.DOMRect;
    return true;
  } catch (e) {
    console.error("[pdf] canvas natif indisponible:", e);
    if (typeof g.Path2D !== "function") {
      g.Path2D = class Path2D {
        constructor(_path?: unknown) {}
        addPath() {}
        closePath() {}
        moveTo() {}
        lineTo() {}
        bezierCurveTo() {}
        quadraticCurveTo() {}
        arc() {}
        arcTo() {}
        ellipse() {}
        rect() {}
        roundRect() {}
      };
    }
    return false;
  }
}

/** Salarié tel qu'utilisé pour apparier un bulletin (le NIR ne sort pas du serveur). */
export type SalarieAppariable = Pick<Salarie, "id" | "nom" | "prenom" | "matricule"> & {
  nir?: string | null;
};

/**
 * Analyse du PDF global de bulletins produit par le logiciel de paie (Silae / Cegid…).
 * Un bulletin peut faire une ou plusieurs pages : le découpage se fait par
 * détection du salarié (NIR, matricule ou nom/prénom) dans le texte de chaque page,
 * jamais à nombre de pages fixe.
 */

export interface SegmentDetecte {
  pageDebut: number; // 1-indexé
  pageFin: number;
  salarieId: string | null;
  cpAcquis: number | null;
  cpPris: number | null;
  cpRestant: number | null;
  cpAcquisN1: number | null;
  cpAcquisN: number | null;
  cpPrisN1: number | null;
  cpPrisN: number | null;
  texteApercu: string;
}

/** Normalise un texte pour la comparaison : majuscules, sans accents ni espaces multiples. */
export function normaliser(texte: string): string {
  return texte
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ");
}

/** Vérifie l'en-tête PDF (%PDF-). */
/** Certains exports ajoutent des octets avant %PDF-. On les retire. */
export function normaliserPdf(contenu: Buffer): Buffer {
  const fenetre = Math.min(contenu.length, 2048);
  const tete = contenu.subarray(0, fenetre).toString("latin1");
  const index = tete.indexOf("%PDF-");
  if (index > 0) return contenu.subarray(index);
  return contenu;
}

export function estPdfValide(contenu: Buffer): boolean {
  if (contenu.length < 5) return false;
  return normaliserPdf(contenu).subarray(0, 5).toString("latin1") === "%PDF-";
}

function urlPdfjs(relatif: string): string {
  // process.cwd() est fiable dans les routes API Next (import.meta.url peut être bundlé).
  return pathToFileURL(path.join(process.cwd(), "node_modules", "pdfjs-dist", relatif)).href;
}

function standardFontsUrl(): string {
  return urlPdfjs("standard_fonts" + path.sep);
}

/** Le faux worker de pdfjs importe `./pdf.worker.mjs`. Ce fichier n'est pas
 *  embarqué tout seul sur Vercel : on pointe un chemin absolu, listé dans le tracing. */
async function lecteurPdf() {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = urlPdfjs("legacy/build/pdf.worker.mjs");
  return pdfjs;
}

/**
 * Copie défensive des octets : pdfjs peut « transfer » / détacher le buffer,
 * ce qui casse si on passe un Buffer Node partagé.
 */
function octetsPdf(pdf: Buffer): Uint8Array {
  const data = new Uint8Array(pdf.byteLength);
  data.set(pdf);
  return data;
}

/** Reconstruit le texte d'une page en ordre de lecture visuelle (haut→bas, gauche→droite).
 * Indispensable pour les tableaux Silae (CP N-1 / N) : l'ordre brut pdfjs mélange les colonnes.
 */
function textePageDepuisItems(items: unknown[]): string {
  type Point = { str: string; x: number; y: number };
  const bruts: Point[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object" || !("str" in item)) continue;
    const it = item as { str: string; transform?: number[] };
    if (!it.str) continue;
    const x = it.transform?.[4] ?? 0;
    const y = it.transform?.[5] ?? 0;
    bruts.push({ str: it.str, x, y });
  }

  // Silae double souvent les glyphes : on déduplique les chevauchements exacts
  const vus = new Set<string>();
  const points: Point[] = [];
  for (const p of bruts) {
    const cle = `${Math.round(p.x)}:${Math.round(p.y)}:${p.str}`;
    if (vus.has(cle)) continue;
    vus.add(cle);
    points.push(p);
  }

  points.sort((a, b) => b.y - a.y || a.x - b.x);

  let texte = "";
  let lastY = points[0]?.y ?? 0;
  for (const p of points) {
    if (Math.abs(p.y - lastY) > 4) {
      texte += "\n";
      lastY = p.y;
    } else if (texte && !texte.endsWith(" ") && !texte.endsWith("\n")) {
      texte += " ";
    }
    texte += p.str;
  }
  return texte;
}

/** Texte sélectionnable uniquement. Pas de lecture d'image : elle dépasse le temps du serveur et laisse le dépôt bloqué. */
export async function extraireTextesPages(pdf: Buffer): Promise<string[]> {
  pdf = normaliserPdf(pdf);
  if (!estPdfValide(pdf)) {
    throw new Error("NOT_A_PDF");
  }
  const pagesVides = async () => {
    try {
      const doc = await PDFDocument.load(pdf, { ignoreEncryption: true });
      return Array.from({ length: Math.max(doc.getPageCount(), 1) }, () => "");
    } catch {
      return [""];
    }
  };
  let delai: ReturnType<typeof setTimeout> | undefined;
  try {
    const textes = await Promise.race([
      lireTexteSelectionnable(pdf),
      new Promise<string[]>((resolve) => {
        delai = setTimeout(() => {
          void pagesVides().then(resolve);
        }, 20000);
      }),
    ]);
    if (textes.some((t) => t.trim())) return textes;
    return pagesVides();
  } catch (e) {
    console.error("[pdf] lecture du texte:", e);
    return pagesVides();
  } finally {
    if (delai) clearTimeout(delai);
  }
}

async function lireTexteSelectionnable(pdf: Buffer): Promise<string[]> {
  await assurerMoteurPdf();

  const essais: Record<string, unknown>[] = [
    {
      useSystemFonts: true,
      standardFontDataUrl: standardFontsUrl(),
      useWorkerFetch: false,
      isEvalSupported: false,
      verbosity: 0,
    },
    {
      useSystemFonts: false,
      disableFontFace: true,
      useWorkerFetch: false,
      isEvalSupported: false,
      verbosity: 0,
    },
  ];

  let derniereErreur: unknown;
  for (const options of essais) {
    const pdfjs = await lecteurPdf();
    const loadingTask = pdfjs.getDocument({
      data: octetsPdf(pdf),
      ...options,
    } as Parameters<typeof pdfjs.getDocument>[0]);
    try {
      const doc = await loadingTask.promise;
      const textes = new Array<string>(doc.numPages).fill("");
      const lot = 4;
      for (let debut = 1; debut <= doc.numPages; debut += lot) {
        const indices: number[] = [];
        for (let i = debut; i < debut + lot && i <= doc.numPages; i++) indices.push(i);
        await Promise.all(
          indices.map(async (i) => {
            try {
              const page = await doc.getPage(i);
              const contenu = await page.getTextContent({
                includeMarkedContent: false,
              });
              textes[i - 1] = textePageDepuisItems(contenu.items);
            } catch {
              textes[i - 1] = "";
            }
          })
        );
      }
      if (textes.some((t) => t.trim().length > 0)) return textes;
      derniereErreur = new Error("TEXTE_VIDE");
    } catch (e) {
      derniereErreur = e;
    } finally {
      await loadingTask.destroy().catch(() => undefined);
    }
  }

  if (derniereErreur && !(derniereErreur instanceof Error && derniereErreur.message === "TEXTE_VIDE")) {
    console.error("[pdf] texte sélectionnable absent:", derniereErreur);
  }
  const doc = await PDFDocument.load(pdf, { ignoreEncryption: true });
  return Array.from({ length: Math.max(doc.getPageCount(), 1) }, () => "");
}

/** Glyphe tel que pdfjs le place sur la page. y est mesuré depuis le bas. */
export interface GlypheBulletin {
  str: string;
  x: number;
  y: number;
  largeur: number;
  hauteur: number;
}

export interface PagePositionnee {
  largeur: number;
  hauteur: number;
  glyphes: GlypheBulletin[];
}

function glyphesDepuisItems(items: unknown[]): GlypheBulletin[] {
  const glyphes: GlypheBulletin[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object" || !("str" in item)) continue;
    const it = item as {
      str: string;
      transform?: number[];
      width?: number;
      height?: number;
    };
    if (!it.str) continue;
    glyphes.push({
      str: it.str,
      x: it.transform?.[4] ?? 0,
      y: it.transform?.[5] ?? 0,
      largeur: typeof it.width === "number" ? it.width : 0,
      hauteur: typeof it.height === "number" ? it.height : 0,
    });
  }
  return glyphes;
}

/**
 * Une page = ses glyphes avec coordonnées. Deux essais de polices, comme la
 * lecture texte, puis un tableau vide si le PDF n'a pas de texte sélectionnable.
 */
export async function lirePagesPositionnees(pdf: Buffer): Promise<PagePositionnee[]> {
  pdf = normaliserPdf(pdf);
  if (!estPdfValide(pdf)) return [];
  await assurerMoteurPdf();

  const essais: Record<string, unknown>[] = [
    {
      useSystemFonts: true,
      standardFontDataUrl: standardFontsUrl(),
      useWorkerFetch: false,
      isEvalSupported: false,
      verbosity: 0,
    },
    {
      useSystemFonts: false,
      disableFontFace: true,
      useWorkerFetch: false,
      isEvalSupported: false,
      verbosity: 0,
    },
  ];

  for (const options of essais) {
    const pdfjs = await lecteurPdf();
    const loadingTask = pdfjs.getDocument({
      data: octetsPdf(pdf),
      ...options,
    } as Parameters<typeof pdfjs.getDocument>[0]);
    try {
      const doc = await loadingTask.promise;
      const pages: PagePositionnee[] = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const vue = page.getViewport({ scale: 1 });
        const contenu = await page.getTextContent({ includeMarkedContent: false });
        pages.push({
          largeur: vue.width,
          hauteur: vue.height,
          glyphes: glyphesDepuisItems(contenu.items),
        });
      }
      if (pages.some((p) => p.glyphes.some((g) => g.str.trim()))) return pages;
    } catch (e) {
      console.error("[pdf] glyphes illisibles:", e);
    } finally {
      await loadingTask.destroy().catch(() => undefined);
    }
  }
  return [];
}

function matriculeCanonique(matricule: string): string {
  const brut = matricule.trim().toUpperCase();
  if (/^[0-9]+$/.test(brut)) return String(parseInt(brut, 10));
  return brut;
}

/** NIR imprimés sur la page (groupe avec espaces, ou bloc compact, Corse 2A/2B). */
function extraireNirs(textePageNormalise: string): string[] {
  const trouves = new Set<string>();
  const motifs = [
    /(?:^|[^0-9A-Z])([123478](?: ?[0-9]){12}(?:(?: ?[0-9]){2})?)/g,
    /(?:^|[^0-9A-Z])([12](?: ?[0-9]){4} ?2 ?[AB](?: ?[0-9]){6}(?:(?: ?[0-9]){2})?)/g,
  ];
  for (const motif of motifs) {
    for (const m of textePageNormalise.matchAll(motif)) {
      const racine = racineNir(m[1] ?? "");
      if (racine) trouves.add(racine);
    }
  }
  return [...trouves];
}

function nomPresent(texte: string, nom: string, prenom: string): boolean {
  const n = normaliser(nom).replace(/-/g, " ").trim();
  const p = normaliser(prenom).replace(/-/g, " ").trim();
  if (n.length < 2 || p.length < 2) return false;
  const t = texte.replace(/-/g, " ");
  const mot = (valeur: string) =>
    new RegExp(`(^|[^A-Z])${echapperRegex(valeur)}([^A-Z]|$)`).test(t);
  if (!mot(n) || !mot(p)) return false;
  if (t.includes(`${n} ${p}`) || t.includes(`${p} ${n}`)) return true;
  const iNom = t.indexOf(n);
  const iPre = t.indexOf(p);
  return iNom >= 0 && iPre >= 0 && Math.abs(iNom - iPre) <= 48;
}

/**
 * Cherche le salarié d'une page.
 * Priorité : NIR imprimé, puis matricule (zéros de tête ignorés), puis nom et prénom.
 * Un résultat ambigu reste vide : la personne qui publie choisit à la main.
 */
function detecterSalarie(
  textePageNormalise: string,
  salaries: SalarieAppariable[]
): string | null {
  const racines = extraireNirs(textePageNormalise);
  if (racines.length > 0) {
    const parNir = salaries.filter((s) => {
      const racine = s.nir ? racineNir(s.nir) : null;
      return racine !== null && racines.includes(racine);
    });
    if (parNir.length === 1) return parNir[0].id;
  }

  const annonces = [
    ...textePageNormalise.matchAll(
      /(?:MATRICULE|N\s*MATRICULE)\D{0,16}([A-Z0-9][A-Z0-9-]{0,14})/g
    ),
  ].map((m) => matriculeCanonique(m[1] ?? ""));
  if (annonces.length > 0) {
    const parMatricule = salaries.filter((s) => {
      const mat = s.matricule ? matriculeCanonique(s.matricule) : "";
      return mat.length > 0 && annonces.includes(mat);
    });
    if (parMatricule.length === 1) return parMatricule[0].id;
  }

  const parNom = salaries.filter((s) => nomPresent(textePageNormalise, s.nom, s.prenom));
  if (parNom.length === 1) return parNom[0].id;

  return null;
}

/** Matricule annoncé sur la page (Silae : « Matricule : 7 »), pour découper les bulletins. */
function extraireMatriculeAnnonce(textePageNormalise: string): string | null {
  const m = textePageNormalise.match(/MATRICULE\D{0,12}([0-9]{1,8})/);
  return m?.[1] ?? null;
}

function echapperRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export type SoldeCpExtrait = {
  acquis: number | null;
  pris: number | null;
  restant: number | null;
  acquis_n1: number | null;
  acquis_n: number | null;
  pris_n1: number | null;
  pris_n: number | null;
  solde_n1: number | null;
  solde_n: number | null;
};

/**
 * Extraction heuristique du solde de congés payés dans le texte d'un bulletin.
 * Supporte Silae (tableau CP N-1 / CP N) et libellés classiques Acquis / Pris / Solde.
 *
 * Format Silae (ordre de lecture visuelle) :
 *   Acquis :     23.00 /  5.00  /
 *   Total pris : 12.00 /  0.00  /
 *   Solde :      11.00 /  5.00  /
 */
export function extraireSoldeCp(texte: string): SoldeCpExtrait {
  const t = normaliser(texte);
  const nombre = "(-?[0-9]{1,3}(?:[.,][0-9]{1,2})?)";
  const vide: SoldeCpExtrait = {
    acquis: null,
    pris: null,
    restant: null,
    acquis_n1: null,
    acquis_n: null,
    pris_n1: null,
    pris_n: null,
    solde_n1: null,
    solde_n: null,
  };

  function parseNum(s: string): number {
    return parseFloat(s.replace(",", "."));
  }

  function paireApres(label: RegExp): [number, number] | null {
    const m = t.match(
      new RegExp(
        `(?:${label.source})\\s*:?\\s*${nombre}\\s*/\\s*${nombre}`,
        "i"
      )
    );
    if (!m?.[1] || !m?.[2]) return null;
    const a = parseNum(m[1]);
    const b = parseNum(m[2]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    return [a, b];
  }

  // Tableau Silae ligne par ligne (après tri spatial du texte)
  const acquisPair = paireApres(/ACQUIS/);
  const prisPair = paireApres(/TOTAL\s+PRIS/) ?? paireApres(/PRIS/);
  const soldePair = paireApres(/SOLDE/);

  if (acquisPair || prisPair || soldePair) {
    const acquis_n1 = acquisPair ? round2(acquisPair[0]) : null;
    const acquis_n = acquisPair ? round2(acquisPair[1]) : null;
    const pris_n1 = prisPair ? round2(prisPair[0]) : null;
    const pris_n = prisPair ? round2(prisPair[1]) : null;
    let solde_n1 = soldePair ? round2(soldePair[0]) : null;
    let solde_n = soldePair ? round2(soldePair[1]) : null;

    if (solde_n1 == null && acquis_n1 != null && pris_n1 != null) {
      solde_n1 = round2(Math.max(0, acquis_n1 - pris_n1));
    }
    if (solde_n == null && acquis_n != null && pris_n != null) {
      solde_n = round2(acquis_n - pris_n);
    }

    const acquis =
      acquis_n1 != null && acquis_n != null
        ? round2(acquis_n1 + acquis_n)
        : acquis_n1 ?? acquis_n;
    const pris =
      pris_n1 != null && pris_n != null
        ? round2(pris_n1 + pris_n)
        : pris_n1 ?? pris_n;
    const restant =
      solde_n1 != null && solde_n != null
        ? round2(solde_n1 + solde_n)
        : solde_n1 ?? solde_n;

    // Évite les faux positifs (ex. seul « SOLDE REP. » ailleurs) : il faut au moins acquis ou pris CP
    if (acquis != null || pris != null || (soldePair && (acquisPair || prisPair))) {
      return {
        acquis_n1,
        acquis_n,
        pris_n1,
        pris_n,
        solde_n1,
        solde_n,
        acquis,
        pris,
        restant,
      };
    }
  }

  // Ancien format 5 valeurs sur une ligne (fallback, ordre peu fiable)
  const silae5 = t.match(
    new RegExp(
      `CP\\s*N\\s*-\\s*1\\s+CP\\s*N[\\s\\S]{0,80}?/\\s*${nombre}\\s*/\\s*${nombre}\\s*/\\s*${nombre}\\s*/\\s*${nombre}\\s*/\\s*${nombre}`,
      "i"
    )
  );
  if (silae5) {
    const nums = silae5.slice(1, 6).map((x) => parseNum(x));
    if (nums.every((n) => Number.isFinite(n))) {
      // Interprétation prudente : sans positions, on ne force plus un mapping N-1/N
      // On ne remplit que le total restant (5e valeur souvent le solde affiché)
      return {
        ...vide,
        restant: round2(nums[4]!),
      };
    }
  }

  function chercher(motifs: RegExp[]): number | null {
    for (const motif of motifs) {
      const matches = [...t.matchAll(motif)];
      if (matches.length > 0) {
        const brut = matches[matches.length - 1]![1]!;
        const valeur = parseNum(brut);
        if (Number.isFinite(valeur) && Math.abs(valeur) < 400) return valeur;
      }
    }
    return null;
  }

  const acquis = chercher([
    new RegExp(`ACQUIS\\D{0,15}${nombre}`, "g"),
    new RegExp(`CP\\s+ACQUIS\\D{0,15}${nombre}`, "g"),
  ]);
  const pris = chercher([new RegExp(`(?:TOTAL\\s+)?PRIS\\D{0,15}${nombre}`, "g")]);
  const restant = chercher([
    new RegExp(`(?:SOLDE|RESTANT|RESTANTS)\\D{0,15}${nombre}`, "g"),
  ]);

  return { ...vide, acquis, pris, restant };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Découpe le PDF en segments (un par salarié détecté).
 * Les pages consécutives du même salarié forment un segment ; les pages sans
 * nouvel identifiant (suite multi-pages) sont rattachées au segment précédent.
 * Un nouveau « Matricule : N » démarre toujours un nouveau bulletin.
 */
export function detecterSegments(
  textesPages: string[],
  salaries: SalarieAppariable[]
): SegmentDetecte[] {
  const segments: SegmentDetecte[] = [];
  let courant: {
    salarieId: string | null;
    pageDebut: number;
    textes: string[];
    matricule: string | null;
  } | null = null;

  for (let i = 0; i < textesPages.length; i++) {
    const page = i + 1;
    const texteNorm = normaliser(textesPages[i]);
    const salarieId = detecterSalarie(texteNorm, salaries);
    const matricule = extraireMatriculeAnnonce(texteNorm);

    const memeSalarie =
      courant !== null &&
      ((salarieId !== null && salarieId === courant.salarieId) ||
        (salarieId === null &&
          (matricule === null || matricule === courant.matricule)));

    const nouveauMatricule =
      courant !== null &&
      matricule !== null &&
      courant.matricule !== null &&
      matricule !== courant.matricule;

    if (courant && memeSalarie && !nouveauMatricule) {
      courant.textes.push(textesPages[i]);
      if (salarieId && !courant.salarieId) courant.salarieId = salarieId;
      if (matricule && !courant.matricule) courant.matricule = matricule;
    } else {
      if (courant) {
        segments.push(finaliserSegment(courant, page - 1));
      }
      courant = {
        salarieId,
        pageDebut: page,
        textes: [textesPages[i]],
        matricule,
      };
    }
  }
  if (courant) {
    segments.push(finaliserSegment(courant, textesPages.length));
  }
  return segments;
}

function finaliserSegment(
  courant: { salarieId: string | null; pageDebut: number; textes: string[] },
  pageFin: number
): SegmentDetecte {
  const texteComplet = courant.textes.join("\n");
  const cp = extraireSoldeCp(texteComplet);
  return {
    pageDebut: courant.pageDebut,
    pageFin,
    salarieId: courant.salarieId,
    cpAcquis: cp.acquis,
    cpPris: cp.pris,
    cpRestant: cp.restant,
    cpAcquisN1: cp.acquis_n1,
    cpAcquisN: cp.acquis_n,
    cpPrisN1: cp.pris_n1,
    cpPrisN: cp.pris_n,
    texteApercu: texteComplet.slice(0, 500),
  };
}

/** Nombre de pages réel, même si le texte n'est pas lisible. */
export async function compterPagesPdf(pdf: Buffer): Promise<number> {
  const doc = await PDFDocument.load(normaliserPdf(pdf), { ignoreEncryption: true });
  return Math.max(doc.getPageCount(), 1);
}

/** Une page = un bulletin, quand aucun texte n'a pu être lu. */
export function segmentsUnePageChacun(nombre: number): SegmentDetecte[] {
  return Array.from({ length: nombre }, (_, i) => ({
    pageDebut: i + 1,
    pageFin: i + 1,
    salarieId: null,
    cpAcquis: null,
    cpPris: null,
    cpRestant: null,
    cpAcquisN1: null,
    cpAcquisN: null,
    cpPrisN1: null,
    cpPrisN: null,
    texteApercu: "",
  }));
}

/** Extrait une plage de pages du PDF global dans un nouveau PDF. */
export async function extrairePages(
  pdfSource: Buffer,
  pageDebut: number,
  pageFin: number
): Promise<Uint8Array> {
  const source = await PDFDocument.load(pdfSource);
  const cible = await PDFDocument.create();
  const indices = [];
  for (let i = pageDebut - 1; i < pageFin && i < source.getPageCount(); i++) {
    indices.push(i);
  }
  const pages = await cible.copyPages(source, indices);
  pages.forEach((p) => cible.addPage(p));
  return cible.save();
}
