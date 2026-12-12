import { requireRole } from "@/lib/auth";
import { aujourdhuiParis } from "@/lib/demandes-conge";
import { chargerPlanningJour } from "@/lib/planning";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/ui";
import { PlanningClient } from "@/components/planning-client";

export default async function ClientPlanningPage() {
  const profile = await requireRole(["client"]);
  const jour = aujourdhuiParis();
  const initial = profile.dossier_id
    ? await chargerPlanningJour(await createClient(), profile.dossier_id, jour)
    : null;

  return (
    <div className="space-y-6">
      <PageHeader
        titre="Planning"
        sousTitre="Calendrier de lecture : qui est présent, en congé, en arrêt ou au repos. Rien ne se déclare ici, les informations viennent des horaires, des congés et des arrêts."
      />
      <PlanningClient initial={initial} />
    </div>
  );
}
