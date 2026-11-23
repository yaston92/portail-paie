"use client";

import { useEffect, useState } from "react";

/** Affiche un document déposé dans la page. */
export function LecteurFichier({
  kind,
  id,
  dossierId,
  type,
}: {
  kind: string;
  id: string;
  dossierId?: string;
  type?: string;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [image, setImage] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);

  useEffect(() => {
    let url: string | null = null;
    let ignore = false;
    void (async () => {
      const prep = await fetch("/api/lecture", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ kind, id, dossierId, type }),
      });
      const json = (await prep.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!prep.ok || !json.url) {
        if (!ignore) setErreur(json.error || "Ce document ne peut pas être affiché.");
        return;
      }
      const res = await fetch(json.url);
      if (!res.ok) {
        if (!ignore) setErreur("Ce document ne peut pas être affiché.");
        return;
      }
      const blob = await res.blob();
      const typeFichier = blob.type || res.headers.get("content-type") || "";
      url = URL.createObjectURL(blob);
      if (!ignore) {
        setImage(typeFichier.startsWith("image/"));
        setSrc(url);
      }
    })().catch(() => {
      if (!ignore) setErreur("Ce document ne peut pas être affiché.");
    });
    return () => {
      ignore = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [kind, id, dossierId, type]);

  if (erreur) return <p className="text-sm text-red-700">{erreur}</p>;
  if (!src) return <p className="text-sm text-gray-600">Ouverture du document…</p>;
  if (image) {
    return <img src={src} alt="" className="max-w-full rounded-lg border border-gray-200" />;
  }
  return (
    <object data={src} type="application/pdf" className="w-full h-[80vh] rounded-lg border border-gray-200">
      <iframe src={src} title="Document" className="w-full h-[80vh]" />
    </object>
  );
}
