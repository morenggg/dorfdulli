-- Hebebühne – Buchungskalender
-- Läuft im Supabase-Projekt von dorfdulliracing.de.
--
-- Prinzip: Die Tabellen sind für den öffentlichen Schlüssel komplett gesperrt
-- (RLS an, keine Policies). Die Seite spricht nur mit drei Funktionen, die
-- jeweils die PIN prüfen: hb_list, hb_add, hb_delete.
--
-- PIN setzen/ändern (nicht im Repo speichern):
--   insert into public.hebebuehne_config (id, pin_hash)
--   values (1, extensions.crypt('NEUE_PIN', extensions.gen_salt('bf')))
--   on conflict (id) do update set pin_hash = excluded.pin_hash;

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.hebebuehne_buchungen (
  id         uuid primary key default gen_random_uuid(),
  person     text not null check (person in ('patrick', 'jannik', 'justin', 'max')),
  titel      text not null default '' check (char_length(titel) <= 80),
  start_at   timestamptz not null,
  end_at     timestamptz not null,
  ganztags   boolean not null default false,
  created_at timestamptz not null default now(),
  check (end_at > start_at),
  check (end_at - start_at <= interval '31 days')
);

create index if not exists hebebuehne_buchungen_zeit_idx
  on public.hebebuehne_buchungen (start_at, end_at);

create table if not exists public.hebebuehne_config (
  id       int primary key check (id = 1),
  pin_hash text not null
);

alter table public.hebebuehne_buchungen enable row level security;
alter table public.hebebuehne_config    enable row level security;
revoke all on public.hebebuehne_buchungen from anon, authenticated;
revoke all on public.hebebuehne_config    from anon, authenticated;

-- interne PIN-Prüfung
create or replace function public.hb_check_pin(p_pin text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not exists (
    select 1 from hebebuehne_config
    where id = 1 and pin_hash = crypt(coalesce(p_pin, ''), pin_hash)
  ) then
    raise exception 'FALSCHE_PIN' using errcode = '28P01';
  end if;
end;
$$;
revoke all on function public.hb_check_pin(text) from public, anon, authenticated;

-- Buchungen in einem Zeitraum
create or replace function public.hb_list(p_pin text, p_von timestamptz, p_bis timestamptz)
returns setof public.hebebuehne_buchungen
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform hb_check_pin(p_pin);
  return query
    select * from hebebuehne_buchungen
    where start_at < p_bis and end_at > p_von
    order by start_at;
end;
$$;

-- Buchung anlegen
create or replace function public.hb_add(
  p_pin text, p_person text, p_titel text,
  p_start timestamptz, p_end timestamptz, p_ganztags boolean
)
returns public.hebebuehne_buchungen
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  r hebebuehne_buchungen;
begin
  perform hb_check_pin(p_pin);
  insert into hebebuehne_buchungen (person, titel, start_at, end_at, ganztags)
  values (lower(p_person), left(trim(coalesce(p_titel, '')), 80), p_start, p_end, coalesce(p_ganztags, false))
  returning * into r;
  return r;
end;
$$;

-- Buchung löschen – nur die eigene
create or replace function public.hb_delete(p_pin text, p_id uuid, p_person text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform hb_check_pin(p_pin);
  delete from hebebuehne_buchungen where id = p_id and person = lower(p_person);
  return found;
end;
$$;

revoke all on function public.hb_list(text, timestamptz, timestamptz) from public;
revoke all on function public.hb_add(text, text, text, timestamptz, timestamptz, boolean) from public;
revoke all on function public.hb_delete(text, uuid, text) from public;
grant execute on function public.hb_list(text, timestamptz, timestamptz) to anon, authenticated;
grant execute on function public.hb_add(text, text, text, timestamptz, timestamptz, boolean) to anon, authenticated;
grant execute on function public.hb_delete(text, uuid, text) to anon, authenticated;
