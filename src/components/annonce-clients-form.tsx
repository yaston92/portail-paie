"use client";

import { useState } from "react";
import { Alert, Button, Label, Textarea, Input } from "@/components/ui";
import { toastError, toastSuccess } from "@/lib/toast";

export function AnnonceClientsForm() {
  const [titre, setTitre] = useState("");
  const [corps, setCorps] = useState("");
  const [envoi, setEnvoi] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);

  async function envoyer() {
    setErreur(null);
    setMessage(null);
    const titreNet = titre.trim();
    const corpsNet = corps.trim();
    if (!titreNet || !corpsNet) {
      const msg = "Indiquez un titre et un message.";
      setErreur(msg);
      toastError(msg);
      return;
    }
    const confirme = window.confirm(
      `Envoyer « ${titreNet} » à tous les employeurs de ce cabinet ?`
    );
    if (!confirme) return;
    setEnvoi(true);
    try {
      const res = await fetch("/api/cabinet/annonce", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ titre: titreNet, corps: corpsNet }),
      });
      const json = (await res.json().catch(() => null)) as {
        error?: string;
        destinataires?: number;
      } | null;
      if (!res.ok || !json) {
        const msg = json?.error ?? "Envoi impossible.";
        setErreur(msg);
        toastError(msg);
        return;
      }
      const ok = `Notification envoyée à ${json.destinataires ?? 0} employeur(s).`;
      setMessage(ok);
      toastSuccess(ok);
      setTitre("");
      setCorps("");
    } catch {
      const msg = "Envoi impossible.";
      setErreur(msg);
      toastError(msg);
    } finally {
      setEnvoi(false);
    }
  }

  return (
    <div className="max-w-xl space-y-4">
      {erreur && <Alert variant="error">{erreur}</Alert>}
      {message && <Alert variant="success">{message}</Alert>}
      <div>
        <Label>Titre</Label>
        <Input
          value={titre}
          maxLength={80}
          placeholder="Mise à jour disponible"
          onChange={(e) => setTitre(e.target.value)}
        />
      </div>
      <div>
        <Label>Message</Label>
        <Textarea
          value={corps}
          maxLength={500}
          placeholder="Une nouvelle version de l'application est disponible. Mettez-la à jour pour continuer."
          onChange={(e) => setCorps(e.target.value)}
        />
      </div>
      <Button type="button" onClick={envoyer} disabled={envoi}>
        {envoi ? "Envoi…" : "Envoyer à tous les employeurs"}
      </Button>
    </div>
  );
}
