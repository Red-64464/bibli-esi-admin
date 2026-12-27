-- Le cache catalogue est facultatif. En cas de conflit ou de saturation,
-- le lecteur reçoit le résultat du fournisseur sans nouvelle ligne en base.
begin;

create or replace function private.bibli_limit_lookup_cache()
returns trigger language plpgsql volatile security invoker set search_path = '' as $$
begin
  if new.isbn is null or new.isbn !~ '^97[89][0-9]{10}$' then return null; end if;
  -- service_role ne dispose pas d'USAGE sur private dans la base partagée.
  -- Vérifier directement les 13 chiffres sans ouvrir l'accès à ce schéma.
  if (select sum(substr(new.isbn, i, 1)::int * case when i % 2 = 1 then 1 else 3 end)
      from generate_series(1,13) i) % 10 <> 0 then return null; end if;

  if new.metadata is null or jsonb_typeof(new.metadata) <> 'object'
    or new.metadata->>'isbn' is distinct from new.isbn
    or new.metadata->'lookup_version' is distinct from '2'::jsonb
    or jsonb_typeof(new.metadata->'titre') is distinct from 'string'
    or nullif(btrim(new.metadata->>'titre'),'') is null
    or octet_length(new.metadata::text) > 32768
    or jsonb_typeof(new.sources) is distinct from 'array' or octet_length(new.sources::text) > 1024
    or new.found is not true or new.failure_reason is not null
    or new.expires_at is null or new.expires_at <= clock_timestamp()
    or new.expires_at > clock_timestamp() + interval '30 days 1 minute'
  then return null; end if;

  if tg_op = 'UPDATE' then
    if new.isbn <> old.isbn then return null; end if;
    return new;
  end if;
  -- PostgreSQL lance aussi BEFORE INSERT avant un ON CONFLICT DO UPDATE.
  if exists (select from public.bibli_book_lookup_cache c where c.isbn = new.isbn) then
    return new;
  end if;
  -- À READ COMMITTED, la requête effectuée après le verrou voit les ajouts validés.
  -- En transaction à instantané fixe ou en concurrence, omettre la mise en cache.
  if current_setting('transaction_isolation') <> 'read committed'
    or not pg_try_advisory_xact_lock(27122026, 945) then return null; end if;
  if exists (select 1 from public.bibli_book_lookup_cache offset 4999 limit 1) then
    return null;
  end if;
  return new;
end $$;

revoke all on function private.bibli_limit_lookup_cache() from public, anon, authenticated;
drop trigger if exists bibli_limit_lookup_cache on public.bibli_book_lookup_cache;
create trigger bibli_limit_lookup_cache
before insert or update on public.bibli_book_lookup_cache
for each row execute function private.bibli_limit_lookup_cache();

commit;
