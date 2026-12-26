begin;

-- Conserver la compatibilité des anciens clients qui sélectionnent cette colonne.
-- Les mises à jour suivantes ne doivent pas réintroduire des valeurs retirées.
create or replace function private.bibli_clear_page_count()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.nb_pages := null;
  return new;
end;
$$;
revoke all on function private.bibli_clear_page_count() from public, anon, authenticated;
drop trigger if exists bibli_retire_page_count on public.bibli_livres;
create trigger bibli_retire_page_count before insert or update of nb_pages on public.bibli_livres
  for each row execute function private.bibli_clear_page_count();
update public.bibli_livres set nb_pages = null where nb_pages is not null;
update public.bibli_book_lookup_cache set metadata = metadata - 'nb_pages' where metadata ? 'nb_pages';

-- Les anciens ISBN-10 et les ISBN-13 correspondants désignent la même édition.
-- L'index évite deux insertions simultanées sans toucher aux notices existantes.
create unique index if not exists bibli_livres_unique_edition
on public.bibli_livres ((case when length(isbn) = 10 then '978' || left(isbn, 9) else left(isbn, 12) end))
where isbn ~ '^(97[89][0-9]{10}|[0-9]{9}[0-9Xx])$';
alter table public.bibli_livres add constraint bibli_shelf_required
  check (emplacement is not null and emplacement ~ '^[1-5][A-E]$');
alter table public.bibli_pending_books add constraint bibli_pending_shelf_required
  check (emplacement is not null and emplacement ~ '^[1-5][A-E]$');

-- Le worker privé réserve une ligne avant l'envoi et confirme ensuite.
grant select, insert, update, delete on public.bibli_notification_logs to service_role;
alter policy bibli_amendes_member_write on public.bibli_amendes
  using ((select private.bibli_has_permission('etudiants_modifier')))
  with check ((select private.bibli_has_permission('etudiants_modifier')));
notify pgrst, 'reload schema';
commit;
