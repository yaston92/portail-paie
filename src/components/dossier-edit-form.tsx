"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Input, Label } from "@/components/ui";
import { ChoixCollaborateurs } from "@/components/choix-collaborateurs";
import { toastError, toastSuccess } from "@/lib/toast";
import { modifierDossier } from "@/app/cabinet/dossiers/actions";
import type { Dossier, Profile } from "@/lib/types";

/** Formulaire édition dossier avec toast de confirmation. */
export function DossierEditForm({
  dossier,
  collaborateurs,
  selection,
}: {
  dossier: Dossier;
  collaborateurs: Profile[];
  selection: string[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [suppression, setSuppression] = useState(false);
  const [archive, setArchive] = useState(dossier.archive);

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    if (archive) fd.set("archive", "on");
    else fd.delete("archive");

    startTransition(async () => {
      try {
        const result = await modifierDossier(dossier.id, fd);
        if (result && "error" in result && result.error) {
          toastError(result.error);
          return;
        }
        toastSuccess("Dossier enregistré");
        router.refresh();
      } catch {
        toastError("Échec de l'enregistrement");
      }
    });
  }

  async function supprimer() {
    const ok = window.confirm(
      `Supprimer le dossier ${dossier.sigle} et toutes ses données (salariés, bulletins, congés) ? Cette action est définitive.`
    );
    if (!ok) return;
    setSuppression(true);
    try {
      const res = await fetch(`/api/dossiers/${dossier.id}/supprimer`, { method: "POST" });
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        toastError(json?.error ?? "La suppression a échoué.");
        setSuppression(false);
        return;
      }
      toastSuccess("Dossier supprimé");
      router.push("/cabinet/dossiers");
      router.refresh();
    } catch {
      toastError("La suppression a échoué.");
      setSuppression(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <div className="grid sm:grid-cols-2 gap-3">
        <div>
          <Label>Sigle</Label>
          <Input name="sigle" defaultValue={dossier.sigle} required />
        </div>
        <div>
          <Label>Raison sociale</Label>
          <Input
            name="raison_sociale"
            defaultValue={dossier.raison_sociale}
            required
          />
        </div>
        <div>
          <Label>Email</Label>
          <Input name="email" type="email" defaultValue={dossier.email ?? ""} />
        </div>
        <div>
          <Label>Téléphone</Label>
          <Input name="telephone" defaultValue={dossier.telephone ?? ""} />
        </div>
        <div>
          <Label>SIRET</Label>
          <Input
            name="siret"
            inputMode="numeric"
            placeholder="14 chiffres"
            maxLength={17}
            defaultValue={dossier.siret ?? ""}
          />
        </div>
        <div>
          <Label>Convention collective</Label>
          <Input
            name="convention_collective"
            placeholder="ex. IDCC 1979 ou nom de la convention"
            defaultValue={dossier.convention_collective ?? ""}
          />
        </div>
      </div>
      <ChoixCollaborateurs collaborateurs={collaborateurs} selection={selection} />
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={archive}
          onChange={(e) => setArchive(e.target.checked)}
        />
        Dossier archivé
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="secondary" disabled={pending || suppression}>
          {pending ? "Enregistrement…" : "Enregistrer"}
        </Button>
        <Button type="button" variant="danger" disabled={pending || suppression} onClick={() => void supprimer()}>
          {suppression ? "Suppression…" : "Supprimer le dossier"}
        </Button>
      </div>
    </form>
  );
}
