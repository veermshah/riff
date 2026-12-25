-- What an account keeps: songs and notes, one row each, and nothing else.
-- For a Neon database with Neon Auth and the Data API switched on. The Data API
-- runs every request as `authenticated` with the caller's id in auth.uid(), so
-- the rules below are all that stands between one musician's songs and another's.

create schema if not exists private;
revoke all on schema private from public;

create table public.songs (
  -- Deleting the sign-in takes everything it owns with it.
  user_id uuid not null default auth.uid() references neon_auth."user" (id) on delete cascade,
  id text not null check (char_length(id) between 1 and 80),
  title text not null default '' check (char_length(title) <= 200),
  -- Null once deleted: the row stays so other computers hear about it, the song doesn't.
  data jsonb check (data is null or jsonb_typeof(data) = 'object'),
  -- The computer that wrote this version, to name in a conflict.
  device text not null default '' check (char_length(device) <= 60),
  bytes integer not null default 0 check (bytes <= 2000000),
  revision bigint not null default 1,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (user_id, id)
);

create table public.notes (
  user_id uuid not null default auth.uid() references neon_auth."user" (id) on delete cascade,
  id text not null check (char_length(id) between 1 and 80),
  title text not null default '' check (char_length(title) <= 200),
  data jsonb check (data is null or jsonb_typeof(data) = 'object'),
  device text not null default '' check (char_length(device) <= 60),
  bytes integer not null default 0 check (bytes <= 500000),
  revision bigint not null default 1,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (user_id, id)
);

-- Revisions, times and sizes are the database's business, whatever the caller sends.
-- Runs as its owner so it can add up both tables; it only ever looks at the row's own user.
create or replace function private.stamp() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  used bigint;
  live bigint;
  kept bigint;
begin
  if tg_op = 'UPDATE' then
    new.user_id := old.user_id;
    new.id := old.id;
    new.revision := old.revision + 1;
  else
    new.revision := 1;
  end if;
  new.updated_at := now();
  if new.data is null then
    new.deleted_at := now();
    new.title := '';
    new.bytes := 0;
  else
    new.deleted_at := null;
    new.bytes := octet_length(new.data::text);
  end if;

  -- One account can't fill the database for everybody else.
  -- One at a time per account, or requests sent together wouldn't count each other.
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));
  select coalesce(sum(r.bytes), 0), count(*) filter (where r.live), count(*) into used, live, kept
  from (
    select s.bytes, s.deleted_at is null as live from public.songs s
      where s.user_id = new.user_id and not (tg_table_name = 'songs' and s.id = new.id)
    union all
    select n.bytes, n.deleted_at is null from public.notes n
      where n.user_id = new.user_id and not (tg_table_name = 'notes' and n.id = new.id)
  ) r;
  -- Making something smaller, or deleting it, always works.
  if tg_op = 'UPDATE' and new.bytes <= old.bytes then
    return new;
  end if;
  if used + new.bytes > 50000000 or live >= 5000 or kept >= 20000 then
    raise exception 'account full' using errcode = 'PT413';
  end if;
  return new;
end $$;
revoke all on function private.stamp() from public;

create trigger stamp before insert or update on public.songs for each row execute function private.stamp();
create trigger stamp before insert or update on public.notes for each row execute function private.stamp();

alter table public.songs enable row level security;
alter table public.notes enable row level security;

create policy "read own" on public.songs for select to authenticated using (user_id = (select auth.uid()));
create policy "add own" on public.songs for insert to authenticated with check (user_id = (select auth.uid()));
create policy "change own" on public.songs for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "delete own" on public.songs for delete to authenticated using (user_id = (select auth.uid()));

create policy "read own" on public.notes for select to authenticated using (user_id = (select auth.uid()));
create policy "add own" on public.notes for insert to authenticated with check (user_id = (select auth.uid()));
create policy "change own" on public.notes for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "delete own" on public.notes for delete to authenticated using (user_id = (select auth.uid()));

-- Only these columns can be written, so a request can't even name another owner.
-- `anonymous` is given nothing.
revoke all on public.songs, public.notes from public, anonymous, authenticated;
grant usage on schema public to authenticated;
grant select, delete on public.songs, public.notes to authenticated;
grant insert (id, title, data, device), update (title, data, device) on public.songs, public.notes to authenticated;
