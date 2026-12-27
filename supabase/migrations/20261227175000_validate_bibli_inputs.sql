begin;
set local lock_timeout = '4s';
set local statement_timeout = '30s';

create trigger bibli_pending_touch_updated_at before update on public.bibli_pending_books
  for each row execute function public.bibli_touch_updated_at();

-- Identité, références et photographies sont figées après le premier envoi.
create or replace function private.bibli_guard_pending()
returns trigger language plpgsql set search_path = '' as $$
begin
  if (new.id,new.created_by,new.cover_path,new.evidence_path) is distinct from
     (old.id,old.created_by,old.cover_path,old.evidence_path) then
    raise exception 'La référence et les photos du dossier ne peuvent pas être remplacées.';
  end if;
  return new;
end;
$$;
revoke all on function private.bibli_guard_pending() from public, anon, authenticated;
create trigger bibli_pending_identity before update on public.bibli_pending_books
  for each row execute function private.bibli_guard_pending();

alter table public.bibli_pending_books add constraint bibli_pending_limits
  check (char_length(raw_scan)<=500 and char_length(notes)<=10000 and char_length(ocr_text)<=30000
    and pg_column_size(ocr_data)<=65536 and pg_column_size(lookup_sources)<=32768);
alter table public.bibli_livres add constraint bibli_book_text check (
  char_length(editeur)<=500 and char_length(langue)<=100 and char_length(sous_titre)<=1000
);
alter table public.bibli_etudiants add constraint bibli_student_custom check (pg_column_size(champs_custom)<=65536);
alter table public.bibli_prets add constraint bibli_loan_text check (char_length(notes)<=10000);
alter table public.bibli_reservations add constraint bibli_reservation_text check (char_length(notes)<=10000);
alter table public.bibli_settings add constraint bibli_bounded_settings check (char_length(key)<=100 and char_length(value)<=65536);

-- Le format historique des matricules reste consultable. Ne refuser les
-- valeurs incorrectes qu'à la création ou au changement du matricule.
create or replace function private.bibli_check_student()
returns trigger language plpgsql set search_path = '' as $$
begin
  if (tg_op='INSERT' or new.numero_etudiant is distinct from old.numero_etudiant)
    and (new.numero_etudiant is null or new.numero_etudiant !~ '^[0-9]{4,12}$') then
    raise exception 'Vérifiez le numéro étudiant.';
  end if;
  return new;
end;
$$;
revoke all on function private.bibli_check_student() from public, anon, authenticated;
create trigger bibli_check_student before insert or update of numero_etudiant on public.bibli_etudiants
  for each row execute function private.bibli_check_student();

notify pgrst,'reload schema';
commit;
