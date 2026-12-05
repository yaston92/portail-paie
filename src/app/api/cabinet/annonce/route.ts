import { NextResponse } from "next/server";
import { journaliser } from "@/lib/audit";
import { getApiProfile } from "@/lib/auth";
import { getCabinetActif, peutAdminCabinet } from "@/lib/cabinet";
import { destinatairesClientsParDossier, notifier } from "@/lib/notify";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

const TITRE_MAX = 80;
const CORPS_MAX = 500;

/**
 * Notification push (et dans l'application) à tous les comptes employeur
 * du cabinet actif. Réservé à l'administrateur et au directeur.
 */
export async function POST(request: Request) {
  const profile = await getApiProfile(["admin_cabinet", "collaborateur"]);
  if (!profile) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 403 });
  }
  const cabinet = await getCabinetActif();
  if (!cabinet || !peutAdminCabinet(profile, cabinet)) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 403 });
  }

  let body: { titre?: unknown; corps?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Message invalide." }, { status: 400 });
  }
  const titre = typeof body.titre === "string" ? body.titre.trim() : "";
  const corps = typeof body.corps === "string" ? body.corps.trim() : "";
  if (!titre || !corps) {
    return NextResponse.json(
      { error: "Indiquez un titre et un message." },
      { status: 400 }
    );
  }
  if (titre.length > TITRE_MAX || corps.length > CORPS_MAX) {
    return NextResponse.json(
      { error: `Titre : ${TITRE_MAX} caractères maximum. Message : ${CORPS_MAX}.` },
      { status: 400 }
    );
  }

  const admin = createAdminClient();
  const { data: dossiers, error } = await admin
    .from("dossiers")
    .select("id")
    .eq("cabinet_id", cabinet.id)
    .eq("archive", false);
  if (error) {
    return NextResponse.json({ error: "Impossible de lister les dossiers." }, { status: 500 });
  }
  const ids = (dossiers ?? []).map((d) => d.id as string);
  const parDossier = await destinatairesClientsParDossier(ids);
  const userIds = [...new Set([...parDossier.values()].flat())];
  if (userIds.length === 0) {
    return NextResponse.json(
      { error: "Aucun employeur à prévenir sur ce cabinet." },
      { status: 400 }
    );
  }

  await notifier({
    userIds,
    titre,
    corps,
    lien: "/client",
    email: false,
  });

  await journaliser({
    userId: profile.id,
    action: "annonce_clients",
    cibleType: "cabinet",
    cibleId: cabinet.id,
    details: { destinataires: userIds.length, titre },
  });

  return NextResponse.json({ ok: true, destinataires: userIds.length });
}
