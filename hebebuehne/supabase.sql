-- Hebebühne – Buchungskalender
-- Läuft im Supabase-Projekt von dorfdulliracing.de.
--
-- Prinzip: Die Tabellen sind für den öffentlichen Schlüssel komplett gesperrt
-- (RLS an, keine Policies). Die Seite spricht nur mit Funktionen, die die PIN
-- prüfen: hb_role, hb_list, hb_add, hb_delete.
--
-- Zwei Kalender in einer Tabelle (Spalte kalender): 'hebebuehne' und 'halle'.
-- Der Halle-Kalender ist zusätzlich ohne PIN lesbar über halle_list
-- (Titel, Zeiten, Zusagen, Mitbringliste – keine Personen der Jungs) –
-- für dorfdulliracing.de/halle/. Dort kann jeder mit Namen zusagen und
-- Mitbring-Punkte übernehmen. Punkte anlegen/löschen nur mit PIN.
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

alter table public.hebebuehne_buchungen add column if not exists kalender text not null default 'hebebuehne';
alter table public.hebebuehne_buchungen drop constraint if exists hebebuehne_buchungen_kalender_check;
alter table public.hebebuehne_buchungen add constraint hebebuehne_buchungen_kalender_check
  check (kalender in ('hebebuehne', 'halle'));

alter table public.hebebuehne_buchungen drop constraint if exists hebebuehne_buchungen_person_check;
alter table public.hebebuehne_buchungen add constraint hebebuehne_buchungen_person_check
  check (person in ('patrick', 'jannik', 'justin', 'max', 'admin'));

drop index if exists public.hebebuehne_buchungen_zeit_idx;
create index if not exists hebebuehne_buchungen_kal_zeit_idx
  on public.hebebuehne_buchungen (kalender, start_at, end_at);

create table if not exists public.hebebuehne_config (
  id       int primary key check (id = 1),
  pin_hash text not null
);
alter table public.hebebuehne_config add column if not exists admin_pin_hash text;

-- Halle: Zusagen und Mitbringliste
create table if not exists public.halle_zusagen (
  id         uuid primary key default gen_random_uuid(),
  buchung_id uuid not null references public.hebebuehne_buchungen(id) on delete cascade,
  name       text not null check (char_length(trim(name)) between 1 and 40),
  created_at timestamptz not null default now()
);
create unique index if not exists halle_zusagen_uniq on public.halle_zusagen (buchung_id, lower(trim(name)));

create table if not exists public.halle_mitbringen (
  id              uuid primary key default gen_random_uuid(),
  buchung_id      uuid not null references public.hebebuehne_buchungen(id) on delete cascade,
  was             text not null check (char_length(trim(was)) between 1 and 80),
  uebernommen_von text check (uebernommen_von is null or char_length(uebernommen_von) <= 40),
  created_at      timestamptz not null default now()
);
create index if not exists halle_mitbringen_buchung_idx on public.halle_mitbringen (buchung_id);

alter table public.halle_zusagen    enable row level security;
alter table public.halle_mitbringen enable row level security;
revoke all on public.halle_zusagen    from anon, authenticated;
revoke all on public.halle_mitbringen from anon, authenticated;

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
drop function if exists public.hb_list(text, timestamptz, timestamptz);
create or replace function public.hb_list(
  p_pin text, p_von timestamptz, p_bis timestamptz, p_kalender text default 'hebebuehne'
)
returns setof public.hebebuehne_buchungen
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform hb_check_pin(p_pin);
  return query
    select * from hebebuehne_buchungen
    where kalender = p_kalender and start_at < p_bis and end_at > p_von
    order by start_at;
end;
$$;

-- Buchung anlegen
drop function if exists public.hb_add(text, text, text, timestamptz, timestamptz, boolean);
create or replace function public.hb_add(
  p_pin text, p_person text, p_titel text,
  p_start timestamptz, p_end timestamptz, p_ganztags boolean,
  p_kalender text default 'hebebuehne'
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
  insert into hebebuehne_buchungen (person, titel, start_at, end_at, ganztags, kalender)
  values (lower(p_person), left(trim(coalesce(p_titel, '')), 80), p_start, p_end,
          coalesce(p_ganztags, false), coalesce(p_kalender, 'hebebuehne'))
  returning * into r;
  return r;
end;
$$;

-- ── Halle öffentlich (ohne PIN) ──

-- Termine mit Zusagen und Mitbringliste
drop function if exists public.halle_list(timestamptz, timestamptz);
create or replace function public.halle_list(p_von timestamptz, p_bis timestamptz)
returns table (
  id uuid, titel text, start_at timestamptz, end_at timestamptz, ganztags boolean,
  zusagen jsonb, mitbringen jsonb
)
language sql
stable
security definer
set search_path = public
as $$
  select b.id, b.titel, b.start_at, b.end_at, b.ganztags,
    coalesce((select jsonb_agg(z.name order by z.created_at)
              from halle_zusagen z where z.buchung_id = b.id), '[]'::jsonb),
    coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'was', m.was, 'von', m.uebernommen_von) order by m.created_at)
              from halle_mitbringen m where m.buchung_id = b.id), '[]'::jsonb)
  from hebebuehne_buchungen b
  where b.kalender = 'halle' and b.start_at < p_bis and b.end_at > p_von
    and p_bis - p_von <= interval '400 days'
  order by b.start_at;
$$;

create or replace function public.halle_zusagen(p_buchung uuid, p_name text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text := left(trim(coalesce(p_name, '')), 40);
begin
  if v_name = '' then raise exception 'NAME_FEHLT'; end if;
  if not exists (select 1 from hebebuehne_buchungen where id = p_buchung and kalender = 'halle') then
    raise exception 'TERMIN_FEHLT';
  end if;
  if (select count(*) from halle_zusagen where buchung_id = p_buchung) >= 200 then
    raise exception 'VOLL';
  end if;
  insert into halle_zusagen (buchung_id, name) values (p_buchung, v_name) on conflict do nothing;
end;
$$;

create or replace function public.halle_absagen(p_buchung uuid, p_name text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from halle_zusagen where buchung_id = p_buchung and lower(trim(name)) = lower(trim(p_name));
  update halle_mitbringen set uebernommen_von = null
    where buchung_id = p_buchung and lower(uebernommen_von) = lower(trim(p_name));
end;
$$;

-- Mitbring-Punkt übernehmen – nur wer zugesagt hat
create or replace function public.halle_uebernehmen(p_item uuid, p_name text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text := left(trim(coalesce(p_name, '')), 40);
begin
  if not exists (
    select 1 from halle_mitbringen m join halle_zusagen z on z.buchung_id = m.buchung_id
    where m.id = p_item and lower(trim(z.name)) = lower(v_name)
  ) then
    raise exception 'ERST_ZUSAGEN';
  end if;
  update halle_mitbringen set uebernommen_von = v_name where id = p_item and uebernommen_von is null;
  return found;
end;
$$;

create or replace function public.halle_abgeben(p_item uuid, p_name text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update halle_mitbringen set uebernommen_von = null
    where id = p_item and lower(uebernommen_von) = lower(trim(p_name));
  return found;
end;
$$;

-- ── Mitbringliste pflegen (nur mit PIN) ──
create or replace function public.hb_item_add(p_pin text, p_buchung uuid, p_was text)
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_id uuid;
begin
  perform hb_check_pin(p_pin);
  if not exists (select 1 from hebebuehne_buchungen where id = p_buchung and kalender = 'halle') then
    raise exception 'TERMIN_FEHLT';
  end if;
  if (select count(*) from halle_mitbringen where buchung_id = p_buchung) >= 50 then
    raise exception 'VOLL';
  end if;
  insert into halle_mitbringen (buchung_id, was) values (p_buchung, left(trim(p_was), 80)) returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.hb_item_delete(p_pin text, p_item uuid)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform hb_check_pin(p_pin);
  delete from halle_mitbringen where id = p_item;
  return found;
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
revoke all on function public.hb_list(text, timestamptz, timestamptz, text) from public;
revoke all on function public.hb_add(text, text, text, timestamptz, timestamptz, boolean, text) from public;
revoke all on function public.hb_delete(text, uuid, text) from public;
revoke all on function public.halle_list(timestamptz, timestamptz) from public;
grant execute on function public.hb_list(text, timestamptz, timestamptz, text) to anon, authenticated;
grant execute on function public.hb_add(text, text, text, timestamptz, timestamptz, boolean, text) to anon, authenticated;
grant execute on function public.hb_delete(text, uuid, text) to anon, authenticated;
grant execute on function public.halle_list(timestamptz, timestamptz) to anon, authenticated;
revoke all on function public.halle_zusagen(uuid, text) from public;
revoke all on function public.halle_absagen(uuid, text) from public;
revoke all on function public.halle_uebernehmen(uuid, text) from public;
revoke all on function public.halle_abgeben(uuid, text) from public;
revoke all on function public.hb_item_add(text, uuid, text) from public;
revoke all on function public.hb_item_delete(text, uuid) from public;
grant execute on function public.halle_zusagen(uuid, text) to anon, authenticated;
grant execute on function public.halle_absagen(uuid, text) to anon, authenticated;
grant execute on function public.halle_uebernehmen(uuid, text) to anon, authenticated;
grant execute on function public.halle_abgeben(uuid, text) to anon, authenticated;
grant execute on function public.hb_item_add(text, uuid, text) to anon, authenticated;
grant execute on function public.hb_item_delete(text, uuid) to anon, authenticated;

-- ── Kommentare & GIFs zu Einträgen (nur mit PIN) ──
-- GIPHY-Schlüssel (nicht im Repo, nur im SQL-Editor setzen):
--   update public.hebebuehne_config set giphy_key = 'DEIN_GIPHY_KEY' where id = 1;
alter table public.hebebuehne_config add column if not exists giphy_key text;

create table if not exists public.hebebuehne_kommentare (
  id         uuid primary key default gen_random_uuid(),
  buchung_id uuid not null references public.hebebuehne_buchungen(id) on delete cascade,
  person     text not null check (person in ('patrick', 'jannik', 'justin', 'max', 'admin')),
  text       text not null default '' check (char_length(text) <= 500),
  gif_url    text check (gif_url is null or gif_url ~ '^https://(media[0-9]*|i)\.giphy\.com/'),
  gif_w      int check (gif_w is null or gif_w between 1 and 2000),
  gif_h      int check (gif_h is null or gif_h between 1 and 2000),
  created_at timestamptz not null default now(),
  check (char_length(trim(text)) > 0 or gif_url is not null)
);
create index if not exists hebebuehne_kommentare_buchung_idx on public.hebebuehne_kommentare (buchung_id, created_at);
alter table public.hebebuehne_kommentare enable row level security;
revoke all on public.hebebuehne_kommentare from anon, authenticated;

create or replace function public.hb_kommentare(p_pin text, p_ids uuid[])
returns setof public.hebebuehne_kommentare
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform hb_check_pin(p_pin);
  return query
    select * from hebebuehne_kommentare
    where buchung_id = any(p_ids[1:500])
    order by created_at;
end;
$$;

create or replace function public.hb_kommentar_add(
  p_pin text, p_buchung uuid, p_person text, p_text text,
  p_gif_url text default null, p_gif_w int default null, p_gif_h int default null
)
returns public.hebebuehne_kommentare
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  r hebebuehne_kommentare;
begin
  if hb_check_pin(p_pin) <> 'admin' and lower(p_person) = 'admin' then
    raise exception 'NUR_ADMIN' using errcode = '42501';
  end if;
  if not exists (select 1 from hebebuehne_buchungen where id = p_buchung) then
    raise exception 'TERMIN_FEHLT';
  end if;
  if (select count(*) from hebebuehne_kommentare where buchung_id = p_buchung) >= 300 then
    raise exception 'VOLL';
  end if;
  insert into hebebuehne_kommentare (buchung_id, person, text, gif_url, gif_w, gif_h)
  values (p_buchung, lower(p_person), left(trim(coalesce(p_text, '')), 500), nullif(p_gif_url, ''), p_gif_w, p_gif_h)
  returning * into r;
  return r;
end;
$$;

-- Löschen: eigener Kommentar, Admin darf alle
create or replace function public.hb_kommentar_delete(p_pin text, p_id uuid, p_person text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if hb_check_pin(p_pin) = 'admin' then
    delete from hebebuehne_kommentare where id = p_id;
  else
    delete from hebebuehne_kommentare where id = p_id and person = lower(p_person);
  end if;
  return found;
end;
$$;

-- GIPHY-Schlüssel nur nach richtiger PIN
create or replace function public.hb_giphy_key(p_pin text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform hb_check_pin(p_pin);
  return (select giphy_key from hebebuehne_config where id = 1);
end;
$$;

revoke all on function public.hb_kommentare(text, uuid[]) from public;
revoke all on function public.hb_kommentar_add(text, uuid, text, text, text, int, int) from public;
revoke all on function public.hb_kommentar_delete(text, uuid, text) from public;
revoke all on function public.hb_giphy_key(text) from public;
grant execute on function public.hb_kommentare(text, uuid[]) to anon, authenticated;
grant execute on function public.hb_kommentar_add(text, uuid, text, text, text, int, int) to anon, authenticated;
grant execute on function public.hb_kommentar_delete(text, uuid, text) to anon, authenticated;
grant execute on function public.hb_giphy_key(text) to anon, authenticated;
