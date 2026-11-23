import { createHmac, timingSafeEqual } from "crypto";
import { getApiProfile } from "@/lib/auth";
import { contentTypePourExtension, telechargerFichier } from "@/lib/storage";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import type { Embauche, Profile } from "@/lib/types";

const DUREE_SEC = 10 * 60;

export type KindLecture = "document" | "arret" | "attestation" | "note" | "embauche";

type Charge = { chemin: string; nom: string };

function secret(): string {
  const s = process.env.LIEN_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!s) throw new Error("Secret de lien manquant");
  return s;
}

export function creerJetonLecture(charge: {
  kind: KindLecture;
  id: string;
  dossierId?: string;
  type?: string;
}): string {
  const exp = Math.floor(Date.now() / 1000) + DUREE_SEC;
  const corps = Buffer.from(JSON.stringify({ ...charge, exp })).toString("base64url");
  const sig = createHmac("sha256", secret()).update(`fichier:${corps}`).digest("base64url");
  return `${corps}.${sig}`;
}

export function lireJetonLecture(jeton: string): {
  kind: KindLecture;
  id: string;
  dossierId?: string;
  type?: string;
} | null {
  const point = jeton.lastIndexOf(".");
  if (point <= 0) return null;
  const corps = jeton.slice(0, point);
  const sig = jeton.slice(point + 1);
  const attendu = createHmac("sha256", secret()).update(`fichier:${corps}`).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(attendu);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(corps, "base64url").toString("utf8")) as {
      kind?: KindLecture;
      id?: string;
      dossierId?: string;
      type?: string;
      exp?: number;
    };
    if (!data.kind || !data.id || !data.exp) return null;
    if (data.exp < Math.floor(Date.now() / 1000)) return null;
    return { kind: data.kind, id: data.id, dossierId: data.dossierId, type: data.type };
  } catch {
    return null;
  }
}

async function chargeAutorisee(
  profile: Profile,
  kind: KindLecture,
  id: string,
  dossierId?: string,
  type?: string
): Promise<Charge | null> {
  const supabase = await createClient();
  const admin = createAdminClient();

  if (kind === "document") {
    let { data: doc } = await supabase
      .from("salarie_documents")
      .select("chemin, nom_fichier, salarie_id")
      .eq("id", id)
      .maybeSingle();
    if (!doc && profile.role === "salarie" && profile.salarie_id) {
      const { data } = await admin
        .from("salarie_documents")
        .select("chemin, nom_fichier, salarie_id")
        .eq("id", id)
        .eq("salarie_id", profile.salarie_id)
        .maybeSingle();
      doc = data;
    }
    if (!doc?.chemin) return null;
    return { chemin: doc.chemin as string, nom: (doc.nom_fichier as string) || "document" };
  }

  if (kind === "arret") {
    let { data: arret } = await supabase
      .from("arrets_maladie")
      .select("justificatif_chemin, justificatif_nom, salarie_id")
      .eq("id", id)
      .maybeSingle();
    if (!arret && profile.role === "salarie" && profile.salarie_id) {
      const { data } = await admin
        .from("arrets_maladie")
        .select("justificatif_chemin, justificatif_nom, salarie_id")
        .eq("id", id)
        .eq("salarie_id", profile.salarie_id)
        .maybeSingle();
      arret = data;
    }
    if (!arret?.justificatif_chemin) return null;
    return {
      chemin: arret.justificatif_chemin as string,
      nom: (arret.justificatif_nom as string) || "arret.pdf",
    };
  }

  if (kind === "attestation") {
    if (!dossierId) return null;
    const { data: doc } = await supabase
      .from("dossier_attestations")
      .select("nom_fichier, chemin")
      .eq("id", id)
      .eq("dossier_id", dossierId)
      .maybeSingle();
    if (!doc?.chemin) return null;
    return { chemin: doc.chemin as string, nom: (doc.nom_fichier as string) || "attestation" };
  }

  if (kind === "note") {
    const { data: note } = await supabase
      .from("notes")
      .select("piece_chemin, piece_nom")
      .eq("id", id)
      .maybeSingle();
    if (!note?.piece_chemin) return null;
    return { chemin: note.piece_chemin as string, nom: (note.piece_nom as string) || "piece" };
  }

  if (kind === "embauche") {
    const { data } = await supabase.from("embauches").select("*").eq("id", id).maybeSingle();
    if (!data) return null;
    const embauche = data as Embauche;
    const typePiece = type === "carte_vitale" ? "vitale" : type;
    const chemin =
      typePiece === "recto"
        ? embauche.piece_identite_recto_chemin
        : typePiece === "verso"
          ? embauche.piece_identite_verso_chemin
          : typePiece === "vitale"
            ? embauche.carte_vitale_chemin
            : null;
    if (!chemin) return null;
    return { chemin, nom: `piece-${type || "embauche"}` };
  }

  return null;
}

export async function preparerLecture(opts: {
  kind: KindLecture;
  id: string;
  dossierId?: string;
  type?: string;
  origin: string;
}): Promise<string | null> {
  const profile = await getApiProfile();
  if (!profile) return null;
  const charge = await chargeAutorisee(profile, opts.kind, opts.id, opts.dossierId, opts.type);
  if (!charge) return null;
  const jeton = creerJetonLecture({
    kind: opts.kind,
    id: opts.id,
    dossierId: opts.dossierId,
    type: opts.type,
  });
  return `${opts.origin}/api/lecture/${jeton}`;
}

export async function contenuLecture(jeton: string): Promise<{
  bytes: Buffer;
  nom: string;
  type: string;
} | null> {
  const lu = lireJetonLecture(jeton);
  if (!lu) return null;
  const admin = createAdminClient();
  let chemin = "";
  let nom = "document";

  if (lu.kind === "document") {
    const { data } = await admin
      .from("salarie_documents")
      .select("chemin, nom_fichier")
      .eq("id", lu.id)
      .maybeSingle();
    if (!data?.chemin) return null;
    chemin = data.chemin as string;
    nom = (data.nom_fichier as string) || nom;
  } else if (lu.kind === "arret") {
    const { data } = await admin
      .from("arrets_maladie")
      .select("justificatif_chemin, justificatif_nom")
      .eq("id", lu.id)
      .maybeSingle();
    if (!data?.justificatif_chemin) return null;
    chemin = data.justificatif_chemin as string;
    nom = (data.justificatif_nom as string) || "arret.pdf";
  } else if (lu.kind === "attestation" && lu.dossierId) {
    const { data } = await admin
      .from("dossier_attestations")
      .select("chemin, nom_fichier")
      .eq("id", lu.id)
      .eq("dossier_id", lu.dossierId)
      .maybeSingle();
    if (!data?.chemin) return null;
    chemin = data.chemin as string;
    nom = (data.nom_fichier as string) || "attestation";
  } else if (lu.kind === "note") {
    const { data } = await admin
      .from("notes")
      .select("piece_chemin, piece_nom")
      .eq("id", lu.id)
      .maybeSingle();
    if (!data?.piece_chemin) return null;
    chemin = data.piece_chemin as string;
    nom = (data.piece_nom as string) || "piece";
  } else if (lu.kind === "embauche") {
    const { data } = await admin.from("embauches").select("*").eq("id", lu.id).maybeSingle();
    if (!data) return null;
    const embauche = data as Embauche;
    const typePiece = lu.type === "carte_vitale" ? "vitale" : lu.type;
    const cheminTrouve =
      typePiece === "recto"
        ? embauche.piece_identite_recto_chemin
        : typePiece === "verso"
          ? embauche.piece_identite_verso_chemin
          : typePiece === "vitale"
            ? embauche.carte_vitale_chemin
            : null;
    if (!cheminTrouve) return null;
    chemin = cheminTrouve;
    nom = `piece-${lu.type || "embauche"}`;
  } else {
    return null;
  }

  const bytes = await telechargerFichier("documents", chemin);
  const ext = nom.includes(".") ? nom.split(".").pop()!.toLowerCase() : "pdf";
  return { bytes, nom, type: contentTypePourExtension(ext) };
}
