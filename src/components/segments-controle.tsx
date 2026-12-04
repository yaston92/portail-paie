"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { Alert, Badge, Button, Select, TableWrap, Td, Th } from "@/components/ui";
import { nombreVersSaisieFr, parseNombreFr, texteChargesPrelevement } from "@/lib/format";
import { toastError, toastSuccess } from "@/lib/toast";
import type { BulletinSegment } from "@/lib/types";

export interface ChargesAnnoncees {
  montant: number;
  periodicite: "mois" | "trimestre";
  montantTrimestre: number | null;
}

interface SalarieOption {
  id: string;
  nom: string;
  prenom: string;
  matricule: string | null;
}

interface Props {
  uploadId: string;
  segments: BulletinSegment[];
  salaries: SalarieOption[];
  publie: boolean;
  nbPages: number;
  /** False : consultation du découpage, sans correction ni publication. */
  peutModifier?: boolean;
  charges?: ChargesAnnoncees | null;
}

function couverture(segments: BulletinSegment[], nbPages: number) {
  const vues = new Array(nbPages + 1).fill(0);
  for (const s of segments) {
    const debut = Math.max(1, s.page_debut);
    const fin = Math.min(nbPages, s.page_fin);
    for (let p = debut; p <= fin; p++) vues[p] += 1;
  }
  const manquantes: number[] = [];
  const doubles: number[] = [];
  for (let p = 1; p <= nbPages; p++) {
    if (vues[p] === 0) manquantes.push(p);
    if (vues[p] > 1) doubles.push(p);
  }
  return { manquantes, doubles };
}

function listePages(pages: number[]): string {
  if (pages.length === 0) return "";
  if (pages.length <= 8) return pages.join(", ");
  return `${pages.slice(0, 8).join(", ")}…`;
}

/**
 * Écran de contrôle de l'appariement avant publication :
 * chaque segment (plage de pages) doit être rattaché au bon salarié.
 * Les soldes de CP extraits sont vérifiables et corrigeables.
 */
export function SegmentsControle({
  uploadId,
  segments: initiaux,
  salaries,
  publie,
  nbPages,
  peutModifier = true,
  charges = null,
}: Props) {
  const router = useRouter();
  const [segments, setSegments] = useState(initiaux);
  const [proposes] = useState(
    () => new Map(initiaux.map((s) => [s.id, s.salarie_id]))
  );
  const [erreur, setErreur] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [publication, setPublication] = useState(false);
  const [enregistrementCharges, setEnregistrementCharges] = useState(false);
  const [montantSaisi, setMontantSaisi] = useState(
    charges ? nombreVersSaisieFr(charges.montant) : ""
  );
  const [rythme, setRythme] = useState<"mois" | "trimestre">(charges?.periodicite ?? "mois");
  const [trimestreSaisi, setTrimestreSaisi] = useState(
    charges?.montantTrimestre != null ? nombreVersSaisieFr(charges.montantTrimestre) : ""
  );

  const nonApparies = segments.filter((s) => !s.salarie_id).length;
  const salariesAssignes = segments.map((s) => s.salarie_id).filter(Boolean);
  const doublons = new Set(
    salariesAssignes.filter((id, i) => salariesAssignes.indexOf(id) !== i)
  );

  async function majSegment(
    segmentId: string,
    champs: Partial<
      Pick<
        BulletinSegment,
        | "salarie_id"
        | "cp_acquis"
        | "cp_pris"
        | "cp_restant"
        | "cp_acquis_n1"
        | "cp_acquis_n"
        | "cp_pris_n1"
        | "cp_pris_n"
      >
    >
  ) {
    setErreur(null);
    setSegments((prev) =>
      prev.map((s) => (s.id === segmentId ? { ...s, ...champs } : s))
    );
    const supabase = createClient();
    const { error } = await supabase
      .from("bulletin_segments")
      .update(champs)
      .eq("id", segmentId);
    if (error) setErreur("Échec de l'enregistrement de la correction.");
  }

  async function supprimerSegment(segmentId: string) {
    setSegments((prev) => prev.filter((s) => s.id !== segmentId));
    const supabase = createClient();
    await supabase.from("bulletin_segments").delete().eq("id", segmentId);
  }

  function trier(liste: BulletinSegment[]) {
    return [...liste].sort((a, b) => a.page_debut - b.page_debut || a.page_fin - b.page_fin);
  }

  async function changerPages(segmentId: string, debutBrut: string, finBrut: string) {
    const debut = Number(debutBrut);
    const fin = Number(finBrut);
    if (!Number.isInteger(debut) || !Number.isInteger(fin) || debut < 1 || fin < debut || fin > nbPages) {
      toastError(`Indiquez des pages entre 1 et ${nbPages}, la fin après le début.`);
      return;
    }
    setSegments((prev) =>
      trier(prev.map((s) => (s.id === segmentId ? { ...s, page_debut: debut, page_fin: fin } : s)))
    );
    const supabase = createClient();
    const { error } = await supabase
      .from("bulletin_segments")
      .update({ page_debut: debut, page_fin: fin })
      .eq("id", segmentId);
    if (error) {
      toastError("Impossible d'enregistrer ces pages.");
      return;
    }
    toastSuccess(`Bulletin recalé sur les pages ${debut} à ${fin}.`);
  }

  async function couper(segment: BulletinSegment, apresBrut: string) {
    const apres = Number(apresBrut);
    if (!Number.isInteger(apres) || apres < segment.page_debut || apres >= segment.page_fin) {
      toastError("Choisissez une page au milieu du bulletin pour le couper.");
      return;
    }
    const supabase = createClient();
    const { error } = await supabase
      .from("bulletin_segments")
      .update({ page_fin: apres })
      .eq("id", segment.id);
    if (error) {
      toastError("Découpe impossible.");
      return;
    }
    const { data, error: insertError } = await supabase
      .from("bulletin_segments")
      .insert({
        upload_id: uploadId,
        page_debut: apres + 1,
        page_fin: segment.page_fin,
        salarie_id: null,
      })
      .select("*")
      .single();
    if (insertError || !data) {
      toastError("La deuxième partie n'a pas été créée.");
      return;
    }
    setSegments((prev) =>
      trier(
        prev.map((s) => (s.id === segment.id ? { ...s, page_fin: apres } : s)).concat(data as BulletinSegment)
      )
    );
    toastSuccess(`Coupé après la page ${apres}. Affectez le nouveau bulletin.`);
  }

  async function fusionner(index: number) {
    const courant = segments[index];
    const suivant = segments[index + 1];
    if (!courant || !suivant) return;
    const pageDebut = Math.min(courant.page_debut, suivant.page_debut);
    const pageFin = Math.max(courant.page_fin, suivant.page_fin);
    const supabase = createClient();
    const { error } = await supabase
      .from("bulletin_segments")
      .update({ page_debut: pageDebut, page_fin: pageFin })
      .eq("id", courant.id);
    if (error) {
      toastError("Fusion impossible.");
      return;
    }
    await supabase.from("bulletin_segments").delete().eq("id", suivant.id);
    setSegments((prev) =>
      trier(
        prev
          .filter((s) => s.id !== suivant.id)
          .map((s) => (s.id === courant.id ? { ...s, page_debut: pageDebut, page_fin: pageFin } : s))
      )
    );
    toastSuccess("Les deux parties forment un seul bulletin.");
  }

  async function ajouterBulletin() {
    const supabase = createClient();
    const { data, error } = await supabase
      .from("bulletin_segments")
      .insert({
        upload_id: uploadId,
        page_debut: 1,
        page_fin: 1,
        salarie_id: null,
      })
      .select("*")
      .single();
    if (error || !data) {
      toastError("Impossible d'ajouter un bulletin.");
      return;
    }
    setSegments((prev) => trier(prev.concat(data as BulletinSegment)));
  }

  function lireChargesSaisies():
    | { ok: true; charges: ChargesAnnoncees | null }
    | { ok: false; erreur: string } {
    if (montantSaisi.trim() === "") return { ok: true, charges: null };
    const montant = parseNombreFr(montantSaisi);
    const totalTrimestre = rythme === "trimestre" ? parseNombreFr(trimestreSaisi) : null;
    if (montant == null) {
      return { ok: false, erreur: "Le montant des charges n'est pas valide." };
    }
    if (rythme === "trimestre" && totalTrimestre == null) {
      return { ok: false, erreur: "Indiquez le montant total du trimestre." };
    }
    return {
      ok: true,
      charges: {
        montant,
        periodicite: rythme,
        montantTrimestre: totalTrimestre,
      },
    };
  }

  async function enregistrerCharges() {
    setErreur(null);
    const lu = lireChargesSaisies();
    if (!lu.ok) {
      setErreur(lu.erreur);
      toastError(lu.erreur);
      return;
    }
    if (!lu.charges) {
      const msg = "Indiquez le montant des charges à prélever.";
      setErreur(msg);
      toastError(msg);
      return;
    }
    setEnregistrementCharges(true);
    try {
      const res = await fetch(`/api/bulletins/uploads/${uploadId}/charges`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(lu.charges),
      });
      const json = (await res.json().catch(() => null)) as { error?: string; notifie?: boolean } | null;
      if (!res.ok || !json) {
        const msg = json?.error ?? "Les charges n'ont pas été enregistrées.";
        setErreur(msg);
        toastError(msg);
        return;
      }
      const ok = json.notifie
        ? "Charges enregistrées. L'employeur a été prévenu."
        : "Charges enregistrées. L'employeur les verra avec les bulletins.";
      setMessage(ok);
      toastSuccess(ok);
      router.refresh();
    } catch {
      const msg = "Les charges n'ont pas été enregistrées.";
      setErreur(msg);
      toastError(msg);
    } finally {
      setEnregistrementCharges(false);
    }
  }

  async function publier() {
    setErreur(null);
    const lu = lireChargesSaisies();
    if (!lu.ok) {
      setErreur(lu.erreur);
      toastError(lu.erreur);
      return;
    }
    setPublication(true);
    try {
      const res = await fetch(`/api/bulletins/uploads/${uploadId}/publier`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(lu.charges ? { charges: lu.charges } : {}),
      });
      const json = (await res.json().catch(() => null)) as {
        error?: string;
        publies?: number;
        enAttenteClient?: boolean;
      } | null;
      if (!res.ok || !json) {
        const msg =
          json?.error ??
          "La publication n'a pas répondu. Actualisez la page : les bulletins sont peut-être déjà chez l'employeur.";
        setErreur(msg);
        toastError(msg);
        router.refresh();
        return;
      }
      const ok = json.enAttenteClient
        ? `${json.publies} bulletin(s) envoyé(s) à l'employeur. Les salariés les recevront après sa validation.`
        : `${json.publies} bulletin(s) envoyé(s) à l'employeur.`;
      setMessage(ok);
      toastSuccess(ok);
      router.refresh();
    } catch {
      const msg =
        "La publication n'a pas répondu. Actualisez la page : les bulletins sont peut-être déjà chez l'employeur.";
      setErreur(msg);
      toastError(msg);
    } finally {
      setPublication(false);
    }
  }

  const { manquantes, doubles } = couverture(segments, nbPages);
  const fige = publie || !peutModifier;

  function nomSalarie(id: string | null) {
    const s = salaries.find((x) => x.id === id);
    return s ? `${s.nom} ${s.prenom}` : null;
  }

  return (
    <div className="space-y-4">
      {erreur && <Alert variant="error">{erreur}</Alert>}
      {message && <Alert variant="success">{message}</Alert>}
      {segments.length > 0 && segments.every((s) => !s.texte_apercu?.trim() && !s.salarie_id) && (
        <Alert>
          Les noms n&apos;ont pas été lus automatiquement. Chaque page est un
          bulletin : choisissez le salarié, puis publiez.
        </Alert>
      )}

      {!peutModifier && !publie && (
        <Alert>
          Consultation seule : le directeur n&apos;a pas autorisé la publication des bulletins.
        </Alert>
      )}

      <p className="text-sm text-gray-600">
        {nbPages} page{nbPages > 1 ? "s" : ""} dans le PDF, {segments.length} bulletin
        {segments.length > 1 ? "s" : ""} détecté{segments.length > 1 ? "s" : ""}. La lecture
        du PDF propose un salarié (numéro de sécurité sociale, matricule ou nom).
        Ouvrez le PDF, validez l&apos;envoi ou corrigez l&apos;affectation.
      </p>

      {!fige && (
        <div className="flex flex-wrap items-center gap-3">
          {nonApparies > 0 ? (
            <Badge variant="red">{nonApparies} à affecter manuellement</Badge>
          ) : (
            <Badge variant="green">Chaque bulletin a un salarié</Badge>
          )}
          {manquantes.length === 0 && doubles.length === 0 ? (
            <Badge variant="green">Toutes les pages sont couvertes une fois</Badge>
          ) : null}
          {manquantes.length > 0 && (
            <Badge variant="amber">Pages non attribuées : {listePages(manquantes)}</Badge>
          )}
          {doubles.length > 0 && (
            <Badge variant="red">Pages en double : {listePages(doubles)}</Badge>
          )}
          {doublons.size > 0 && (
            <Badge variant="amber">Un même salarié est sur plusieurs bulletins</Badge>
          )}
          <Button type="button" variant="secondary" onClick={() => void ajouterBulletin()}>
            Ajouter un bulletin
          </Button>
        </div>
      )}

      <TableWrap>
        <thead className="bg-gray-50">
          <tr>
            <Th>Pages</Th>
            <Th>Aperçu</Th>
            <Th>Salarié</Th>
            <Th>Acq. N-1</Th>
            <Th>Acq. N</Th>
            <Th>Pris N-1</Th>
            <Th>Pris N</Th>
            <Th>Solde</Th>
            {!fige && <Th></Th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {segments.map((seg, index) => (
            <tr key={seg.id} className={!seg.salarie_id && !publie ? "bg-red-50" : ""}>
              <Td className="whitespace-nowrap">
                {fige ? (
                  seg.page_debut === seg.page_fin
                    ? `p. ${seg.page_debut}`
                    : `p. ${seg.page_debut}–${seg.page_fin}`
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center gap-1">
                      <input
                        key={`${seg.id}-d-${seg.page_debut}`}
                        type="number"
                        min={1}
                        max={nbPages}
                        defaultValue={seg.page_debut}
                        aria-label="Page de début"
                        onBlur={(e) =>
                          void changerPages(seg.id, e.target.value, String(seg.page_fin))
                        }
                        className="w-14 rounded border border-gray-300 px-1 py-1 text-sm"
                      />
                      <span className="text-gray-400">à</span>
                      <input
                        key={`${seg.id}-f-${seg.page_fin}`}
                        type="number"
                        min={1}
                        max={nbPages}
                        defaultValue={seg.page_fin}
                        aria-label="Page de fin"
                        onBlur={(e) =>
                          void changerPages(seg.id, String(seg.page_debut), e.target.value)
                        }
                        className="w-14 rounded border border-gray-300 px-1 py-1 text-sm"
                      />
                    </div>
                    {seg.page_fin > seg.page_debut && (
                      <form
                        className="flex items-center gap-1"
                        onSubmit={(e) => {
                          e.preventDefault();
                          const valeur = new FormData(e.currentTarget).get("apres");
                          void couper(seg, String(valeur ?? ""));
                        }}
                      >
                        <span className="text-[11px] text-gray-500">Couper après</span>
                        <input
                          name="apres"
                          type="number"
                          min={seg.page_debut}
                          max={seg.page_fin - 1}
                          defaultValue={seg.page_debut}
                          className="w-14 rounded border border-gray-300 px-1 py-0.5 text-xs"
                        />
                        <button type="submit" className="text-xs text-blue-700 hover:underline">
                          Couper
                        </button>
                      </form>
                    )}
                    {index < segments.length - 1 && (
                      <button
                        type="button"
                        onClick={() => void fusionner(index)}
                        className="block text-xs text-blue-700 hover:underline"
                      >
                        Fusionner avec le suivant
                      </button>
                    )}
                  </div>
                )}
              </Td>
              <Td>
                <a
                  href={`/api/bulletins/uploads/${uploadId}/segment/${seg.id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-blue-700 hover:underline text-sm"
                >
                  Voir le PDF
                </a>
              </Td>
              <Td className="min-w-56">
                {fige ? (
                  nomSalarie(seg.salarie_id) ?? "-"
                ) : (
                  <Select
                    value={seg.salarie_id ?? ""}
                    onChange={(e) =>
                      majSegment(seg.id, { salarie_id: e.target.value || null })
                    }
                  >
                    <option value="">À affecter manuellement</option>
                    {salaries.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.nom} {s.prenom}
                        {s.matricule ? ` (${s.matricule})` : ""}
                      </option>
                    ))}
                  </Select>
                )}
                {!fige && seg.salarie_id && proposes.get(seg.id) === seg.salarie_id && (
                  <p className="mt-1 text-[11px] text-gray-500">Lu dans le bulletin</p>
                )}
                {!fige && seg.salarie_id && proposes.get(seg.id) !== seg.salarie_id && (
                  <p className="mt-1 text-[11px] text-gray-500">Affectation modifiée</p>
                )}
                {seg.texte_apercu ? (
                  <p className="mt-1 max-w-xs text-xs text-gray-500">{seg.texte_apercu}</p>
                ) : null}
              </Td>
              {(
                [
                  "cp_acquis_n1",
                  "cp_acquis_n",
                  "cp_pris_n1",
                  "cp_pris_n",
                  "cp_restant",
                ] as const
              ).map((champ) => (
                <Td key={champ}>
                  {fige ? (
                    (seg[champ] ??
                      (champ === "cp_restant" ? seg.cp_restant : null) ??
                      ":")
                  ) : (
                    <input
                      type="number"
                      step="0.01"
                      defaultValue={seg[champ] ?? ""}
                      onBlur={(e) => {
                        const brut =
                          e.target.value === "" ? null : parseFloat(e.target.value);
                        const val = brut == null || Number.isNaN(brut) ? null : brut;
                        const patch: Partial<BulletinSegment> = { [champ]: val };
                        if (champ !== "cp_restant") {
                          const next = { ...seg, ...patch };
                          const aN1 = next.cp_acquis_n1;
                          const aN = next.cp_acquis_n;
                          const pN1 = next.cp_pris_n1;
                          const pN = next.cp_pris_n;
                          if (aN1 != null || aN != null || pN1 != null || pN != null) {
                            const acquis = Math.round(((aN1 ?? 0) + (aN ?? 0)) * 100) / 100;
                            const pris = Math.round(((pN1 ?? 0) + (pN ?? 0)) * 100) / 100;
                            patch.cp_acquis = acquis;
                            patch.cp_pris = pris;
                            patch.cp_restant = Math.round((acquis - pris) * 100) / 100;
                          }
                        }
                        majSegment(seg.id, patch);
                      }}
                      key={
                        champ === "cp_restant"
                          ? `${seg.id}-solde-${seg.cp_restant ?? ""}`
                          : `${seg.id}-${champ}`
                      }
                      className="w-16 rounded border border-gray-300 px-1 py-1 text-sm"
                    />
                  )}
                </Td>
              ))}
              {!fige && (
                <Td>
                  <button
                    type="button"
                    onClick={() => supprimerSegment(seg.id)}
                    className="text-xs text-red-600 hover:underline"
                    title="Supprimer ce segment (il ne sera pas publié)"
                  >
                    Supprimer
                  </button>
                </Td>
              )}
            </tr>
          ))}
        </tbody>
      </TableWrap>

      {charges && !peutModifier && (
        <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm max-w-xl">
          <p className="font-medium mb-1">Charges à prélever</p>
          <p>{texteChargesPrelevement(charges)}</p>
        </div>
      )}

      {peutModifier && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-3 max-w-xl">
          <p className="font-medium">Charges à prélever</p>
          <p className="text-sm text-amber-950">
            URSSAF, retraite, prévoyance et mutuelle. Vous pouvez les indiquer
            maintenant, ou plus tard dans le mois : l&apos;envoi des bulletins
            n&apos;attend pas ce montant.
          </p>
          <label className="block text-sm">
            Montant qui sera prélevé
            <input
              inputMode="decimal"
              value={montantSaisi}
              onChange={(e) => setMontantSaisi(e.target.value)}
              placeholder="0,00"
              className="mt-1 w-full rounded border border-gray-300 bg-white px-2 py-1.5"
            />
          </label>
          <fieldset className="text-sm space-y-1">
            <legend className="mb-1">Quand ce montant est prélevé</legend>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="rythme-charges"
                checked={rythme === "mois"}
                onChange={() => setRythme("mois")}
              />
              Dès ce mois-ci
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="rythme-charges"
                checked={rythme === "trimestre"}
                onChange={() => setRythme("trimestre")}
              />
              Par trimestre
            </label>
          </fieldset>
          {rythme === "trimestre" && (
            <label className="block text-sm">
              Montant total du trimestre
              <input
                inputMode="decimal"
                value={trimestreSaisi}
                onChange={(e) => setTrimestreSaisi(e.target.value)}
                placeholder="0,00"
                className="mt-1 w-full rounded border border-gray-300 bg-white px-2 py-1.5"
              />
            </label>
          )}
          <Button onClick={enregistrerCharges} disabled={enregistrementCharges || publication}>
            {enregistrementCharges ? "Enregistrement…" : "Enregistrer les charges"}
          </Button>
        </div>
      )}

      {!fige && (
        <div className="flex items-center gap-4">
          <Button
            onClick={publier}
            disabled={publication || nonApparies > 0 || doubles.length > 0}
          >
            {publication ? "Publication…" : "Valider et publier"}
          </Button>
          {nonApparies > 0 && (
            <span className="text-sm text-red-600">
              Affectez chaque bulletin à un salarié avant de publier.
            </span>
          )}
          {doubles.length > 0 && (
            <span className="text-sm text-red-600">
              Des pages se recouvrent. Ajustez le découpage avant de publier.
            </span>
          )}
        </div>
      )}
    </div>
  );
}
