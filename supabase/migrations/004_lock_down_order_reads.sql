-- Orders hold customer names, emails, phone numbers and addresses.
-- Migration 001 created "Enable read access for all users" policies, which let
-- anyone holding the public anon key (it ships in every page) read both tables
-- through the Supabase REST API. The site only reads orders server-side with
-- the service-role key, which bypasses RLS, so these policies can simply go.
-- RLS stays enabled, so with no policy the anon/authenticated roles see nothing.

drop policy if exists "Enable read access for all users" on public.orders;
drop policy if exists "Enable read access for all users" on public.order_items;
