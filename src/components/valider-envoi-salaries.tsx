"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { toastError, toastSuccess } from "@/lib/toast";

/** L'employeur ouvre les bulletins, puis les envoie aux salariés. */
export function ValiderEnvoiSalaries({
  mois,
  nombre,
}: {
  mois: string;
  nombre: number;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function envoyer() {
    if (
      !window.confirm(
        `Envoyer ${nombre} bulletin(s) aux salariés ? Ils pourront les ouvrir dans leur espace.`
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/client/bulletins/diffuser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mois }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toastError(json.error || "Envoi impossible");
        setBusy(false);
        return;
      }
      toastSuccess("Bulletins envoyés aux salariés");
      router.refresh();
    } catch {
      toastError("Envoi impossible");
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-amber-950">
        Ces bulletins sont chez vous. Les salariés ne les voient pas encore.
        Ouvrez-les, puis validez l&apos;envoi.
      </p>
      <Button type="button" disabled={busy} onClick={() => void envoyer()}>
        {busy ? "Envoi…" : "Valider et envoyer aux salariés"}
      </Button>
    </div>
  );
}
