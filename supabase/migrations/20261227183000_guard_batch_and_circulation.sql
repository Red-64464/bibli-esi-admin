begin;

-- Une réservation se termine par annulation ou conversion. Un DELETE en cascade
-- ne doit pas faire disparaître son lien avec le lecteur à son insu.
create or replace function private.bibli_guard_open_booking()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if old.statut in ('en_attente', 'confirmee') then
    raise exception 'Traitez les réservations actives avant la suppression.';
  end if;
  return old;
end;
$$;
revoke all on function private.bibli_guard_open_booking() from public, anon, authenticated, service_role;
create trigger bibli_protect_open_booking before delete on public.bibli_reservations
for each row execute function private.bibli_guard_open_booking();

alter table public.bibli_prets
  alter column date_pret set default ((now() at time zone 'Europe/Brussels')::date),
  add constraint bibli_actual_return check (
    isfinite(date_pret) and isfinite(date_rappel) is not false and isfinite(date_retour_prevue) is not false
    and rendu = (date_retour is not null)
    and (date_retour is null or (isfinite(date_retour) and (date_retour at time zone 'Europe/Brussels')::date >= date_pret))
  );

alter table public.bibli_prets add constraint bibli_return_status check (rendu = (statut = 'retourné') and statut is not null);
alter table public.bibli_reservations
  alter column date_reservation set default ((now() at time zone 'Europe/Brussels')::date),
  add constraint bibli_booking_dates check (
    date_reservation is not null and isfinite(date_reservation)
    and (date_souhaitee is null or (isfinite(date_souhaitee) and date_souhaitee >= date_reservation))
  );

create or replace function private.bibli_check_loan_day()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.date_pret > (statement_timestamp() at time zone 'Europe/Brussels')::date then
    raise exception 'Le prêt ne peut pas commencer dans le futur. Créez une réservation.';
  end if;
  if new.date_retour > statement_timestamp() + interval '5 minutes' then
    raise exception 'La date de retour effectif est dans le futur.';
  end if;
  return new;
end;
$$;
revoke all on function private.bibli_check_loan_day() from public, anon, authenticated, service_role;
create trigger bibli_check_loan_day before insert or update of date_pret, date_retour, rendu
on public.bibli_prets for each row execute function private.bibli_check_loan_day();

-- Un seul lot atomique. Les règles RLS de chaque opération restent celles du compte.
-- Le prédicat de version est évalué par la mutation, même après attente d'un verrou.
create or replace function public.bibli_apply_book_batch(entries jsonb, operation text, next_status text)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  expected integer;
  affected integer;
  consistent boolean;
begin
  if jsonb_typeof(entries) is distinct from 'array' or operation is null
    or operation not in ('delete','status')
    or (operation='delete' and next_status is not null)
    or (operation='status' and (next_status is null or next_status not in
      ('disponible','emprunte','reserve','perdu','en_reparation'))) then
    raise exception 'Action de lot invalide.';
  end if;
  expected := jsonb_array_length(entries);
  if expected not between 1 and 50 or pg_column_size(entries)>15000 then
    raise exception 'Sélectionnez entre 1 et 50 fiches.';
  end if;
  if exists (
    select from jsonb_array_elements(entries) item
    where jsonb_typeof(item) is distinct from 'object'
      or item - 'id' - 'updated_at' <> '{}'::jsonb
      or jsonb_typeof(item->'id') is distinct from 'string'
      or jsonb_typeof(item->'updated_at') is distinct from 'string'
      or item->>'updated_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
  ) or (select count(distinct (item->>'id')::uuid) from jsonb_array_elements(entries) item) <> expected then
    raise exception 'Identifiant ou date de fiche invalide.';
  end if;
  if operation='delete' then
    delete from public.bibli_livres as book
      using jsonb_to_recordset(entries) as selection(id uuid,updated_at timestamptz)
    where book.id=selection.id and book.updated_at=selection.updated_at;
    get diagnostics affected = row_count;
  else
    with changed as (
      update public.bibli_livres as book
      set statut=next_status, disponible=(next_status='disponible')
      from jsonb_to_recordset(entries) as selection(id uuid,updated_at timestamptz)
      where book.id=selection.id and book.updated_at=selection.updated_at
      returning book.statut
    )
    select count(*),bool_and(statut=next_status) into affected,consistent from changed;
    if consistent is false then
      raise exception 'Le stock ou un prêt empêche ce changement. Aucune fiche modifiée.';
    end if;
  end if;
  if affected is distinct from expected then
    raise exception 'Certaines fiches ont changé ou vos droits sont insuffisants. Aucune fiche modifiée.';
  end if;
  return affected;
end;
$$;
revoke all on function public.bibli_apply_book_batch(jsonb,text,text) from public, anon, service_role;
grant execute on function public.bibli_apply_book_batch(jsonb,text,text) to authenticated;
notify pgrst,'reload schema';
commit;
