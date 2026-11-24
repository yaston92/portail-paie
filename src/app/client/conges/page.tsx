import { requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { Card, CardBody, PageHeader } from "@/components/ui";
import { CalendrierConges } from "@/components/calendrier-conges";
import { DemandesCongeListe } from "@/components/demandes-conge-liste";
import type { DemandeConge } from "@/lib/types";

export default async function ClientCongesPage() {
  const profile = await requireRole(["client"]);
  const supabase = await createClient();

  const [{ data }, { data: soldes }] = await Promise.all([
    supabase
      .from("demandes_conge")
      .select("*, salaries(nom, prenom)")
      .eq("dossier_id", profile.dossier_id!)
      .order("created_at", { ascending: false })
      .limit(200),
    supabase
      .from("soldes_cp")
      .select("salarie_id, restant")
      .eq("dossier_id", profile.dossier_id!),
  ]);
  const parSalarie = new Map(
    (soldes ?? []).map((s) => [s.salarie_id as string, s.restant as number | null])
  );

  const demandes = ((data ?? []) as (DemandeConge & {
    salaries?: { nom: string; prenom: string } | null;
  })[]).map((d) => ({
    ...d,
    solde_restant: parSalarie.get(d.salarie_id) ?? null,
  }));

  return (
    <div className="space-y-6">
      <PageHeader
        titre="Demandes de congés"
        sousTitre="Le calendrier montre le jour du mois. Validez ou refusez ensuite."
      />
      <Card>
        <CardBody>
          <CalendrierConges demandes={demandes} />
        </CardBody>
      </Card>
      <Card>
        <CardBody>
          <DemandesCongeListe initiales={demandes} />
        </CardBody>
      </Card>
    </div>
  );
}
