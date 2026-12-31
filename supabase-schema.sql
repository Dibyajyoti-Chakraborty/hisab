-- SECURITY NOTICE:
-- This lightweight sync table is designed for a private, trusted group of friends
-- sharing their own dedicated Supabase project alongside GitHub Pages.
-- Anyone holding your Supabase Project URL + Anon Key can read and update synced state.
-- Do NOT use this single-row schema for untrusted public multi-tenant deployments.

create table if not exists public.hisab_app_state (
  id text primary key check (id = 'global'),
  payload jsonb not null check (
    jsonb_typeof(payload) = 'object'
    and pg_column_size(payload) < 1048576
  ),
  updated_at timestamptz not null default now()
);

alter table public.hisab_app_state enable row level security;

-- Scope anon permissions strictly to SELECT / INSERT / UPDATE on `id = 'global'` (no DELETE)
drop policy if exists "Allow public read/write for app sync" on public.hisab_app_state;
drop policy if exists "Allow anon select global state" on public.hisab_app_state;
drop policy if exists "Allow anon insert global state" on public.hisab_app_state;
drop policy if exists "Allow anon update global state" on public.hisab_app_state;

create policy "Allow anon select global state"
  on public.hisab_app_state for select
  to anon using (id = 'global');

create policy "Allow anon insert global state"
  on public.hisab_app_state for insert
  to anon with check (id = 'global');

create policy "Allow anon update global state"
  on public.hisab_app_state for update
  to anon using (id = 'global') with check (id = 'global');
