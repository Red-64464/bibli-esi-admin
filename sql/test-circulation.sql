-- À exécuter sur une copie de test uniquement, avec ON_ERROR_STOP=1.
begin;
do $$
declare
  book uuid;
  student uuid;
  other_student uuid;
  booking uuid;
  loan uuid;
  loan2 uuid;
  today date := (now() at time zone 'Europe/Brussels')::date;
begin
  insert into public.bibli_livres (titre, nb_exemplaires, emplacement)
    values ('Test circulation', 2, '1A') returning id into book;
  insert into public.bibli_etudiants (nom, prenom) values ('Exemple', 'A') returning id into student;
  insert into public.bibli_etudiants (nom, prenom) values ('Exemple', 'B') returning id into other_student;
  insert into public.bibli_reservations (livre_id, etudiant_id)
    values (book, student) returning id into booking;
  begin
    insert into public.bibli_reservations (livre_id, etudiant_id) values (book, student);
    raise exception 'Doublon de réservation accepté';
  exception when unique_violation then null;
  end;
  begin
    perform public.bibli_delete_student(student);
    raise exception 'Réservation active supprimée';
  exception when raise_exception then
    if sqlerrm not like 'Traitez les réservations%' then raise; end if;
  end;
  begin
    delete from public.bibli_etudiants where id = student;
    raise exception 'Réservation active supprimée par cascade';
  exception when raise_exception then
    if sqlerrm not like 'Traitez les réservations%' then raise; end if;
  end;
  begin
    perform public.bibli_convert_reservation(booking, today - 1);
    raise exception 'Date invalide acceptée';
  exception when raise_exception then
    if sqlerrm not like 'La date de retour%' then raise; end if;
  end;
  loan := public.bibli_convert_reservation(booking, today + 1);
  if not exists (select from public.bibli_prets where id = loan and date_pret = today
    and date_retour_prevue = today + 1 and date_rappel = today) then
    raise exception 'Dates du prêt ou du rappel incorrectes';
  end if;
  begin
    perform public.bibli_convert_reservation(booking, today + 1);
    raise exception 'Double conversion acceptée';
  exception when raise_exception then
    if sqlerrm not like 'Cette réservation%' then raise; end if;
  end;
  if not exists (select from public.bibli_livres where id = book and exemplaires_disponibles = 1 and disponible) then
    raise exception 'Stock incorrect après la première conversion';
  end if;
  insert into public.bibli_prets (livre_id, etudiant_id) values (book, other_student) returning id into loan2;
  if not exists (select from public.bibli_livres where id = book and exemplaires_disponibles = 0 and not disponible) then
    raise exception 'Stock incorrect après le deuxième prêt';
  end if;
  begin
    insert into public.bibli_prets (livre_id, etudiant_id) values (book, student);
    raise exception 'Prêt accepté malgré le stock nul';
  exception when raise_exception then
    if sqlerrm not like 'Aucun exemplaire%' then raise; end if;
  end;
  begin
    perform public.bibli_delete_student(student);
    raise exception 'Prêt actif supprimé';
  exception when raise_exception then
    if sqlerrm not like 'Enregistrez le retour%' then raise; end if;
  end;
  begin
    delete from public.bibli_prets where id = loan;
    raise exception 'Prêt actif supprimé directement';
  exception when raise_exception then
    if sqlerrm not like 'Enregistrez le retour%' then raise; end if;
  end;
  update public.bibli_prets set rendu = true, statut = 'retourné', date_retour = now() where id = loan;
  insert into public.bibli_amendes (pret_id, etudiant_id, montant) values (loan, student, 1);
  begin
    perform public.bibli_delete_student(student);
    raise exception 'Amende impayée supprimée';
  exception when raise_exception then
    if sqlerrm not like 'Traitez les amendes%' then raise; end if;
  end;
  begin
    delete from public.bibli_prets where id = loan;
    raise exception 'Amende impayée supprimée par cascade';
  exception when raise_exception then
    if sqlerrm not like 'Traitez les amendes%' then raise; end if;
  end;
  update public.bibli_amendes set statut = 'annulee' where pret_id = loan;
  perform public.bibli_delete_student(student);
  if exists (select from public.bibli_etudiants where id = student)
    or exists (select from public.bibli_prets where id = loan)
    or not exists (select from public.bibli_prets where id = loan2 and not rendu)
    or not exists (select from public.bibli_livres where id = book and exemplaires_disponibles = 1 and disponible) then
    raise exception 'Suppression partielle ou stock incorrect après suppression';
  end if;
  update public.bibli_livres set statut = 'perdu' where id = book;
  update public.bibli_prets set rendu = true, statut = 'retourné', date_retour = now() where id = loan2;
  perform public.bibli_delete_student(other_student);
  if not exists (select from public.bibli_livres where id = book and statut = 'perdu' and not disponible) then
    raise exception 'Un livre perdu a été rendu disponible';
  end if;
  raise notice 'Circulation OK';
end;
$$;
rollback;
