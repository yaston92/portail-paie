import type { SupabaseClient } from "@supabase/supabase-js";
import { journaliser } from "@/lib/audit";
import { salariesAttendus } from "@/lib/campagne";
import { dechiffrer } from "@/lib/crypto";
import { notifier } from "@/lib/notify";
import { compterPagesPdf, segmentsUnePageChacun } from "@/lib/pdf-bulletins";
import { lireEtAffecterBulletins, segmentDepuisBulletin } from "@/lib/parser-bulletin";

/** Découpe un PDF déjà stocké et prévient la personne qui l'a déposé. */
export async function analyserBulletinDepose(opts: {
  admin: SupabaseClient;
  uploadId: string;
  dossierId: string;
  mois: string;
  userId: string;
  contenu: Buffer;
}): Promise<void> {
  const { admin, uploadId, dossierId, mois, userId, contenu } = opts;
  const { count: deja } = await admin
    .from("bulletin_segments")
    .select("id", { count: "exact", head: true })
    .eq("upload_id", uploadId);
  if ((deja ?? 0) > 0) {
    const { data: row } = await admin
      .from("bulletin_uploads")
      .select("nb_pages")
      .eq("id", uploadId)
      .maybeSingle();
    if (row?.nb_pages == null) {
      const pages = await compterPagesPdf(contenu);
      await admin.from("bulletin_uploads").update({ nb_pages: pages }).eq("id", uploadId);
    }
    return;
  }

  const nbPages = await compterPagesPdf(contenu);
  const { data: dossier } = await admin
    .from("dossiers")
    .select("siret")
    .eq("id", dossierId)
    .maybeSingle();

  const salaries = await salariesAttendus(admin, dossierId, mois);
  const ids = salaries.map((s) => s.id);
  const { data: sensibles } =
    ids.length > 0
      ? await admin
          .from("salaries_sensibles")
          .select("salarie_id, nir_chiffre")
          .in("salarie_id", ids)
      : { data: [] as { salarie_id: string; nir_chiffre: string }[] };
  const nirParId = new Map<string, string>();
  for (const row of sensibles ?? []) {
    try {
      nirParId.set(row.salarie_id, dechiffrer(row.nir_chiffre));
    } catch {
      /* NIR illisible : l'appariement se fera par matricule ou nom */
    }
  }
  const pourApparier = salaries.map((s) => ({
    id: s.id,
    nom: s.nom,
    prenom: s.prenom,
    matricule: s.matricule,
    nir: nirParId.get(s.id) ?? null,
  }));
  let bulletins: Awaited<ReturnType<typeof lireEtAffecterBulletins>> = [];
  try {
    let delai: ReturnType<typeof setTimeout> | undefined;
    bulletins = await Promise.race([
      lireEtAffecterBulletins(contenu, pourApparier, dossier?.siret ?? null),
      new Promise<typeof bulletins>((resolve) => {
        delai = setTimeout(() => resolve([]), 20000);
      }),
    ]);
    if (delai) clearTimeout(delai);
  } catch (e) {
    console.error("[bulletins/upload] lecture PDF impossible:", e);
  }
  const texteVide = bulletins.length === 0 || bulletins.every((b) => !b.aDuTexte);
  let parMatricule = false;
  let segments = texteVide
    ? segmentsUnePageChacun(bulletins.length || nbPages)
    : bulletins.filter((b) => !b.ignoree).map(segmentDepuisBulletin);
  if (texteVide) {
    segments = segments.map((s, i) => ({
      ...s,
      salarieId: pourApparier[i]?.id ?? null,
      texteApercu: pourApparier[i] ? "Ordre des matricules" : "",
    }));
    parMatricule = true;
  }

  if (segments.length > 0) {
    const { count: dejaAvantInsert } = await admin
      .from("bulletin_segments")
      .select("id", { count: "exact", head: true })
      .eq("upload_id", uploadId);
    if ((dejaAvantInsert ?? 0) > 0) {
      await admin.from("bulletin_uploads").update({ nb_pages: nbPages }).eq("id", uploadId);
      return;
    }
    const { error } = await admin.from("bulletin_segments").insert(
      segments.map((s) => ({
        upload_id: uploadId,
        page_debut: s.pageDebut,
        page_fin: s.pageFin,
        salarie_id: s.salarieId,
        cp_acquis: s.cpAcquis,
        cp_pris: s.cpPris,
        cp_restant: s.cpRestant,
        cp_acquis_n1: s.cpAcquisN1,
        cp_acquis_n: s.cpAcquisN,
        cp_pris_n1: s.cpPrisN1,
        cp_pris_n: s.cpPrisN,
        texte_apercu: s.texteApercu,
      }))
    );
    if (error) throw new Error(error.message);
  }

  await admin.from("bulletin_uploads").update({ nb_pages: nbPages }).eq("id", uploadId);

  await journaliser({
    userId,
    action: "upload_pdf_bulletins",
    cibleType: "bulletin_upload",
    cibleId: uploadId,
    dossierId,
    details: {
      pages: nbPages,
      segments: segments.length,
      non_apparies: segments.filter((s) => !s.salarieId).length,
    },
  });

  const nonApparies = segments.filter((s) => !s.salarieId).length;
  await notifier({
    userIds: [userId],
    titre: parMatricule
      ? "Découpage prêt, ordre des matricules"
      : "Découpage des bulletins terminé",
    corps: parMatricule
      ? `Les pages n'ont pas été lues. La première page est proposée au plus petit matricule, puis les suivants.${
          nonApparies > 0 ? ` ${nonApparies} page(s) restent sans salarié.` : ""
        } Contrôlez avant de publier.`
      : nonApparies > 0
        ? `${segments.length} bulletin(s) lu(s), ${nonApparies} à affecter manuellement.`
        : `${segments.length} bulletin(s) détecté(s). Vous pouvez contrôler puis publier.`,
    lien: `/cabinet/bulletins/uploads/${uploadId}`,
    email: false,
  });
}
