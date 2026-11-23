"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button } from "@/components/ui";

/** Suppression du compte, discrète, avec une confirmation explicite. */
export function SupprimerCompte() {
  const router = useRouter();
  const [ouvert, setOuvert] = useState(false);
  const [busy, setBusy] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);

  async function supprimer() {
    if (!window.confirm("Êtes-vous sûr de vouloir supprimer votre compte ? Cette action est définitive.")) {
      return;
    }
    setErreur(null);
    setBusy(true);
    try {
      const res = await fetch("/api/profil", { method: "DELETE" });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setErreur(json.error || "Suppression impossible.");
        setBusy(false);
        return;
      }
      router.replace("/login");
      router.refresh();
    } catch {
      setErreur("Suppression impossible. Réessayez.");
      setBusy(false);
    }
  }

  return (
    <div className="mt-10 border-t border-gray-100 pt-4">
      <button
        type="button"
        className="text-xs text-gray-400 hover:text-gray-600 hover:underline"
        onClick={() => setOuvert((v) => !v)}
      >
        Supprimer mon compte
      </button>
      {ouvert && (
        <div className="mt-3 max-w-lg space-y-3">
          <p className="text-sm text-gray-500">
            Vous ne pourrez plus vous connecter. Les dossiers, salariés et
            bulletins conservés par le cabinet ou l&apos;employeur restent en
            place, pour les obligations légales de paie.
          </p>
          {erreur && <Alert variant="error">{erreur}</Alert>}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="danger" disabled={busy} onClick={() => void supprimer()}>
              {busy ? "Suppression…" : "Confirmer la suppression"}
            </Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => setOuvert(false)}>
              Annuler
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
