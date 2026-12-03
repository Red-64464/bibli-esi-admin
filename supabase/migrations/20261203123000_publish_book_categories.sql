-- The books screen listens for category edits alongside book and loan changes.
-- Realtime still checks the existing grants and row-level access policies.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'bibli_categories'
  ) then
    alter publication supabase_realtime add table public.bibli_categories;
  end if;
end
$$;
