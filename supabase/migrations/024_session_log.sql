-- 024 — Registro de sesiones: contexto, sitio, desenlace y la segunda fecha.
--
-- Motivo (2026-12-03): una pieza muy pulida en casa falla la primera o segunda vez
-- que suena con público, y solo tras varias salidas se sostiene con ruido y miradas
-- alrededor. Son dos ejes —control y exposición— y el registro tiene que distinguirlos:
-- lo que refresca no siempre es lo que pule.
--
-- Aditiva y sin reescribir pasado: las marcas existentes quedan `personal` y sin
-- desenlace. El mediodía exacto delata cuándo hubo reconstrucción, no de qué tipo era.

begin;

-- ── 1. Tipo de registro, sitio y desenlace ────────────────────────────────
alter table public.pr_practice
  add column if not exists context text not null default 'personal',
  add column if not exists place text,
  add column if not exists outcome text;

do $do$
begin
  if not exists (select 1 from pg_constraint where conname = 'pr_practice_context_chk') then
    alter table public.pr_practice
      add constraint pr_practice_context_chk check (context in ('personal', 'session'));
  end if;

  -- `outcome` es el desenlace de una salida a público: aguantó, se quedó a medias,
  -- se rompió. `held` es el valor por defecto que pone el cliente —lo normal es que
  -- aguante— y las excepciones se marcan.
  if not exists (select 1 from pg_constraint where conname = 'pr_practice_outcome_chk') then
    alter table public.pr_practice
      add constraint pr_practice_outcome_chk
      check (outcome is null or outcome in ('held', 'shaky', 'broke'));
  end if;

  -- El desenlace solo tiene sentido en una salida: una marca personal no lo lleva.
  if not exists (select 1 from pg_constraint where conname = 'pr_practice_outcome_context_chk') then
    alter table public.pr_practice
      add constraint pr_practice_outcome_context_chk
      check (context = 'session' or outcome is null);
  end if;
end
$do$;

-- ── 2. La segunda fecha: lo último que se ha *trabajado*, no lo último tocado ──
alter table public.pr_repertoire add column if not exists last_personal_day date;

-- Todo lo anterior es personal: no se inventa cuáles eran sesiones.
update public.pr_repertoire
   set last_personal_day = last_practiced_day
 where last_personal_day is null;

-- ── 3. El trigger mantiene las dos fechas en la misma pasada ───────────────
create or replace function public.pr_practice_sync_day()
returns trigger
language plpgsql
as $$
declare
  rid uuid := coalesce(new.repertoire_id, old.repertoire_id);
  d date;
  pd date;
begin
  select max(day), max(day) filter (where context = 'personal')
    into d, pd
    from public.pr_practice
   where repertoire_id = rid;

  update public.pr_repertoire
     set last_practiced_day = d,
         last_personal_day = pd
   where id = rid;

  return null;
end;
$$;

drop trigger if exists pr_practice_sync_day_trg on public.pr_practice;

create trigger pr_practice_sync_day_trg
  after insert or update or delete on public.pr_practice
  for each row execute function public.pr_practice_sync_day();

-- ── 4. La RPC del desmarcado, con las dos columnas ─────────────────────────
create or replace function public.pr_recompute_last_practice(p_repertoire_id uuid)
returns void
language plpgsql
as $$
begin
  update public.pr_repertoire r
     set last_practiced_day = (
           select max(p.day) from public.pr_practice p where p.repertoire_id = r.id
         ),
         last_personal_day = (
           select max(p.day) filter (where p.context = 'personal')
             from public.pr_practice p where p.repertoire_id = r.id
         )
   where r.id = p_repertoire_id;
end;
$$;

commit;
