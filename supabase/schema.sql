-- Alcohol Tracker Supabase schema (multi-device sync)
-- Run this in your Supabase project's SQL Editor.

create table if not exists public.alcohol_tracker_rooms (
  room_id text primary key,
  waiting_minutes integer not null default 60 check (waiting_minutes > 0),
  almost_ready_pct integer not null default 11 check (almost_ready_pct >= 0 and almost_ready_pct <= 100),
  confirm_pct integer not null default 89 check (confirm_pct >= 0 and confirm_pct <= 100),
  reset_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.alcohol_tracker_records (
  id text primary key,
  room_id text not null,
  user_id text not null,
  amount numeric(10, 2) not null check (amount >= 0),
  recorded_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_alcohol_tracker_records_room_recorded
  on public.alcohol_tracker_records (room_id, recorded_at asc);

-- Explicit Data API role grants (required when tables are not auto-exposed)
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete
  on public.alcohol_tracker_rooms, public.alcohol_tracker_records
  to anon, authenticated;

-- Enable Row-Level Security on both tables
alter table public.alcohol_tracker_rooms enable row level security;
alter table public.alcohol_tracker_records enable row level security;

-- Room-scoped RLS policies via x-room-id request header
-- Scalar subquery caches the header lookup per statement for query performance.
drop policy if exists "room_select" on public.alcohol_tracker_rooms;
create policy "room_select" on public.alcohol_tracker_rooms
  for select
  to anon, authenticated
  using (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  );

drop policy if exists "room_insert" on public.alcohol_tracker_rooms;
create policy "room_insert" on public.alcohol_tracker_rooms
  for insert
  to anon, authenticated
  with check (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  );

drop policy if exists "room_update" on public.alcohol_tracker_rooms;
create policy "room_update" on public.alcohol_tracker_rooms
  for update
  to anon, authenticated
  using (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  )
  with check (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  );

drop policy if exists "room_delete" on public.alcohol_tracker_rooms;
create policy "room_delete" on public.alcohol_tracker_rooms
  for delete
  to anon, authenticated
  using (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  );

drop policy if exists "records_select" on public.alcohol_tracker_records;
create policy "records_select" on public.alcohol_tracker_records
  for select
  to anon, authenticated
  using (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  );

drop policy if exists "records_insert" on public.alcohol_tracker_records;
create policy "records_insert" on public.alcohol_tracker_records
  for insert
  to anon, authenticated
  with check (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  );

drop policy if exists "records_update" on public.alcohol_tracker_records;
create policy "records_update" on public.alcohol_tracker_records
  for update
  to anon, authenticated
  using (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  )
  with check (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  );

drop policy if exists "records_delete" on public.alcohol_tracker_records;
create policy "records_delete" on public.alcohol_tracker_records
  for delete
  to anon, authenticated
  using (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  );

-- Enable Realtime postgres_changes on both tables idempotently
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'alcohol_tracker_rooms'
    ) then
      alter publication supabase_realtime add table public.alcohol_tracker_rooms;
    end if;

    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'alcohol_tracker_records'
    ) then
      alter publication supabase_realtime add table public.alcohol_tracker_records;
    end if;
  end if;
end
$$;
