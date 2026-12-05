import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { getCabinetActif, peutAdminCabinet } from "@/lib/cabinet";
import { AnnonceClientsForm } from "@/components/annonce-clients-form";
import { PageHeader } from "@/components/ui";
import { ROLES_CABINET } from "@/lib/types";

export default async function AnnonceClientsPage() {
  const profile = await requireRole(ROLES_CABINET);
  const cabinet = await getCabinetActif();
  if (!cabinet) redirect("/cabinet/cabinets");
  if (!peutAdminCabinet(profile, cabinet)) redirect("/cabinet");

  return (
    <div>
      <PageHeader
        titre="Annonce aux employeurs"
        sousTitre="Notification sur le téléphone et dans l'application, pour tous les comptes employeur de ce cabinet. Les salariés ne sont pas prévenus, et aucun email n'est envoyé."
      />
      <AnnonceClientsForm />
    </div>
  );
}
