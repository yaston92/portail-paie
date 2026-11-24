import { NextResponse } from "next/server";
import { z } from "zod";
import { getApiProfile } from "@/lib/auth";
import { reporterArretsSurSaisie } from "@/lib/arrets-vers-saisie";
import { createAdminClient } from "@/lib/supabase/admin";

const schema = z.object({ saisieId: z.string().uuid() });

/** Rend les arrêts visibles dans la saisie, y compris en rémunération nette. */
export async function POST(request: Request) {
  const profile = await getApiProfile(["client"]);
  if (!profile?.dossier_id) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 403 });
  }
  const body = schema.safeParse(await request.json());
  if (!body.success) return NextResponse.json({ error: "Saisie invalide" }, { status: 400 });

  const admin = createAdminClient();
  const { data: saisie } = await admin
    .from("saisies_variables")
    .select("id, dossier_id, salarie_id, campagne_id")
    .eq("id", body.data.saisieId)
    .maybeSingle();
  const dossier = saisie?.dossier_id as string | undefined;
  if (!saisie || dossier !== profile.dossier_id) {
    return NextResponse.json({ error: "Saisie introuvable" }, { status: 404 });
  }
  const { data: campagne } = await admin
    .from("campagnes")
    .select("mois")
    .eq("id", saisie.campagne_id as string)
    .maybeSingle();
  const mois = campagne?.mois as string | undefined;
  if (!mois) return NextResponse.json({ ok: true });

  const { data: salarie } = await admin
    .from("salaries")
    .select("duree_hebdo")
    .eq("id", saisie.salarie_id as string)
    .maybeSingle();
  const heures = salarie?.duree_hebdo ? Number(salarie.duree_hebdo) / 5 : 7;
  await reporterArretsSurSaisie({
    saisieId: saisie.id as string,
    dossierId: dossier,
    salarieId: saisie.salarie_id as string,
    mois,
    heuresParJour: heures,
  });
  return NextResponse.json({ ok: true });
}
