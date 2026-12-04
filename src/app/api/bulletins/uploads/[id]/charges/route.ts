import { NextResponse } from "next/server";
import { journaliser } from "@/lib/audit";
import { getApiProfile } from "@/lib/auth";
import { enregistrerCharges, normaliserCharges } from "@/lib/charges";
import { refuserSansDroit } from "@/lib/droits-serveur";
import { moisLabel, moisVersParam, texteChargesPrelevement } from "@/lib/format";
import { destinatairesClient, notifier } from "@/lib/notify";
import { createClient } from "@/lib/supabase/server";
import type { BulletinUpload } from "@/lib/types";

export const runtime = "nodejs";

/**
 * Saisie des charges à prélever, indépendante de l'envoi des bulletins.
 * Possible avant ou après la publication. Le client n'est prévenu
 * qu'une fois les bulletins déjà publiés.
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

  let body: {
    montant?: unknown;
    periodicite?: unknown;
    montantTrimestre?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Indiquez le montant des charges à prélever." },
      { status: 400 }
    );
  }
  const lu = normaliserCharges(body);
  if (!lu.ok) {
    return NextResponse.json({ error: lu.erreur }, { status: 400 });
  }
  if (!lu.charges) {
    return NextResponse.json(
      { error: "Indiquez le montant des charges à prélever." },
      { status: 400 }
    );
  }

  const sauve = await enregistrerCharges(upload.dossier_id, upload.mois, lu.charges);
  if (!sauve.ok) {
    return NextResponse.json({ error: sauve.erreur }, { status: sauve.statut });
  }

  await journaliser({
    userId: profile.id,
    action: "charges_prelevement",
    cibleType: "bulletin_upload",
    cibleId: id,
    dossierId: upload.dossier_id,
    details: {
      mois: upload.mois,
      montant: lu.charges.montant,
      periodicite: lu.charges.periodicite,
    },
  });

  const dejaPublie = upload.statut === "publie";
  if (dejaPublie) {
    const libelleMois = moisLabel(upload.mois);
    await notifier({
      userIds: await destinatairesClient(upload.dossier_id),
      titre: `Charges à prélever : ${libelleMois}`,
      corps: texteChargesPrelevement(lu.charges),
      lien: `/client/bulletins/${moisVersParam(upload.mois)}`,
      libelleLien: "Voir les bulletins",
    });
  }

  return NextResponse.json({ ok: true, notifie: dejaPublie });
}
