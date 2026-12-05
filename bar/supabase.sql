-- Bar – Getränkebestand der Halle
-- Läuft im selben Supabase-Projekt wie Hebebühne/Halle und nutzt deren PIN-Prüfung
-- (hb_check_pin aus hebebuehne/supabase.sql: PIN 44 = 'user', Admin-PIN = 'admin').
--
-- Idee: Es gibt ein Journal (bar_buchungen) mit vier Arten:
--   zaehlung    – Bestand gezählt (absolute Zahlen je Getränk)
--   mitgebracht – Kästen/Flaschen gebracht (+), mit „bezahlt aus“ und Kosten
--   pfand       – Leergut weggebracht (nur Protokoll), mit Pfandgeld
--   geld        – Geld für Getränke gegeben
-- Den aktuellen Bestand schätzt die Seite selbst: letzte Zählung + Mitgebrachtes
-- − (Gäste der Halle-Termine × Flaschen pro Gast). Flaschen pro Gast lernt sie
-- aus dem Vergleich von Schätzung und nächster Zählung.

create table if not exists public.bar_produkte (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null check (char_length(trim(name)) between 1 and 40),
  flaschen_pro_kasten int  not null default 20 check (flaschen_pro_kasten between 1 and 100),
  aktiv              boolean not null default true,
  sort               int not null default 100,
  created_at         timestamptz not null default now()
);

create table if not exists public.bar_buchungen (
  id         uuid primary key default gen_random_uuid(),
  typ        text not null check (typ in ('zaehlung', 'mitgebracht', 'pfand', 'geld')),
  name       text not null check (char_length(trim(name)) between 1 and 40),
  datum      timestamptz not null default now(),
  kasse      text check (kasse is null or kasse in ('hallenkasse', 'jungskasse', 'privat')),
  betrag     numeric(8,2) check (betrag is null or betrag between 0 and 10000),
  notiz      text not null default '' check (char_length(notiz) <= 200),
  created_at timestamptz not null default now()
);
create index if not exists bar_buchungen_datum_idx on public.bar_buchungen (datum);

create table if not exists public.bar_positionen (
  id         uuid primary key default gen_random_uuid(),
  buchung_id uuid not null references public.bar_buchungen(id) on delete cascade,
  produkt_id uuid not null references public.bar_produkte(id) on delete cascade,
  kaesten    int not null default 0 check (kaesten between 0 and 500),
  flaschen   int not null default 0 check (flaschen between 0 and 5000)
);
create index if not exists bar_positionen_buchung_idx on public.bar_positionen (buchung_id);

-- Tatsächliche Gästezahl eines Halle-Termins (falls Zusagen nicht stimmen)
create table if not exists public.bar_gaeste (
  buchung_id uuid primary key references public.hebebuehne_buchungen(id) on delete cascade,
  gaeste     int not null check (gaeste between 0 and 2000)
);

create table if not exists public.bar_config (
  id                 int primary key check (id = 1),
  flaschen_pro_gast  numeric(5,2) not null default 4 check (flaschen_pro_gast between 0 and 50)
);
insert into public.bar_config (id) values (1) on conflict do nothing;

alter table public.bar_produkte   enable row level security;
alter table public.bar_buchungen  enable row level security;
alter table public.bar_positionen enable row level security;
alter table public.bar_gaeste     enable row level security;
alter table public.bar_config     enable row level security;
revoke all on public.bar_produkte, public.bar_buchungen, public.bar_positionen,
              public.bar_gaeste, public.bar_config from anon, authenticated;

-- Startsortiment (nur wenn noch leer)
insert into public.bar_produkte (name, flaschen_pro_kasten, sort)
select * from (values ('Carlsberg', 20, 10), ('Spezi', 20, 20), ('Spezi Zero', 20, 30)) v(name, n, s)
where not exists (select 1 from public.bar_produkte);

-- Alles auf einmal laden
create or replace function public.bar_daten(p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_role text := hb_check_pin(p_pin);
begin
  return jsonb_build_object(
    'rolle', v_role,
    'config', (select to_jsonb(c) - 'id' from bar_config c where id = 1),
    'produkte', coalesce((select jsonb_agg(to_jsonb(p) order by p.sort, p.name) from bar_produkte p), '[]'),
    'buchungen', coalesce((
      select jsonb_agg(to_jsonb(b) || jsonb_build_object('positionen', coalesce((
               select jsonb_agg(jsonb_build_object('produkt_id', x.produkt_id, 'kaesten', x.kaesten, 'flaschen', x.flaschen))
               from bar_positionen x where x.buchung_id = b.id), '[]'))
             order by b.datum)
      from bar_buchungen b), '[]'),
    'gaeste', coalesce((select jsonb_object_agg(g.buchung_id, g.gaeste) from bar_gaeste g), '{}')
  );
end;
$$;

create or replace function public.bar_buchung_add(
  p_pin text, p_typ text, p_name text, p_datum timestamptz,
  p_kasse text, p_betrag numeric, p_notiz text, p_positionen jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_id uuid;
  v_pos jsonb;
begin
  perform hb_check_pin(p_pin);
  if p_typ in ('mitgebracht', 'pfand', 'zaehlung') and coalesce(jsonb_array_length(p_positionen), 0) = 0 then
    raise exception 'KEINE_POSITIONEN';
  end if;
  if p_typ = 'geld' and coalesce(p_betrag, 0) <= 0 then
    raise exception 'BETRAG_FEHLT';
  end if;
  insert into bar_buchungen (typ, name, datum, kasse, betrag, notiz)
  values (p_typ, left(trim(p_name), 40), coalesce(p_datum, now()), nullif(p_kasse, ''),
          p_betrag, left(trim(coalesce(p_notiz, '')), 200))
  returning id into v_id;
  for v_pos in select * from jsonb_array_elements(coalesce(p_positionen, '[]')) loop
    insert into bar_positionen (buchung_id, produkt_id, kaesten, flaschen)
    values (v_id, (v_pos->>'produkt_id')::uuid,
            coalesce((v_pos->>'kaesten')::int, 0), coalesce((v_pos->>'flaschen')::int, 0));
  end loop;
  return v_id;
end;
$$;

-- Löschen: eigener Eintrag (gleicher Name) oder Admin
create or replace function public.bar_buchung_delete(p_pin text, p_id uuid, p_name text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if hb_check_pin(p_pin) = 'admin' then
    delete from bar_buchungen where id = p_id;
  else
    delete from bar_buchungen where id = p_id and lower(trim(name)) = lower(trim(p_name));
  end if;
  return found;
end;
$$;

create or replace function public.bar_produkt_add(p_pin text, p_name text, p_flaschen int)
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_id uuid;
begin
  perform hb_check_pin(p_pin);
  if (select count(*) from bar_produkte where aktiv) >= 40 then raise exception 'VOLL'; end if;
  insert into bar_produkte (name, flaschen_pro_kasten, sort)
  values (left(trim(p_name), 40), p_flaschen, (select coalesce(max(sort), 0) + 10 from bar_produkte))
  returning id into v_id;
  return v_id;
end;
$$;

-- Getränk ändern/ausblenden – nur Admin
create or replace function public.bar_produkt_update(p_pin text, p_id uuid, p_name text, p_flaschen int, p_aktiv boolean)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if hb_check_pin(p_pin) <> 'admin' then raise exception 'NUR_ADMIN'; end if;
  update bar_produkte
    set name = left(trim(p_name), 40), flaschen_pro_kasten = p_flaschen, aktiv = p_aktiv
    where id = p_id;
end;
$$;

-- Tatsächliche Gäste eines Halle-Termins setzen (null = Zusagen verwenden)
create or replace function public.bar_gaeste_set(p_pin text, p_buchung uuid, p_gaeste int)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform hb_check_pin(p_pin);
  if p_gaeste is null then
    delete from bar_gaeste where buchung_id = p_buchung;
  else
    insert into bar_gaeste (buchung_id, gaeste) values (p_buchung, p_gaeste)
    on conflict (buchung_id) do update set gaeste = excluded.gaeste;
  end if;
end;
$$;

-- Startwert „Flaschen pro Gast“ – nur Admin
create or replace function public.bar_config_set(p_pin text, p_flaschen_pro_gast numeric)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if hb_check_pin(p_pin) <> 'admin' then raise exception 'NUR_ADMIN'; end if;
  update bar_config set flaschen_pro_gast = p_flaschen_pro_gast where id = 1;
end;
$$;

revoke all on function public.bar_daten(text) from public;
revoke all on function public.bar_buchung_add(text, text, text, timestamptz, text, numeric, text, jsonb) from public;
revoke all on function public.bar_buchung_delete(text, uuid, text) from public;
revoke all on function public.bar_produkt_add(text, text, int) from public;
revoke all on function public.bar_produkt_update(text, uuid, text, int, boolean) from public;
revoke all on function public.bar_gaeste_set(text, uuid, int) from public;
revoke all on function public.bar_config_set(text, numeric) from public;
grant execute on function public.bar_daten(text) to anon, authenticated;
grant execute on function public.bar_buchung_add(text, text, text, timestamptz, text, numeric, text, jsonb) to anon, authenticated;
grant execute on function public.bar_buchung_delete(text, uuid, text) to anon, authenticated;
grant execute on function public.bar_produkt_add(text, text, int) to anon, authenticated;
grant execute on function public.bar_produkt_update(text, uuid, text, int, boolean) to anon, authenticated;
grant execute on function public.bar_gaeste_set(text, uuid, int) to anon, authenticated;
grant execute on function public.bar_config_set(text, numeric) to anon, authenticated;
