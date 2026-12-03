#!/usr/bin/env bash
set -euo pipefail

runtime_dir=/home/codex-admin/bibli-esi-admin-runtime
anon_key=$(sed -n 's/^SUPABASE_ANON_KEY=//p' "$runtime_dir/deploy/.env")

echo '--- database indexes ---'
sudo docker exec -i supabase-db psql -At -U postgres -d postgres <<'SQL'
select indexname
from pg_indexes
where schemaname = 'public'
  and indexname like 'bibli_%'
order by indexname;
SQL

echo '--- anonymous write grants ---'
sudo docker exec -i supabase-db psql -At -U postgres -d postgres <<'SQL'
select table_name || ':' || privilege_type
from information_schema.role_table_grants
where grantee = 'anon'
  and table_schema = 'public'
  and table_name like 'bibli_%'
  and privilege_type in ('INSERT', 'UPDATE', 'DELETE')
order by table_name, privilege_type;
SQL

echo '--- expected admin account ---'
sudo docker exec -i supabase-db psql -At -U postgres -d postgres <<'SQL'
select count(*) from auth.users where email = 'admin@bibliesi.local';
SQL

endpoint=https://supabase.75.119.140.201.nip.io/functions/v1/send-email
no_auth=$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$endpoint" \
  -H "apikey: $anon_key" -H 'content-type: application/json' --data '{}')
printf 'send_email_no_auth=%s\n' "$no_auth"
case "$no_auth" in 401|403) ;; *) exit 1 ;; esac

# An operator can supply a short-lived access token to check input validation.
if [[ -n "${BIBLIESI_TEST_ACCESS_TOKEN:-}" ]]; then
  authenticated=$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$endpoint" \
    -H "apikey: $anon_key" -H "authorization: Bearer $BIBLIESI_TEST_ACCESS_TOKEN" \
    -H 'content-type: application/json' --data '{}')
  printf 'send_email_authenticated_invalid_payload=%s\n' "$authenticated"
  case "$authenticated" in 400|422) ;; *) exit 1 ;; esac
fi
