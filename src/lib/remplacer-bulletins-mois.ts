import type { SupabaseClient } from "@supabase/supabase-js";
import { supprimerFichiers } from "@/lib/storage";

/** Retire les bulletins et dépôts déjà enregistrés pour ce dossier et ce mois. */
export async function remplacerBulletinsDuMois(
  admin: SupabaseClient,
  dossierId: string,
  mois: string,
  garderUploadId: string
): Promise<number> {
  const [{ data: uploads }, { data: bulletins }] = await Promise.all([
    admin
      .from("bulletin_uploads")
      .select("id, chemin")
      .eq("dossier_id", dossierId)
      .eq("mois", mois)
      .neq("id", garderUploadId),
    admin.from("bulletins").select("chemin").eq("dossier_id", dossierId).eq("mois", mois),
  ]);
  const anciens = uploads ?? [];
  const fichiers = bulletins ?? [];
  if (anciens.length === 0 && fichiers.length === 0) return 0;

  const chemins = [
    ...anciens.map((u) => u.chemin as string),
    ...fichiers.map((b) => b.chemin as string),
  ].filter((c) => c && c.length > 0);

  if (fichiers.length > 0) {
    await admin.from("bulletins").delete().eq("dossier_id", dossierId).eq("mois", mois);
  }
  if (anciens.length > 0) {
    await admin
      .from("bulletin_uploads")
      .delete()
      .in(
        "id",
        anciens.map((u) => u.id as string)
      );
  }
  await supprimerFichiers("bulletins", chemins);
  return anciens.length + fichiers.length;
}
