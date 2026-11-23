"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button } from "@/components/ui";
import { toastError } from "@/lib/toast";

/** Relance le découpage s'il s'est arrêté, et propose un découpage page par page. */
export function DecoupageEnCours({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let ignore = false;
    void fetch(`/api/bulletins/uploads/${id}/reprendre`, { method: "POST" })
      .catch(() => undefined)
      .finally(() => {
        if (!ignore) router.refresh();
      });
    const timer = window.setInterval(() => router.refresh(), 4000);
    return () => {
      ignore = true;
      window.clearInterval(timer);
    };
  }, [id, router]);

  async function pages() {
    setBusy(true);
    try {
      const res = await fetch(`/api/bulletins/uploads/${id}/pages`, { method: "POST" });
      if (!res.ok) {
        toastError("Le découpage page par page n'a pas abouti.");
        setBusy(false);
        return;
      }
      router.refresh();
    } catch {
      toastError("Le découpage page par page n'a pas abouti.");
      setBusy(false);
    }
  }

  return (
    <Alert>
      <p>
        Le découpage automatique continue en arrière-plan. Vous pouvez quitter
        cette page : une notification arrivera lorsqu&apos;il sera prêt.
      </p>
      <div className="mt-3">
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void pages()}>
          {busy ? "Découpage…" : "Découper page par page maintenant"}
        </Button>
      </div>
    </Alert>
  );
}
