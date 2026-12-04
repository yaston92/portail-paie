-- Montant des charges annoncé au client au moment de l'envoi des paies.
create table if not exists public.charges_prelevement (
  id uuid primary key default gen_random_uuid(),
  dossier_id uuid not null references public.dossiers (id) on delete cascade,
  mois date not null,
  montant numeric(12, 2) not null,
  periodicite text not null check (periodicite in ('mois', 'trimestre')),
  montant_trimestre numeric(12, 2),
  updated_at timestamptz not null default now(),
  unique (dossier_id, mois),
  check (
    (periodicite = 'mois' and montant_trimestre is null)
    or (periodicite = 'trimestre' and montant_trimestre is not null)
  )
);

alter table public.charges_prelevement enable row level security;

drop policy if exists charges_prelevement_select on public.charges_prelevement;
create policy charges_prelevement_select on public.charges_prelevement
  for select using (public.can_read_dossier(dossier_id));
