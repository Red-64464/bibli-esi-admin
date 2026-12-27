begin;
set local lock_timeout = '4s';
set local statement_timeout = '30s';

-- Un JWT existant ne survit pas à la suppression de sa session Bibl'ESI.
-- Aucune modification du système Auth partagé ou des comptes des autres sites.
create or replace function private.bibli_active_user_id()
returns uuid language sql stable security definer set search_path = '' as $$
  select u.id from auth.users u
    join auth.sessions s on s.user_id = u.id
  where u.id = (select auth.uid())
    and s.id = (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id')::uuid
    and (s.not_after is null or s.not_after>now())
    and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now())
$$;

-- Clé propre au compte pour les brouillons locaux. Aucun argument d’identité,
-- aucun accès aux clés des autres profils, y compris pour un super admin.
create table private.bibli_draft_keys (
  actor uuid primary key references public.bibli_profiles(id) on delete cascade,
  material bytea not null default extensions.gen_random_bytes(32)
);
revoke all on private.bibli_draft_keys from public, anon, authenticated, service_role;
create or replace function public.bibli_draft_key()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  owner_id uuid := private.bibli_active_user_id();
  result jsonb;
begin
  if owner_id is null or not private.is_bibli_member() then raise insufficient_privilege; end if;
  perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
  select jsonb_build_object('actor', actor, 'material', encode(material,'base64'))
    into result from private.bibli_draft_keys where actor=owner_id;
  if result is null then
    insert into private.bibli_draft_keys(actor) values (owner_id) on conflict do nothing;
    select jsonb_build_object('actor', actor, 'material', encode(material,'base64'))
      into result from private.bibli_draft_keys where actor=owner_id;
  end if;
  return result;
end;
$$;
revoke all on function public.bibli_draft_key() from public, anon, service_role;
grant execute on function public.bibli_draft_key() to authenticated;

-- Protéger les pièces justificatives liées à une fiche, indépendamment de la
-- visibilité de cette fiche pour le demandeur. Aucun remplacement en place.
alter table public.bibli_pending_books validate constraint bibli_pending_paths;
create or replace function private.bibli_detached_photo(object_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.bibli_has_permission('livres_supprimer') and not exists(
    select 1 from public.bibli_pending_books where object_name in (cover_path,evidence_path)
  )
$$;
revoke all on function private.bibli_detached_photo(text) from public, anon;
grant execute on function private.bibli_detached_photo(text) to authenticated;
alter policy bibli_pending_books_files_delete on storage.objects using (
  bucket_id='bibli-pending-books' and private.bibli_detached_photo(name)
);
drop policy if exists bibli_pending_books_files_update on storage.objects;
alter table public.bibli_prets add constraint bibli_loan_order check (
  (date_retour_prevue is null or date_retour_prevue>=date_pret) and
  (date_rappel is null or (date_rappel>=date_pret and (date_retour_prevue is null or date_rappel<=date_retour_prevue)))
  and (not rendu or date_retour is not null) and (rendu or statut<>'retourné')
);
alter table public.bibli_livres add constraint bibli_not_dummy_isbn check(isbn is null or isbn <> '0000000000');
notify pgrst,'reload schema';
commit;
