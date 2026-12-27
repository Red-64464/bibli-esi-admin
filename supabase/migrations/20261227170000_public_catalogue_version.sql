begin;

-- Un seul signal pour le catalogue et les horaires publics. Les requêtes
-- concurrentes prennent la même ligne et annulent le signal en cas de rollback.
create table if not exists private.bibli_public_revision (
  singleton boolean primary key default true check (singleton),
  revision uuid not null default gen_random_uuid()
);
revoke all on private.bibli_public_revision from public, anon, authenticated;
insert into private.bibli_public_revision default values on conflict do nothing;

create or replace function private.bibli_invalidate_public()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'bibli_settings' then
    if not (coalesce(new.key, '') in ('library_hours','library_is_closed','library_closed_message')
         or coalesce(old.key, '') in ('library_hours','library_is_closed','library_closed_message')) then
      return null;
    end if;
  end if;
  update private.bibli_public_revision set revision = gen_random_uuid() where singleton;
  return null;
end;
$$;
revoke all on function private.bibli_invalidate_public() from public, anon, authenticated;

drop trigger if exists bibli_public_change on public.bibli_livres;
create trigger bibli_public_change after insert or update or delete or truncate on public.bibli_livres
  for each statement execute function private.bibli_invalidate_public();

-- Une modification des paramètres privés ne doit pas générer d'événement public.
drop trigger if exists bibli_hours_change on public.bibli_settings;
create trigger bibli_hours_change after insert or update or delete on public.bibli_settings
  for each row execute function private.bibli_invalidate_public();

create or replace function public.bibli_public_version()
returns uuid language sql stable security definer set search_path = '' as $$
  select revision from private.bibli_public_revision where singleton
$$;
revoke all on function public.bibli_public_version() from public;
grant execute on function public.bibli_public_version() to anon, authenticated;
notify pgrst, 'reload schema';
commit;
