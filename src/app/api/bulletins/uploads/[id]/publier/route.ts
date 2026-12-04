import { NextResponse } from "next/server";
import { getApiProfile } from "@/lib/auth";
import { refuserSansDroit } from "@/lib/droits-serveur";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { journaliser } from "@/lib/audit";
import { destinatairesClient, notifier } from "@/lib/notify";
import { PDFDocument } from "pdf-lib";
import { telechargerFichier, uploaderFichier } from "@/lib/storage";
import { enregistrerCharges, lireChargesEnregistrees, normaliserCharges } from "@/lib/charges";
import { moisLabel, moisVersParam, nomFichierBulletin, texteChargesPrelevement } from "@/lib/format";
import type { BulletinSegment, BulletinUpload, Salarie } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * Publication des bulletins après contrôle de l'appariement :
 * - refuse si des segments ne sont pas appariés à un salarié
 * - découpe le PDF global en un fichier par salarié
 * - renomme au format « SIGLE - NOM Prénom MM.AAAA.pdf »
 * - met à jour les soldes de CP extraits
 * - notifie le client et chaque salarié disposant d'un compte
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const profile = await getApiProfile(["admin_cabinet", "collaborateur"]);
  if (!profile) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 403 });
  }
  const refus = await refuserSansDroit(profile, "bulletins");
  if (refus) return refus;
  const { id } = await params;

  const supabase = await createClient();
  const { data: uploadData } = await supabase
    .from("bulletin_uploads")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (!uploadData) {
    return NextResponse.json({ error: "Upload inaccessible" }, { status: 403 });
  }
  const upload = uploadData as BulletinUpload;
  if (upload.statut === "publie") {
    return NextResponse.json({ error: "Déjà publié." }, { status: 400 });
  }

  let corps: {
    charges?: {
      montant?: unknown;
      periodicite?: unknown;
      montantTrimestre?: unknown;
    };
  } = {};
  if (request.headers.get("content-type")?.includes("application/json")) {
    try {
      const texte = await request.text();
      if (texte.trim()) corps = JSON.parse(texte) as typeof corps;
    } catch {
      return NextResponse.json(
        { error: "Le montant des charges n'est pas valide." },
        { status: 400 }
      );
    }
  }
  const lu = normaliserCharges(corps.charges);
  if (!lu.ok) {
    return NextResponse.json({ error: lu.erreur }, { status: 400 });
  }

  const admin = createAdminClient();
  const [{ data: segmentsData }, { data: dossier }] = await Promise.all([
    admin
      .from("bulletin_segments")
      .select("*")
      .eq("upload_id", id)
      .order("page_debut"),
    admin
      .from("dossiers")
      .select("sigle, raison_sociale")
      .eq("id", upload.dossier_id)
      .single(),
  ]);
  const segments = (segmentsData ?? []) as BulletinSegment[];

  if (segments.length === 0) {
    return NextResponse.json({ error: "Aucun segment à publier." }, { status: 400 });
  }
  const nonApparies = segments.filter((s) => !s.salarie_id);
  if (nonApparies.length > 0) {
    return NextResponse.json(
      {
        error: `Publication impossible : ${nonApparies.length} segment(s) non apparié(s). Corrigez l'appariement sur l'écran de contrôle.`,
      },
      { status: 400 }
    );
  }

  const { data: salariesData } = await admin
    .from("salaries")
    .select("*")
    .in(
      "id",
      segments.map((s) => s.salarie_id!)
    );
  const salarieParId = new Map(
    ((salariesData ?? []) as Salarie[]).map((s) => [s.id, s])
  );

  const source = await telechargerFichier("bulletins", upload.chemin);
  let sourceDoc: PDFDocument;
  try {
    sourceDoc = await PDFDocument.load(source, { ignoreEncryption: true });
  } catch {
    return NextResponse.json(
      { error: "Le PDF du dépôt n'a pas pu être ouvert." },
      { status: 400 }
    );
  }
  const pdfParSegment = new Map<string, Uint8Array>();
  try {
    for (const segment of segments) {
      pdfParSegment.set(
        segment.id,
        await pagesDuBulletin(sourceDoc, segment.page_debut, segment.page_fin)
      );
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : "Découpage du PDF impossible.";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  let envoiDiffere = true;
  const salariesNotifiables: {
    userId: string;
    bulletinId: string;
    prenom: string;
  }[] = [];

  async function publierSegment(segment: BulletinSegment) {
    const salarie = salarieParId.get(segment.salarie_id!);
    if (!salarie) return;

    const pdf = pdfParSegment.get(segment.id);
    if (!pdf) return;
    const nomFichier = nomFichierBulletin(
      dossier?.sigle ?? "",
      salarie.nom,
      salarie.prenom,
      upload.mois
    );
    const chemin = `dossiers/${upload.dossier_id}/${upload.mois}/${salarie.id}.pdf`;
    await uploaderFichier("bulletins", chemin, pdf, "application/pdf");

    const ligneBulletin = {
      dossier_id: upload.dossier_id,
      salarie_id: salarie.id,
      mois: upload.mois,
      chemin,
      nom_fichier: nomFichier,
      upload_id: id,
      published_at: new Date().toISOString(),
      diffuse_aux_salaries: false,
    };
    let { data: ligne, error: erreurLigne } = await admin
      .from("bulletins")
      .upsert(ligneBulletin, { onConflict: "salarie_id,mois" })
      .select("id")
      .single();
    if (erreurLigne && /diffuse_aux_salaries/.test(erreurLigne.message)) {
      envoiDiffere = false;
      const sansColonne = { ...ligneBulletin };
      delete (sansColonne as { diffuse_aux_salaries?: boolean }).diffuse_aux_salaries;
      const second = await admin
        .from("bulletins")
        .upsert(sansColonne, { onConflict: "salarie_id,mois" })
        .select("id")
        .single();
      ligne = second.data;
      erreurLigne = second.error;
    }
    if (erreurLigne) throw new Error(erreurLigne.message);

    // Soldes saisis à l'écran. On ne relit pas le PDF : sur un fichier sans texte, ça bloque la publication.
    const cpAcquisN1 = nombre(segment.cp_acquis_n1);
    const cpAcquisN = nombre(segment.cp_acquis_n);
    const cpPrisN1 = nombre(segment.cp_pris_n1);
    const cpPrisN = nombre(segment.cp_pris_n);
    let cpAcquis = nombre(segment.cp_acquis);
    let cpPris = nombre(segment.cp_pris);
    let cpRestant = nombre(segment.cp_restant);
    if (cpAcquis === null && (cpAcquisN1 !== null || cpAcquisN !== null)) {
      cpAcquis = arrondi((cpAcquisN1 ?? 0) + (cpAcquisN ?? 0));
    }
    if (cpPris === null && (cpPrisN1 !== null || cpPrisN !== null)) {
      cpPris = arrondi((cpPrisN1 ?? 0) + (cpPrisN ?? 0));
    }
    if (cpRestant === null && (cpAcquis !== null || cpPris !== null)) {
      cpRestant = arrondi((cpAcquis ?? 0) - (cpPris ?? 0));
    }

    const aDesCp =
      cpAcquis !== null ||
      cpPris !== null ||
      cpRestant !== null ||
      cpAcquisN1 !== null ||
      cpAcquisN !== null ||
      cpPrisN1 !== null ||
      cpPrisN !== null;
    if (aDesCp) {
      const restant =
        cpRestant ??
        (cpAcquis !== null && cpPris !== null
          ? Math.round((cpAcquis - cpPris) * 100) / 100
          : null);
      await admin.from("soldes_cp").upsert(
        {
          salarie_id: salarie.id,
          dossier_id: upload.dossier_id,
          acquis: cpAcquis,
          pris: cpPris,
          restant,
          acquis_n1: cpAcquisN1,
          acquis_n: cpAcquisN,
          pris_n1: cpPrisN1,
          pris_n: cpPrisN,
          source: "extraction",
          mois_reference: upload.mois,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "salarie_id" }
      );
    }

    // Notification du salarié (sauf opposition au bulletin dématérialisé)
    if (!envoiDiffere && ligne && salarie.profile_id && !salarie.opposition_bulletin) {
      salariesNotifiables.push({
        userId: salarie.profile_id,
        bulletinId: ligne.id,
        prenom: salarie.prenom?.trim() || "",
      });
    }
  }

  try {
    const lot = 4;
    for (let i = 0; i < segments.length; i += lot) {
      await Promise.all(segments.slice(i, i + lot).map((segment) => publierSegment(segment)));
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : "Publication impossible.";
    return NextResponse.json({ error: message }, { status: 500 });
  }

  await admin
    .from("bulletin_uploads")
    .update({ statut: "publie", published_at: new Date().toISOString() })
    .eq("id", id);

  if (!envoiDiffere) {
    await admin
      .from("campagnes")
      .update({
        statut: "bulletins_envoyes",
        traitee_at: new Date().toISOString(),
      })
      .eq("dossier_id", upload.dossier_id)
      .eq("mois", upload.mois)
      .in("statut", ["ouverte", "envoyee", "cloturee_identique", "bulletins_envoyes"]);
  }

  let chargesAnnoncees = lu.charges;
  if (chargesAnnoncees) {
    const sauve = await enregistrerCharges(upload.dossier_id, upload.mois, chargesAnnoncees);
    if (!sauve.ok) {
      return NextResponse.json(
        { error: "Bulletins publiés, mais les charges n'ont pas été enregistrées." },
        { status: sauve.statut }
      );
    }
  } else {
    chargesAnnoncees = await lireChargesEnregistrees(upload.dossier_id, upload.mois);
  }

  await journaliser({
    userId: profile.id,
    action: "publication_bulletins",
    cibleType: "bulletin_upload",
    cibleId: id,
    dossierId: upload.dossier_id,
    details: { bulletins: segments.length, mois: upload.mois },
  });

  const libelleMois = moisLabel(upload.mois);
  const clientIds = await destinatairesClient(upload.dossier_id);
  await Promise.all([
    notifier({
      userIds: clientIds,
      titre: `Les bulletins de paie de ${libelleMois} sont arrivés`,
      corps: `${
        envoiDiffere
          ? `Les bulletins de paie de ${libelleMois} sont arrivés : ${segments.length} bulletin(s). Ouvrez-les, puis validez pour les envoyer aux salariés.`
          : `Les bulletins de paie de ${libelleMois} sont arrivés : ${segments.length} bulletin(s). Ouvrez votre espace pour les consulter.`
      }${
        chargesAnnoncees ? `\n\n${texteChargesPrelevement(chargesAnnoncees)}` : ""
      }`,
      lien: `/client/bulletins/${moisVersParam(upload.mois)}`,
      libelleLien: "Voir les bulletins",
    }),
    ...salariesNotifiables.map((salarie) => {
      const corps = salarie.prenom
        ? `Bonjour ${salarie.prenom}, votre bulletin de paie de ${libelleMois} est arrivé. Ouvrez-le pour le consulter à l'écran. Vous pouvez aussi l'enregistrer si vous voulez le garder.`
        : `Votre bulletin de paie de ${libelleMois} est arrivé. Ouvrez-le pour le consulter à l'écran. Vous pouvez aussi l'enregistrer si vous voulez le garder.`;
      return notifier({
        userIds: [salarie.userId],
        titre: `Votre bulletin de paie de ${libelleMois} est arrivé`,
        corps,
        lien: `/voir-bulletin/${salarie.bulletinId}`,
        libelleLien: "Voir mon bulletin",
      });
    }),
  ]);

  return NextResponse.json({
    ok: true,
    publies: segments.length,
    enAttenteClient: envoiDiffere,
  });
}

function nombre(valeur: number | null | undefined): number | null {
  if (valeur == null || Number.isNaN(Number(valeur))) return null;
  return Number(valeur);
}

function arrondi(valeur: number): number {
  return Math.round(valeur * 100) / 100;
}

/** Découpe les pages dans le PDF déjà ouvert, sans le relire une fois par salarié. */
async function pagesDuBulletin(
  source: PDFDocument,
  pageDebut: number,
  pageFin: number
): Promise<Uint8Array> {
  const cible = await PDFDocument.create();
  const indices: number[] = [];
  const total = source.getPageCount();
  for (let i = pageDebut - 1; i < pageFin && i < total; i++) {
    if (i >= 0) indices.push(i);
  }
  if (indices.length === 0) {
    throw new Error("Pages du bulletin introuvables dans le PDF.");
  }
  const pages = await cible.copyPages(source, indices);
  pages.forEach((page) => cible.addPage(page));
  return cible.save();
}
