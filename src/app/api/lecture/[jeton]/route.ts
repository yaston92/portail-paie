import { NextResponse } from "next/server";
import { contenuLecture } from "@/lib/lecture-fichier";

export const runtime = "nodejs";

/** Affiche le fichier dans le navigateur. Le lien expire au bout de dix minutes. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ jeton: string }> }
) {
  const { jeton } = await params;
  const fichier = await contenuLecture(jeton);
  if (!fichier) {
    return NextResponse.json({ error: "Lien expiré ou invalide" }, { status: 404 });
  }
  const nom = fichier.nom.replace(/[\r\n"]/g, "_").slice(0, 180);
  return new NextResponse(new Uint8Array(fichier.bytes), {
    headers: {
      "Content-Type": fichier.type,
      "Content-Disposition": `inline; filename="${nom}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
