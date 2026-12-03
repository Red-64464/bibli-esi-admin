-- Un jeton déjà émis peut rester valide après la révocation de sa session.
-- Les droits Bibl'ESI dépendent aussi de l'état actuel du compte.
create or replace function private.bibli_active_user_id()
returns uuid language sql stable security definer set search_path = '' as $$
  select id from auth.users
  where id = (select auth.uid())
    and deleted_at is null
    and (banned_until is null or banned_until <= now());
$$;
revoke all on function private.bibli_active_user_id() from public, anon;
grant execute on function private.bibli_active_user_id() to authenticated, service_role;

create or replace function private.is_bibli_member()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from public.bibli_profiles where id = (select private.bibli_active_user_id()));
$$;
create or replace function private.is_bibli_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select private.is_bibli_member();
$$;
create or replace function private.is_bibli_super_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from public.bibli_profiles where id = (select private.bibli_active_user_id()) and role = 'super_admin');
$$;
create or replace function private.bibli_has_permission(permission_key text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select from public.bibli_profiles
    where id = (select private.bibli_active_user_id())
      and (role = 'super_admin' or coalesce((permissions ->> permission_key)::boolean, false))
  );
$$;
alter policy bibli_profiles_self_or_super_read on public.bibli_profiles
  using (id = (select private.bibli_active_user_id()) or (select private.is_bibli_super_admin()));
