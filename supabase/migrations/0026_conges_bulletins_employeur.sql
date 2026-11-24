-- Suppression de congés : l'employeur valide avant que la demande disparaisse.
alter type public.demande_conge_statut add value if not exists 'suppression_demandee';

alter table public.demandes_conge
  add column if not exists statut_avant text;

-- Les bulletins arrivent d'abord chez l'employeur. Les salariés les voient après sa validation.
alter table public.bulletins
  add column if not exists diffuse_aux_salaries boolean not null default true;

drop policy if exists bulletins_select on public.bulletins;
create policy bulletins_select on public.bulletins
  for select using (
    public.can_read_dossier(dossier_id)
    or (
      public.app_role() = 'salarie'
      and salarie_id = public.app_salarie_id()
      and diffuse_aux_salaries = true
    )
  );
