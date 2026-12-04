-- Hebebühne – Buchungskalender
-- Läuft im Supabase-Projekt von dorfdulliracing.de.
--
-- Prinzip: Die Tabellen sind für den öffentlichen Schlüssel komplett gesperrt
-- (RLS an, keine Policies). Die Seite spricht nur mit drei Funktionen, die
-- jeweils die PIN prüfen: hb_list, hb_add, hb_delete.
--
-- Zwei PINs: die gemeinsame PIN für alle und eine Admin-PIN.
-- Admin darf jeden Eintrag löschen und als „Admin“ eintragen (z. B. Wartung).
--
-- PIN ändern (nicht im Repo speichern):
--   update public.hebebuehne_config set pin_hash       = extensions.crypt('NEUE_PIN',  extensions.gen_salt('bf')) where id = 1;
--   update public.hebebuehne_config set admin_pin_hash = extensions.crypt('ADMIN_PIN', extensions.gen_salt('bf')) where id = 1;

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.hebebuehne_buchungen (
  id         uuid primary key default gen_random_uuid(),
  person     text not null,
  titel      text not null default '' check (char_length(titel) <= 80),
  start_at   timestamptz not null,
  end_at     timestamptz not null,
  ganztags   boolean not null default false,
  created_at timestamptz not null default now(),
  check (end_at > start_at),
  check (end_at - start_at <= interval '31 days')
);

alter table public.hebebuehne_buchungen drop constraint if exists hebebuehne_buchungen_person_check;
alter table public.hebebuehne_buchungen add constraint hebebuehne_buchungen_person_check
  check (person in ('patrick', 'jannik', 'justin', 'max', 'admin'));

create index if not exists hebebuehne_buchungen_zeit_idx
  on public.hebebuehne_buchungen (start_at, end_at);

create table if not exists public.hebebuehne_config (
  id       int primary key check (id = 1),
  pin_hash text not null
);
alter table public.hebebuehne_config add column if not exists admin_pin_hash text;

alter table public.hebebuehne_buchungen enable row level security;
alter table public.hebebuehne_config    enable row level security;
revoke all on public.hebebuehne_buchungen from anon, authenticated;
revoke all on public.hebebuehne_config    from anon, authenticated;

-- interne PIN-Prüfung, liefert 'admin' oder 'user'
drop function if exists public.hb_check_pin(text);
create or replace function public.hb_check_pin(p_pin text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  c hebebuehne_config;
begin
  select * into c from hebebuehne_config where id = 1;
  if c.admin_pin_hash is not null and c.admin_pin_hash = crypt(coalesce(p_pin, ''), c.admin_pin_hash) then
    return 'admin';
  end if;
  if c.pin_hash is not null and c.pin_hash = crypt(coalesce(p_pin, ''), c.pin_hash) then
    return 'user';
  end if;
  raise exception 'FALSCHE_PIN' using errcode = '28P01';
end;
$$;
revoke all on function public.hb_check_pin(text) from public, anon, authenticated;

-- Rolle zur PIN (für die Anmeldung)
create or replace function public.hb_role(p_pin text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  return hb_check_pin(p_pin);
end;
$$;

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
  if hb_check_pin(p_pin) <> 'admin' and lower(p_person) = 'admin' then
    raise exception 'NUR_ADMIN' using errcode = '42501';
  end if;
  insert into hebebuehne_buchungen (person, titel, start_at, end_at, ganztags)
  values (lower(p_person), left(trim(coalesce(p_titel, '')), 80), p_start, p_end, coalesce(p_ganztags, false))
  returning * into r;
  return r;
end;
$$;

-- Buchung löschen – nur die eigene, Admin darf alle
create or replace function public.hb_delete(p_pin text, p_id uuid, p_person text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if hb_check_pin(p_pin) = 'admin' then
    delete from hebebuehne_buchungen where id = p_id;
  else
    delete from hebebuehne_buchungen where id = p_id and person = lower(p_person);
  end if;
  return found;
end;
$$;

revoke all on function public.hb_role(text) from public;
grant execute on function public.hb_role(text) to anon, authenticated;
revoke all on function public.hb_list(text, timestamptz, timestamptz) from public;
revoke all on function public.hb_add(text, text, text, timestamptz, timestamptz, boolean) from public;
revoke all on function public.hb_delete(text, uuid, text) from public;
grant execute on function public.hb_list(text, timestamptz, timestamptz) to anon, authenticated;
grant execute on function public.hb_add(text, text, text, timestamptz, timestamptz, boolean) to anon, authenticated;
grant execute on function public.hb_delete(text, uuid, text) to anon, authenticated;
