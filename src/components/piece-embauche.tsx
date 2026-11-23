/** Ouvre la pièce dans l'application, avec un lien pour l'enregistrer. */
export function PieceEmbauche({
  id,
  type,
  chemin,
  label,
}: {
  id: string;
  type: string;
  chemin: string | null;
  label: string;
}) {
  if (!chemin) {
    return <p className="text-sm text-gray-500">{label} : non déposée</p>;
  }
  const voir = `/voir-piece?kind=embauche&id=${id}&type=${type}`;
  const telecharger = `/api/embauches/${id}/piece/${type}?telecharger=1`;

  return (
    <div className="space-y-1">
      <p className="text-sm font-medium text-gray-800">{label}</p>
      <a href={voir} className="text-sm text-blue-700 hover:underline">
        Ouvrir le document
      </a>
      <a href={telecharger} className="block text-xs text-blue-700 hover:underline">
        Télécharger
      </a>
    </div>
  );
}
