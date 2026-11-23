import { NextResponse } from "next/server";
import { preparerLecture, type KindLecture } from "@/lib/lecture-fichier";

const KINDS = new Set<KindLecture>(["document", "arret", "attestation", "note", "embauche"]);

/** Prépare un lien court pour ouvrir un document déjà déposé, sans le télécharger. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    kind?: KindLecture;
    id?: string;
    dossierId?: string;
    type?: string;
  } | null;
  if (!body?.kind || !KINDS.has(body.kind) || !body.id) {
    return NextResponse.json({ error: "Document invalide" }, { status: 400 });
  }
  const url = await preparerLecture({
    kind: body.kind,
    id: body.id,
    dossierId: body.dossierId,
    type: body.type,
    origin: new URL(request.url).origin,
  });
  if (!url) return NextResponse.json({ error: "Document inaccessible" }, { status: 403 });
  return NextResponse.json({ url });
}
