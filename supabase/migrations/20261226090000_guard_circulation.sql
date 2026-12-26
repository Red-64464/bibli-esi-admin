begin;

-- Deux postes peuvent réserver en même temps. Les entrées terminées restent
-- dans l'historique et ne bloquent pas une nouvelle réservation du même titre.
create unique index if not exists bibli_one_active_booking_per_student_book
  on public.bibli_reservations (etudiant_id, livre_id)
  where statut in ('en_attente', 'confirmee');

-- Intercepter aussi les suppressions directes des anciens clients. La
-- vérification doit voir toutes les réservations, même si le rôle ne peut
-- pas les lister. Ce trigger privé ne renvoie aucune donnée à l'appelant.
create or replace function private.bibli_guard_circulation_delete()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  student_id uuid;
  loan_id uuid;
begin
  if tg_table_name = 'bibli_prets' then
    if not old.rendu then
      raise exception 'Enregistrez le retour du livre avant de supprimer ce prêt.';
    end if;
    student_id := old.etudiant_id;
    loan_id := old.id;
  else
    student_id := old.id;
  end if;
  if exists (select from public.bibli_prets where etudiant_id = student_id and not rendu) then
    raise exception 'Enregistrez le retour de tous les livres avant de supprimer cet étudiant.';
  end if;
  if exists (select from public.bibli_reservations where etudiant_id = student_id
      and statut in ('en_attente', 'confirmee')) then
    raise exception 'Traitez les réservations actives avant de supprimer cet étudiant.';
  end if;
  if exists (select from public.bibli_amendes where (etudiant_id = student_id or pret_id = loan_id) and statut = 'impayee') then
    raise exception 'Traitez les amendes impayées avant de supprimer cet étudiant.';
  end if;
  return old;
end;
$$;
revoke all on function private.bibli_guard_circulation_delete() from public, anon, authenticated;

drop trigger if exists bibli_guard_student_delete on public.bibli_etudiants;
create trigger bibli_guard_student_delete before delete on public.bibli_etudiants
  for each row execute function private.bibli_guard_circulation_delete();
drop trigger if exists bibli_guard_loan_delete on public.bibli_prets;
create trigger bibli_guard_loan_delete before delete on public.bibli_prets
  for each row execute function private.bibli_guard_circulation_delete();

-- Une seule transaction. Les autorisations de suppression restent celles
-- des tables, notamment pour l'historique de prêts (super-administrateur).
create or replace function public.bibli_delete_student(student_id uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.bibli_etudiants where id = student_id;
  if not found then
    raise exception 'Étudiant introuvable ou accès refusé.';
  end if;
  delete from public.bibli_prets where etudiant_id = student_id and rendu;
  delete from public.bibli_etudiants where id = student_id;
  if not found then
    raise exception 'Suppression refusée.';
  end if;
exception when foreign_key_violation then
  raise exception 'Suppression refusée. Vérifiez les prêts associés et vos droits sur leur historique.';
end;
$$;

revoke all on function public.bibli_delete_student(uuid) from public, anon;
grant execute on function public.bibli_delete_student(uuid) to authenticated;

-- Utiliser la journée de la bibliothèque, y compris entre minuit et 2 h,
-- et planifier le rappel comme lors d'un prêt créé manuellement.
create or replace function public.bibli_convert_reservation(reservation_id uuid, expected_return date)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  booking public.bibli_reservations%rowtype;
  loan_id uuid;
  today date := (now() at time zone 'Europe/Brussels')::date;
  reminder_days integer;
begin
  select * into booking from public.bibli_reservations where id = reservation_id for update;
  if not found or booking.statut not in ('en_attente', 'confirmee') then
    raise exception 'Cette réservation ne peut plus être convertie.';
  end if;
  if expected_return is null or expected_return < today then
    raise exception 'La date de retour doit être au moins égale à la date du prêt.';
  end if;
  select case when value ~ '^([1-9]|[12][0-9]|30)$' then value::integer end
    into reminder_days from public.bibli_settings where key = 'reminder_days_before';
  insert into public.bibli_prets (livre_id, etudiant_id, date_pret, date_retour_prevue, date_rappel)
    values (booking.livre_id, booking.etudiant_id, today, expected_return,
            greatest(today, expected_return - coalesce(reminder_days, 3)))
    returning id into loan_id;
  update public.bibli_reservations set statut = 'honorée' where id = booking.id;
  if not found then raise exception 'Conversion de réservation refusée.'; end if;
  return loan_id;
end;
$$;
revoke all on function public.bibli_convert_reservation(uuid, date) from public, anon;
grant execute on function public.bibli_convert_reservation(uuid, date) to authenticated;

commit;
