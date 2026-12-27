begin;
set local lock_timeout = '4s';
set local statement_timeout = '30s';

-- Un deuxième appel portant sur l'ancien stock ne doit jamais l'incrémenter.
-- Les anciens onglets doivent être actualisés avant la prochaine saisie.
revoke execute on function public.bibli_add_book_copy(uuid,text) from public, anon, authenticated, service_role;
create or replace function public.bibli_add_book_copy_if_current(book_id uuid, shelf text, expected_count int)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  result integer;
begin
  if not (private.bibli_has_permission('livres_ajouter') and private.bibli_has_permission('livres_modifier')) then
    raise insufficient_privilege;
  end if;
  if book_id is null or expected_count is null or expected_count not between 1 and 499
    or shelf is null or shelf !~ '^[1-5][A-E]$' then
    raise exception 'Vérifiez la quantité et l’étagère.';
  end if;
  update public.bibli_livres
     set nb_exemplaires=nb_exemplaires+1, emplacement=coalesce(nullif(emplacement,''),shelf)
   where id=book_id and nb_exemplaires=expected_count
     and (emplacement is null or emplacement='' or upper(emplacement) in (shelf,reverse(shelf)))
  returning nb_exemplaires into result;
  if result is distinct from expected_count+1 then
    raise exception using errcode='PT409', message='La quantité ou l’étagère a changé. Recherchez le livre et vérifiez sa fiche.';
  end if;
  return result;
end;
$$;
revoke all on function public.bibli_add_book_copy_if_current(uuid,text,int) from public, anon, authenticated, service_role;
grant execute on function public.bibli_add_book_copy_if_current(uuid,text,int) to authenticated;

-- L’application crée toujours un nouveau fichier de couverture. Les URL
-- existantes restent immuables, y compris les exemplaires des anciens tirages.
drop policy if exists bibli_covers_admin_delete on storage.objects;
drop policy if exists bibli_covers_admin_update on storage.objects;

-- Seul le déposant peut nettoyer une carte dont l’enregistrement a échoué.
-- Sérialiser le nettoyage avec le rattachement et vérifier les références
-- indépendamment des lignes que l’utilisateur peut voir dans son interface.
create or replace function private.bibli_can_remove_card(object_name text, object_owner text)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare actor text := private.bibli_active_user_id()::text;
begin
  if actor is null or object_owner is distinct from actor or object_name is null
    or not private.bibli_has_permission('etudiants_ajouter')
    or object_name !~ ('^'||actor||'/[a-f0-9-]{36}-(recto|verso)\.(jpg|jpeg|png|webp)$') then
    return false;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('bibli-card/'||object_name,0));
  return not exists (
    select 1 from public.bibli_etudiants
    where object_name in (photo_carte_recto_path,photo_carte_verso_path)
  );
end;
$$;
revoke all on function private.bibli_can_remove_card(text,text) from public,anon,authenticated,service_role;
grant execute on function private.bibli_can_remove_card(text,text) to authenticated;
alter policy bibli_student_cards_delete on storage.objects using (
  bucket_id='bibli-student-cards' and private.bibli_can_remove_card(name,owner_id)
);

create or replace function private.bibli_guard_card_paths()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
declare
  actor text;
  side text;
  object_name text;
begin
  if tg_op='UPDATE' and new.id is distinct from old.id then
    raise exception 'L’identifiant du lecteur est immuable.';
  end if;
  foreach side in array array['recto','verso'] loop
    object_name := case side when 'recto' then new.photo_carte_recto_path else new.photo_carte_verso_path end;
    if object_name is null or (tg_op='UPDATE' and object_name is not distinct from
        (case side when 'recto' then old.photo_carte_recto_path else old.photo_carte_verso_path end)) then
      continue;
    end if;
    actor := private.bibli_active_user_id()::text;
    if actor is null or new.id is null or not private.bibli_has_permission('etudiants_ajouter')
      or object_name !~ ('^'||actor||'/'||new.id::text||'-'||side||'\.(jpg|jpeg|png|webp)$') then
      raise exception 'Référence de carte invalide.';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('bibli-card/'||object_name,0));
    if not exists (
      select 1 from storage.objects where bucket_id='bibli-student-cards'
        and name=object_name and owner_id=actor
    ) then
      raise exception 'Carte absente ou inaccessible.';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function private.bibli_guard_card_paths() from public,anon,authenticated,service_role;
create trigger bibli_guard_cards before insert or update of id,photo_carte_recto_path,photo_carte_verso_path
on public.bibli_etudiants for each row execute function private.bibli_guard_card_paths();

notify pgrst,'reload schema';
commit;
