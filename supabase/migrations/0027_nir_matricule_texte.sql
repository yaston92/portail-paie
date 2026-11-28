-- Le NIR et le matricule restent du texte.
-- Un numéro de 15 chiffres ne doit jamais être stocké en integer, bigint ou numeric :
-- ces types arrondissent ou refusent la valeur.
alter table public.salaries_sensibles
  alter column nir_chiffre type text;

alter table public.salaries
  alter column matricule type text;

alter table public.embauches
  alter column nir type text;
