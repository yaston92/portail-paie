import Link from "next/link";
import { redirect } from "next/navigation";
import { getProfile } from "@/lib/auth";
import { LecteurFichier } from "@/components/lecteur-fichier";
import { PageHeader } from "@/components/ui";

const KINDS = new Set(["document", "arret", "attestation", "note", "embauche"]);

export default async function VoirPiecePage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; id?: string; dossier?: string; type?: string; retour?: string }>;
}) {
  const profile = await getProfile();
  if (!profile) redirect("/login");
  const params = await searchParams;
  const kind = params.kind ?? "";
  const id = params.id ?? "";
  const retour = params.retour && params.retour.startsWith("/") && !params.retour.startsWith("//")
    ? params.retour
    : "/";
  if (!KINDS.has(kind) || !id) {
    return (
      <main className="max-w-5xl mx-auto px-4 py-8">
        <p className="text-sm text-gray-600">Document introuvable.</p>
      </main>
    );
  }

  return (
    <main className="max-w-5xl mx-auto px-4 py-6 space-y-4">
      <PageHeader
        titre="Document"
        actions={
          <Link href={retour} className="text-sm text-blue-700 hover:underline">
            Retour
          </Link>
        }
      />
      <LecteurFichier kind={kind} id={id} dossierId={params.dossier} type={params.type} />
    </main>
  );
}
