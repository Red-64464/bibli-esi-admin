begin;
set local lock_timeout = '4s';
set local statement_timeout = '30s';

-- Transcrire une seule fois les anciens droits implicites. Un refus explicite
-- l'emporte toujours. Une création ultérieure part de droits explicites.
update public.bibli_profiles
set permissions = '{"dashboard":true,"livres_voir":true,"etudiants_voir":true,"prets_voir":true,"statistiques":true}'::jsonb
  || coalesce(permissions,'{}'::jsonb)
where role = 'librarian' and (permissions is null or jsonb_typeof(permissions) = 'object');

create or replace function private.bibli_has_permission(permission_key text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select from public.bibli_profiles
    where id = (select private.bibli_active_user_id())
      and (role = 'super_admin' or (
        role = 'librarian' and permission_key not in ('admins','parametres')
        and permissions -> permission_key = 'true'::jsonb
        and (permission_key !~ '^livres_' or permissions -> 'livres_voir' = 'true'::jsonb)
        and (permission_key !~ '^etudiants_' or permissions -> 'etudiants_voir' = 'true'::jsonb)
        and (permission_key !~ '^prets_' or permissions -> 'prets_voir' = 'true'::jsonb)
        and (permission_key !~ '^(prets_|reservations|notifications)' or
          (permissions -> 'etudiants_voir' = 'true'::jsonb and permissions -> 'livres_voir' = 'true'::jsonb))
      ))
  );
$$;

-- Aucun client ne peut créer un lien avec un compte Auth d'une autre
-- application. Les modifications de profils passent par bibli-admin.
drop policy if exists bibli_profiles_super_write on public.bibli_profiles;
revoke insert, update, delete on public.bibli_profiles from authenticated;
revoke all on public.bibli_activity_logs, public.bibli_amendes, public.bibli_book_lookup_cache,
 public.bibli_categories, public.bibli_etudiants, public.bibli_notification_logs, public.bibli_pending_books,
 public.bibli_prets, public.bibli_profiles, public.bibli_reservations from anon;
revoke insert, update, delete on public.bibli_public_settings from authenticated, anon;
revoke all on public.bibli_livres, public.bibli_settings from anon;
grant select (id,titre,sous_titre,auteur,isbn,editeur,annee,langue,categorie,tags,resume,description,
  emplacement,nb_exemplaires,exemplaires_total,exemplaires_disponibles,statut,disponible,couverture_url,date_ajout,nb_pages)
  on public.bibli_livres to anon;
grant select (key,value) on public.bibli_settings to anon;
revoke execute on function public.bibli_sync_category_from_book(), public.bibli_touch_updated_at() from public, anon, authenticated;

alter policy bibli_livres_public_read on public.bibli_livres to anon using (true);
alter policy bibli_livres_member_read on public.bibli_livres using ((select private.bibli_has_permission('livres_voir')));
alter policy bibli_etudiants_member_read on public.bibli_etudiants using ((select private.bibli_has_permission('etudiants_voir')));
alter policy bibli_prets_member_read on public.bibli_prets using ((select private.bibli_has_permission('prets_voir')));
alter policy bibli_amendes_member_read on public.bibli_amendes using ((select private.bibli_has_permission('etudiants_voir')));
alter policy bibli_notification_logs_admin_read on public.bibli_notification_logs using ((select private.bibli_has_permission('notifications')));
alter policy bibli_settings_member_read on public.bibli_settings using (
  (select private.is_bibli_super_admin()) or
  (key in ('accent_color','default_loan_days','max_books_per_student','block_overdue_borrowers','fine_rate_per_day')
    and (select private.is_bibli_member())) or
  (key in ('send_reminder_emails','reminder_days_before','remind_on_due_date','notify_overdue')
    and ((select private.bibli_has_permission('notifications')) or (select private.bibli_has_permission('prets_creer'))))
);
drop policy if exists bibli_categories_admin on public.bibli_categories;
create policy bibli_categories_reader on public.bibli_categories for select to authenticated
  using ((select private.bibli_has_permission('livres_voir')));
create policy bibli_categories_manager on public.bibli_categories for all to authenticated
  using ((select private.is_bibli_super_admin())) with check ((select private.is_bibli_super_admin()));

-- Entrées contrôlées aussi côté base. Les livres antérieurs à l'ISBN gardent NULL.
create or replace function private.bibli_valid_isbn(code text)
returns boolean immutable strict language sql set search_path = '' as $$
  select case
    when code = '0000000000' then false
    when code ~ '^97[89][0-9]{10}$' then
      (select sum(substr(code,i,1)::int * case when i % 2 = 1 then 1 else 3 end) % 10 = 0 from generate_series(1,13) i)
    when code ~ '^[0-9]{9}[0-9X]$' then
      (select sum((11-i) * case when substr(code,i,1) = 'X' then 10 else substr(code,i,1)::int end) % 11 = 0 from generate_series(1,10) i)
    else false
  end
$$;
revoke all on function private.bibli_valid_isbn(text) from public, anon;
grant execute on function private.bibli_valid_isbn(text) to authenticated, service_role;
alter table public.bibli_livres add constraint bibli_verified_isbn check (isbn is null or private.bibli_valid_isbn(isbn));
alter table public.bibli_livres add constraint bibli_book_input_lengths check (
  char_length(titre)<=500 and char_length(auteur)<=1000 and char_length(resume)<=20000
  and char_length(description)<=20000 and char_length(categorie)<=150 and char_length(couverture_url)<=2048
  and (couverture_url is null or couverture_url='' or couverture_url ~ '^https://[^[:space:]]+$')
  and nb_exemplaires <= 10000 and pg_column_size(tags) <= 8192
);
alter table public.bibli_etudiants add constraint bibli_student_input check (
  char_length(nom)<=140 and char_length(prenom)<=140 and char_length(notes_admin)<=10000
  and char_length(numero_etudiant)<=80 and char_length(telephone)<=60
  and (nullif(email,'') is null or (char_length(email)<=254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'))
);
alter table public.bibli_pending_books add constraint bibli_pending_paths check (
  cover_path ~ ('^'||id::text||'/cover\.(jpg|jpeg|webp|png)$')
  and evidence_path ~ ('^'||id::text||'/evidence\.(jpg|jpeg|webp|png)$')
) not valid;
alter table public.bibli_amendes add constraint bibli_amount check
  (montant between 0 and 100000 and jours_retard >= 0 and taux_journalier between 0 and 1000);

-- Medias. Le chemin des cartes privées inclut toujours l'identifiant du déposant.
update storage.buckets set public = true, file_size_limit=5242880,
  allowed_mime_types=array['image/jpeg','image/png','image/webp'] where id='bibli-covers';
alter policy bibli_student_cards_insert on storage.objects with check (
  bucket_id='bibli-student-cards' and (select private.bibli_has_permission('etudiants_ajouter'))
  and name ~ ('^'||(select auth.uid())::text||'/[a-f0-9-]{36}-(recto|verso)\.(jpg|jpeg|webp|png)$')
);
alter policy bibli_student_cards_delete on storage.objects using (
  bucket_id='bibli-student-cards' and (
    (select private.bibli_has_permission('etudiants_modifier')) or
    ((select private.bibli_has_permission('etudiants_ajouter')) and owner_id=(select auth.uid())::text
      and not exists(select 1 from public.bibli_etudiants e where name in (e.photo_carte_recto_path,e.photo_carte_verso_path)))
  )
);
alter policy bibli_covers_admin_insert on storage.objects with check (
  bucket_id='bibli-covers' and name ~ '^cover_[a-zA-Z0-9_-]{1,80}\.(jpg|jpeg|png|webp)$'
  and ((select private.bibli_has_permission('livres_ajouter')) or (select private.bibli_has_permission('livres_modifier')))
);
alter policy bibli_covers_admin_update on storage.objects with check (
  bucket_id='bibli-covers' and name ~ '^cover_[a-zA-Z0-9_-]{1,80}\.(jpg|jpeg|png|webp)$'
  and (select private.bibli_has_permission('livres_modifier'))
);
alter policy bibli_pending_books_files_insert on storage.objects with check (
  bucket_id='bibli-pending-books' and name ~ '^[0-9a-f-]{36}/(cover|evidence)\.(jpg|jpeg|png|webp)$'
  and (select private.bibli_has_permission('livres_ajouter'))
);

-- Horodater et attribuer les entrées client au rédacteur réel.
create or replace function private.bibli_stamp_log()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null then
    new.actor_id := private.bibli_active_user_id();
    select username into new.user_info from public.bibli_profiles where id = new.actor_id;
    if new.user_info is null then raise insufficient_privilege; end if;
    new.created_at := now();
    if char_length(new.description)>2000 or char_length(new.action_type)>80 then
      raise exception 'Entrée de journal trop longue';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.bibli_stamp_log() from public, anon, authenticated;
create trigger bibli_stamp_log before insert on public.bibli_activity_logs
  for each row execute function private.bibli_stamp_log();

-- Une ligne par acteur et par opération. Les workers partagent les mêmes
-- plafonds. Le nombre de lignes est borné par les profils existants.
create table private.bibli_usage (
  actor uuid references public.bibli_profiles(id) on delete cascade,
  operation text not null,
  starts_at timestamptz not null,
  hits integer not null check (hits>0),
  primary key (actor, operation)
);
revoke all on private.bibli_usage from public, anon, authenticated, service_role;
create or replace function public.bibli_take_quota(actor uuid, operation text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  bucket text;
  ceiling int;
  duration interval;
  admitted boolean;
begin
  if operation is null or actor is null or operation not in ('mail','lookup','ai','admin','create')
    or not exists (
      select 1 from public.bibli_profiles p join auth.users u on u.id=p.id
      where p.id=actor and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now())
      and (p.role='super_admin' or (
        p.role='librarian' and p.permissions->'livres_voir'='true'::jsonb
        and ((operation in ('lookup','ai') and p.permissions->'livres_ajouter'='true'::jsonb)
          or (operation='mail' and p.permissions->'notifications'='true'::jsonb
              and p.permissions->'etudiants_voir'='true'::jsonb))
      ))
    ) then return false; end if;
  foreach bucket in array (case when operation='ai' then array['ai','ai_day'] else array[operation] end) loop
    ceiling := case bucket when 'mail' then 5 when 'lookup' then 20 when 'ai' then 3
                           when 'ai_day' then 30 when 'admin' then 15 when 'create' then 4 end;
    duration := case bucket when 'mail' then interval '10 minutes' when 'ai_day' then interval '24 hours'
                            when 'create' then interval '10 minutes' else interval '1 minute' end;
    insert into private.bibli_usage as counter (actor,operation,starts_at,hits)
    values ($1,bucket,now(),1)
    on conflict on constraint bibli_usage_pkey do update set
      hits=case when counter.starts_at+duration<=now() then 1 else counter.hits+1 end,
      starts_at=case when counter.starts_at+duration<=now() then now() else counter.starts_at end
    where counter.starts_at+duration<=now() or counter.hits<ceiling
    returning true into admitted;
    if admitted is not true then return false; end if;
  end loop;
  return true;
end;
$$;
revoke all on function public.bibli_take_quota(uuid,text) from public, anon, authenticated;
grant execute on function public.bibli_take_quota(uuid,text) to service_role;
notify pgrst,'reload schema';
commit;
