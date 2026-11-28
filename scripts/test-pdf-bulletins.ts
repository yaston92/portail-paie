/**
 * Test de fumée du découpage des bulletins :
 *   npx tsx scripts/test-pdf-bulletins.ts
 * Génère un PDF factice de 5 pages (3 bulletins, dont un multi-pages et une
 * page de continuation sans nom) puis vérifie la segmentation, l'appariement
 * et l'extraction des soldes de CP.
 */
import { PDFDocument, StandardFonts } from "pdf-lib";
import { cleNir, estEnteteNir, nirCanonique, normaliserNir, racineNir } from "../src/lib/format";
import {
  detecterSegments,
  extrairePages,
  extraireSoldeCp,
  extraireTextesPages,
  type GlypheBulletin,
  type PagePositionnee,
} from "../src/lib/pdf-bulletins";
import {
  affecterBulletin,
  parserPageBulletin,
  segmentDepuisBulletin,
} from "../src/lib/parser-bulletin";
import type { Salarie } from "../src/lib/types";

function salarie(partiel: Partial<Salarie> & Pick<Salarie, "id" | "nom" | "prenom">): Salarie {
  return {
    dossier_id: "d1",
    matricule: null,
    email: null,
    date_entree: null,
    date_sortie: null,
    motif_sortie: null,
    statut: "actif",
    type_contrat: null,
    cdd_duree: null,
    duree_hebdo: null,
    poste: null,
    opposition_bulletin: false,
    profile_id: null,
    created_at: "",
    ...partiel,
  };
}

async function construirePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = [
    "BULLETIN DE PAIE Septembre 2026\nMatricule 00123 DUPONT Marie\nSalaire de base 2400,00",
    "Matricule 00123 DUPONT Marie (suite)\nCONGES PAYES ACQUIS 25,00 PRIS 10,00 SOLDE 15,00",
    "BULLETIN DE PAIE Septembre 2026\nMatricule 00456 MARTIN Paul\nACQUIS 12,50 PRIS 2,00 SOLDE 10,50",
    "Detail des cotisations (suite du bulletin precedent)\nURSSAF Retraite Prevoyance",
    "BULLETIN DE PAIE Septembre 2026\nBERNARD Sophie\nACQUIS 5,00 PRIS 0,00 SOLDE 5,00",
  ];
  for (const texte of pages) {
    const page = doc.addPage([595, 842]);
    let y = 780;
    for (const ligne of texte.split("\n")) {
      page.drawText(ligne, { x: 50, y, size: 11, font });
      y -= 20;
    }
  }
  return Buffer.from(await doc.save());
}

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`ÉCHEC : ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`OK : ${message}`);
  }
}

async function main() {
  const pdf = await construirePdf();
  const salaries: Salarie[] = [
    salarie({ id: "s-dupont", nom: "DUPONT", prenom: "Marie", matricule: "00123" }),
    salarie({ id: "s-martin", nom: "MARTIN", prenom: "Paul", matricule: "00456" }),
    salarie({ id: "s-bernard", nom: "BERNARD", prenom: "Sophie" }),
  ];

  const textes = await extraireTextesPages(pdf);
  assert(textes.length === 5, `5 pages extraites (obtenu : ${textes.length})`);

  const segments = detecterSegments(textes, salaries);
  assert(segments.length === 3, `3 segments détectés (obtenu : ${segments.length})`);

  const [seg1, seg2, seg3] = segments;
  assert(
    seg1?.salarieId === "s-dupont" && seg1.pageDebut === 1 && seg1.pageFin === 2,
    `segment 1 = DUPONT pages 1-2 (obtenu : ${seg1?.salarieId} p${seg1?.pageDebut}-${seg1?.pageFin})`
  );
  assert(
    seg2?.salarieId === "s-martin" && seg2.pageDebut === 3 && seg2.pageFin === 4,
    `segment 2 = MARTIN pages 3-4, page de continuation rattachée (obtenu : ${seg2?.salarieId} p${seg2?.pageDebut}-${seg2?.pageFin})`
  );
  assert(
    seg3?.salarieId === "s-bernard" && seg3.pageDebut === 5 && seg3.pageFin === 5,
    `segment 3 = BERNARD page 5, appariement par nom sans matricule (obtenu : ${seg3?.salarieId})`
  );

  assert(
    seg1?.cpAcquis === 25 && seg1?.cpPris === 10 && seg1?.cpRestant === 15,
    `CP DUPONT extraits 25/10/15 (obtenu : ${seg1?.cpAcquis}/${seg1?.cpPris}/${seg1?.cpRestant})`
  );
  assert(
    seg2?.cpAcquis === 12.5 && seg2?.cpRestant === 10.5,
    `CP MARTIN extraits 12,5/10,5 (obtenu : ${seg2?.cpAcquis}/${seg2?.cpRestant})`
  );

  const extrait = await extrairePages(pdf, 3, 4);
  const docExtrait = await PDFDocument.load(extrait);
  assert(
    docExtrait.getPageCount() === 2,
    `extraction des pages 3-4 en PDF de 2 pages (obtenu : ${docExtrait.getPageCount()})`
  );

  const cpVide = extraireSoldeCp("Aucune mention de conges ici");
  assert(
    cpVide.acquis === null && cpVide.restant === null,
    "aucune valeur CP extraite d'un texte sans mots-clés"
  );

  const silaeTxt = [
    "CP N-1  CP N",
    "Acquis : 23.00 /  5.00  /",
    "Total pris : 12.00  /  0.00  /",
    "Solde : 11.00  /  5.00  /",
  ].join("\n");
  const cpSilae = extraireSoldeCp(silaeTxt);
  assert(
    cpSilae.acquis_n1 === 23 &&
      cpSilae.acquis_n === 5 &&
      cpSilae.pris_n1 === 12 &&
      cpSilae.pris_n === 0 &&
      cpSilae.solde_n1 === 11 &&
      cpSilae.solde_n === 5 &&
      cpSilae.restant === 16 &&
      cpSilae.acquis === 28 &&
      cpSilae.pris === 12,
    `extraction Silae N/N-1 (obtenu : ${JSON.stringify(cpSilae)})`
  );

  const parZeros = detecterSegments(
    ["BULLETIN\nMatricule : 123\nDUPONT Marie"],
    [salarie({ id: "s-dupont", nom: "DUPONT", prenom: "Marie", matricule: "00123" })]
  );
  assert(
    parZeros[0]?.salarieId === "s-dupont",
    `matricule 123 reconnu comme 00123 (obtenu : ${parZeros[0]?.salarieId})`
  );

  const parNir = detecterSegments(
    ["Bulletin de paie\nN° SS 1 86 05 75 108 042 12\nNet a payer 1800"],
    [
      salarie({ id: "s-nir", nom: "DURAND", prenom: "Lucie", matricule: null }),
    ].map((s) => ({ ...s, nir: "186057510804299" }))
  );
  assert(
    parNir[0]?.salarieId === "s-nir",
    `NIR du bulletin reconnu malgré une clé différente (obtenu : ${parNir[0]?.salarieId})`
  );

  assert(nirCanonique("1 86 05 75 108 042 12") === "186057510804212", "NIR avec espaces");
  assert(nirCanonique("1,86057510804212E+14") === "186057510804212", "NIR en notation scientifique");
  assert(racineNir("186052A12345612") === "186052A123456", "NIR corse 2A");
  assert(nirCanonique("12") === null, "NIR trop court rejeté");
  assert(nirCanonique("186057510804212.0") === "186057510804212", "NIR Excel terminé par .0");
  assert(nirCanonique("1,86E+14") === null, "NIR scientifique trop court rejeté");
  assert(estEnteteNir("N° S.S."), "en-tête N° S.S.");
  assert(estEnteteNir("N° sécu"), "en-tête N° sécu");
  assert(estEnteteNir("N.I.R"), "en-tête N.I.R");
  assert(estEnteteNir("NoSécu"), "en-tête NoSécu");
  assert(estEnteteNir("Numéro de sécurité sociale"), "en-tête numéro de sécurité sociale");
  assert(!estEnteteNir("Date de naissance"), "la naissance n'est pas un NIR");
  const racineNirTest = "1051278621331";
  const cle = cleNir(racineNirTest);
  assert(cle != null, "clé calculable");
  const nirJuste = `${racineNirTest}${String(cle).padStart(2, "0")}`;
  assert(normaliserNir(nirJuste).nir === nirJuste && normaliserNir(nirJuste).avertissement === null, "NIR avec clé juste");
  const nirFaux = `${racineNirTest}00`;
  assert(
    normaliserNir(nirFaux).nir === nirFaux && normaliserNir(nirFaux).avertissement === "NIR à vérifier",
    "clé fausse importée avec avertissement"
  );
  assert(normaliserNir("").nir === null && normaliserNir("   ").avertissement === null, "NIR vide");
  assert(normaliserNir("105127862133173").nir === "105127862133173", "exemple texte de 15 chiffres");
  const corse = "186052A123456";
  const nirCorse = `${corse}${String(cleNir(corse)).padStart(2, "0")}`;
  assert(normaliserNir(nirCorse).avertissement === null, "clé corse 2A");

  function glyphe(str: string, x: number, yHaut: number): GlypheBulletin {
    return { str, x, y: 842 - yHaut, largeur: str.length * 5, hauteur: 10 };
  }
  function pageCegid(extra: GlypheBulletin[] = [], avecCp = true): PagePositionnee {
    const base = [
      glyphe("BULLETIN DE SALAIRE", 40, 30),
      glyphe("M ADJAL Larouci", 310, 106),
      glyphe("M ADJAL Larouci", 310.4, 106.3),
      glyphe("Matricule : 12", 40, 265),
      glyphe("NoSécu : 186057510804212", 149, 157),
      glyphe("Siret : 12345678901234", 27, 80),
      glyphe("Période : Novembre 2026", 40, 40),
    ];
    if (avecCp) {
      base.push(
        glyphe("CP N-1", 75, 100),
        glyphe("CP N", 125, 100),
        glyphe("Acquis :", 24, 112),
        glyphe("0,00", 85, 112),
        glyphe("/", 108, 112),
        glyphe("12.50", 123, 112),
        glyphe("/", 150, 112),
        glyphe("Total pris :", 24, 123),
        glyphe("0.00", 85, 123),
        glyphe("/", 108, 123),
        glyphe("0.00", 127, 123),
        glyphe("/", 150, 123),
        glyphe("Solde :", 24, 134),
        glyphe("0.00", 85, 134),
        glyphe("/", 108, 134),
        glyphe("12.50", 123, 134),
        glyphe("/", 150, 134)
      );
    }
    return { largeur: 595, hauteur: 842, glyphes: [...base, ...extra] };
  }

  const lu = affecterBulletin(
    parserPageBulletin(pageCegid(), 1),
    [
      salarie({ id: "autre", nom: "ADJAL", prenom: "Karim", matricule: "12" }),
      salarie({ id: "larouci", nom: "ADJAL", prenom: "Larouci", matricule: "99" }),
    ],
    "99999999999999"
  );
  assert(lu.nom === "ADJAL" && lu.prenom === "Larouci", `nom lu (obtenu : ${lu.nom} ${lu.prenom})`);
  assert(lu.salarieId === "larouci", "le prénom départage deux salariés du même nom");
  assert(lu.nir === "186057510804212", "NIR lu");
  assert(lu.matricule === "12", "matricule lu");
  assert(lu.periode === "Novembre 2026", "période lue");
  assert(lu.cp?.n1.acquis === 0 && lu.cp.n.acquis === 12.5, "CP N-1 puis CP N");
  assert(lu.cp?.n.solde === 12.5 && lu.cp.n1.solde === 0, "soldes CP lus");
  assert(lu.statut === "ok", `statut ok (obtenu : ${lu.statut})`);
  assert(lu.erreurs.length === 0, `aucune erreur (obtenu : ${lu.erreurs.join(", ")})`);
  const seg = segmentDepuisBulletin(lu);
  assert(seg.pageDebut === 1 && seg.pageFin === 1, "une page = un bulletin");
  assert(seg.cpAcquis === 12.5 && seg.cpRestant === 12.5, "totaux CP calculés");
  assert(seg.cpAcquisN1 === 0 && seg.cpPris === 0, "les zéros lus sont conservés");

  const sansCp = affecterBulletin(parserPageBulletin(pageCegid([], false), 2), [], null);
  assert(sansCp.cp === null, "compteur CP absent : null");
  assert(sansCp.statut.includes("pas de compteur CP"), "statut sans compteur");
  assert(segmentDepuisBulletin(sansCp).cpAcquis === null, "aucun zéro inventé sans compteur");
  assert(
    sansCp.salarieId === null && segmentDepuisBulletin(sansCp).texteApercu.includes("à affecter"),
    "sans correspondance : manuel"
  );

  const parNirCegid = affecterBulletin(parserPageBulletin(pageCegid(), 1), [
    salarie({ id: "par-nir", nom: "AUTRE", prenom: "Personne", matricule: null }),
  ].map((s) => ({ ...s, nir: "1 86 05 75 108 042 12" })), "00000000000000");
  assert(parNirCegid.salarieId === "par-nir", "NIR exact avant le nom");

  const parMat = affecterBulletin(
    parserPageBulletin(pageCegid(), 1),
    [salarie({ id: "par-mat", nom: "AUTRE", prenom: "Personne", matricule: "12" })],
    "123 456 789 01234"
  );
  assert(parMat.salarieId === "par-mat", "matricule + SIRET de l'employeur");

  const mauvaisSiret = affecterBulletin(
    parserPageBulletin(pageCegid(), 1),
    [salarie({ id: "par-mat", nom: "AUTRE", prenom: "Personne", matricule: "12" })],
    "11111111111111"
  );
  assert(mauvaisSiret.salarieId === null, "matricule seul, SIRET différent : pas d'affectation");

  const particule = parserPageBulletin(
    {
      largeur: 595,
      hauteur: 842,
      glyphes: [
        glyphe("BULLETIN DE SALAIRE", 40, 30),
        glyphe("M. de BONNEVAL Jean", 320, 110),
      ],
    },
    3
  );
  assert(
    particule.nom === "de BONNEVAL" && particule.prenom === "Jean",
    `particule lue (obtenu : ${particule.nom} ${particule.prenom})`
  );

  const monsieur = parserPageBulletin(
    {
      largeur: 595,
      hauteur: 842,
      glyphes: [
        glyphe("BULLETIN DE SALAIRE", 40, 30),
        glyphe("MR MARTIN Paul", 320, 110),
      ],
    },
    4
  );
  assert(monsieur.nom === "MARTIN" && monsieur.prenom === "Paul", "civilité MR lue");

  const rate = parserPageBulletin(
    {
      largeur: 595,
      hauteur: 842,
      glyphes: [
        glyphe("BULLETIN DE SALAIRE", 40, 30),
        glyphe("M AADD Jean", 320, 110),
      ],
    },
    5
  );
  assert(rate.erreurs.some((e) => e.includes("doubl")), "doublon restant signalé");
  assert(rate.statut === "erreur", "un doublon passe le statut en erreur");

  const ignoree = parserPageBulletin(
    { largeur: 595, hauteur: 842, glyphes: [glyphe("Page de garde", 40, 40)] },
    6
  );
  assert(ignoree.ignoree && ignoree.nom === null, "une page sans titre n'est pas un bulletin");

  const espaces = parserPageBulletin(
    {
      largeur: 595,
      hauteur: 842,
      glyphes: [
        glyphe("BULLETIN DE SALAIRE", 40, 30),
        glyphe("Acquis :", 24, 112),
        glyphe("1 234,50", 85, 112),
        glyphe("/", 140, 112),
        glyphe("2,00", 160, 112),
        glyphe("/", 190, 112),
      ],
    },
    7
  );
  assert(espaces.cp?.n1.acquis === 1234.5 && espaces.cp.n.acquis === 2, "nombres CP avec espace");

  const fauxSolde = parserPageBulletin(
    {
      largeur: 595,
      hauteur: 842,
      glyphes: [
        glyphe("BULLETIN DE SALAIRE", 40, 30),
        glyphe("Acquis :", 24, 112),
        glyphe("10.00", 85, 112),
        glyphe("/", 108, 112),
        glyphe("2.00", 123, 112),
        glyphe("/", 150, 112),
        glyphe("Total pris :", 24, 123),
        glyphe("1.00", 85, 123),
        glyphe("/", 108, 123),
        glyphe("0.00", 127, 123),
        glyphe("/", 150, 123),
        glyphe("Solde :", 24, 134),
        glyphe("8.00", 85, 134),
        glyphe("/", 108, 134),
        glyphe("2.00", 123, 134),
        glyphe("/", 150, 134),
      ],
    },
    5
  );
  assert(fauxSolde.cp?.n1.solde === 8, "le solde lu n'est pas recalculé");
  assert(fauxSolde.erreurs.some((e) => e.includes("CP N-1")), "écart de solde signalé");

  console.log(process.exitCode === 1 ? "\nDes tests ont échoué." : "\nTous les tests passent.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
