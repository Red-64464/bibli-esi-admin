begin;

-- Chaque valeur attendue est celle lue avant la première modification.
-- Une clé absente de p_expected n'existait pas encore en base.
create or replace function public.bibli_save_settings_if_current(
  p_changes jsonb, p_expected jsonb
) returns integer
language plpgsql security invoker set search_path = ''
as $function$
declare
  k text;
  v text;
  hours jsonb;
  weekday text;
  slot jsonb;
  start_at text;
  end_at text;
  total integer := 0;
  days constant text[] := array['lundi','mardi','mercredi','jeudi','vendredi','samedi','dimanche'];
begin
  if private.is_bibli_super_admin() is not true then
    raise exception using errcode = '42501', message = 'Accès refusé.';
  end if;
  if jsonb_typeof(p_changes) is distinct from 'object' or jsonb_typeof(p_expected) is distinct from 'object'
    or p_changes = '{}'::jsonb or octet_length(p_changes::text) > 65536
    or octet_length(p_expected::text) > 524288 then
    raise exception using errcode = '22023', message = 'Lot de paramètres invalide.';
  end if;
  if exists (select from jsonb_each(p_expected) e where not (p_changes ? e.key)
    or jsonb_typeof(e.value) <> 'string') then
    raise exception using errcode = '22023', message = 'Valeurs initiales invalides.';
  end if;

  -- Ordre commun à deux enregistrements concurrents. Un conflit annule le lot entier.
  for k, v in select e.key, e.value from jsonb_each_text(p_changes) e order by e.key loop
    if jsonb_typeof(p_changes -> k) <> 'string' or not (
      case k
        when 'library_name' then char_length(btrim(v)) between 1 and 200 and v !~ '[[:cntrl:]]'
        when 'library_email' then v = '' or (char_length(v) <= 254 and v ~ '^[^@[:space:][:cntrl:]]+@[^@[:space:][:cntrl:]]+\.[^@[:space:][:cntrl:]]+$')
        when 'library_logo_url' then v = '' or (char_length(v) <= 2048 and v ~ '^https://[a-zA-Z0-9.-]+(:[0-9]{1,5})?([/?#][^[:space:][:cntrl:]]*)?$')
        when 'default_loan_days' then v ~ '^([1-9][0-9]?|[12][0-9]{2}|3[0-5][0-9]|36[0-5])$'
        when 'max_books_per_student' then v ~ '^([0-9]|[1-4][0-9]|50)$'
        when 'reminder_days_before' then v ~ '^([1-9]|[12][0-9]|30)$'
        when 'accent_color' then v in ('indigo','violet','cyan','emerald','orange','rose')
        when 'library_closed_message' then char_length(v) <= 2000
        when 'library_hours' then char_length(v) between 2 and 4096
        else k in ('send_reminder_emails','remind_on_due_date','notify_overdue','library_is_closed')
          and v in ('true','false')
      end
    ) then
      raise exception using errcode = '22023', message = 'Paramètre invalide.';
    end if;

    if k = 'library_hours' then
      begin
        hours := v::jsonb;
      exception when data_exception then
        raise exception using errcode = '22023', message = 'Horaires invalides.';
      end;
      if jsonb_typeof(hours) <> 'object' or not (hours ?& days) or hours - days <> '{}'::jsonb then
        raise exception using errcode = '22023', message = 'Semaine invalide.';
      end if;
      foreach weekday in array days loop
        slot := hours -> weekday;
        if jsonb_typeof(slot) <> 'object'
          or jsonb_typeof(slot -> 'ouvert') is distinct from 'boolean'
          or jsonb_typeof(slot -> 'debut') is distinct from 'string'
          or jsonb_typeof(slot -> 'fin') is distinct from 'string'
          or slot - array['ouvert','debut','fin'] <> '{}'::jsonb then
          raise exception using errcode = '22023', message = 'Horaire incomplet.';
        end if;
        start_at := slot ->> 'debut';
        end_at := slot ->> 'fin';
        if (start_at <> '' and start_at !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
          or (end_at <> '' and end_at !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
          or ((slot ->> 'ouvert')::boolean and (start_at = '' or end_at = '' or start_at >= end_at)) then
          raise exception using errcode = '22023', message = 'Heure invalide.';
        end if;
      end loop;
    end if;

    if p_expected ? k then
      update public.bibli_settings s set value = v, updated_at = clock_timestamp()
        where s.key = k and s.value = (p_expected ->> k);
    else
      insert into public.bibli_settings(key, value) values (k, v) on conflict (key) do nothing;
    end if;
    if not found then
      raise exception using errcode = 'PT409', message = 'Les paramètres ont changé. Rechargez-les.';
    end if;
    total := total + 1;
  end loop;
  return total;
end;
$function$;

revoke all on function public.bibli_save_settings_if_current(jsonb,jsonb) from public, anon, service_role;
grant execute on function public.bibli_save_settings_if_current(jsonb,jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
