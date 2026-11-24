import { NextResponse } from "next/server";
import { z } from "zod";
import { getApiProfile } from "@/lib/auth";
import { journaliser } from "@/lib/audit";
import { moisLabel } from "@/lib/format";
import { notifier } from "@/lib/notify";
import { createAdminClient } from "@/lib/supabase/admin";

const schema = z.object({
  mois: z.string().regex(/^\d{4}-\d{2}-01$/),
});

/** L'employeur a contrôlé les bulletins : ils partent aux salariés. */
export async function POST(request: Request) {
  const profile = await getApiProfile(["client"]);
  if (!profile?.dossier_id) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 403 });
  }
  const body = schema.safeParse(await request.json());
  if (!body.success) {
    return NextResponse.json({ error: "Mois invalide" }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data: lignes, error } = await admin
    .from("bulletins")
    .select("id, salarie_id")
    .eq("dossier_id", profile.dossier_id)
    .eq("mois", body.data.mois)
    .eq("diffuse_aux_salaries", false);
  if (error) {
    return NextResponse.json(
      { error: "L'envoi aux salariés n'est pas encore disponible." },
      { status: 500 }
    );
  }
  if (!lignes?.length) {
    return NextResponse.json({ error: "Aucun bulletin en attente." }, { status: 400 });
  }

  const { error: maj } = await admin
    .from("bulletins")
    .update({ diffuse_aux_salaries: true })
    .in(
      "id",
      lignes.map((l) => l.id)
    );
  if (maj) {
    return NextResponse.json({ error: "Envoi impossible" }, { status: 500 });
  }

  const { data: salaries } = await admin
    .from("salaries")
    .select("id, prenom, profile_id, opposition_bulletin")
    .in(
      "id",
      lignes.map((l) => l.salarie_id)
    );
  const parId = new Map((salaries ?? []).map((s) => [s.id as string, s]));
  const libelleMois = moisLabel(body.data.mois);
  const bulletinParSalarie = new Map(lignes.map((l) => [l.salarie_id as string, l.id as string]));

  for (const salarie of parId.values()) {
    if (!salarie.profile_id || salarie.opposition_bulletin) continue;
    const bulletinId = bulletinParSalarie.get(salarie.id as string);
    const prenom = (salarie.prenom as string | null)?.trim() || "";
    await notifier({
      userIds: [salarie.profile_id as string],
      titre: `Votre bulletin de paie de ${libelleMois} est arrivé`,
      corps: prenom
        ? `Bonjour ${prenom}, votre bulletin de paie de ${libelleMois} est arrivé. Ouvrez-le pour le consulter à l'écran.`
        : `Votre bulletin de paie de ${libelleMois} est arrivé. Ouvrez-le pour le consulter à l'écran.`,
      lien: bulletinId ? `/voir-bulletin/${bulletinId}` : "/salarie",
      libelleLien: "Voir mon bulletin",
    });
  }

  await admin
    .from("campagnes")
    .update({
      statut: "bulletins_envoyes",
      traitee_at: new Date().toISOString(),
    })
    .eq("dossier_id", profile.dossier_id)
    .eq("mois", body.data.mois)
    .in("statut", ["ouverte", "envoyee", "cloturee_identique", "bulletins_envoyes"]);

  await journaliser({
    userId: profile.id,
    action: "diffusion_bulletins_salaries",
    cibleType: "dossier",
    cibleId: profile.dossier_id,
    dossierId: profile.dossier_id,
    details: { mois: body.data.mois, bulletins: lignes.length },
  });

  return NextResponse.json({ ok: true, envoyes: lignes.length });
}
