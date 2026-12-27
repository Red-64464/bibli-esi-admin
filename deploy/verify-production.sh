#!/usr/bin/env bash
# Contrôles en lecture seule. Aucune clé, session d’utilisateur ou tentative d’envoi.
set -euo pipefail
test "$(hostname)" = vmi3329418
test "$(id -un)" = codex-admin
cd /home/codex-admin/bibli-esi-admin-runtime/deploy
test "$(pwd -P)" = /home/codex-admin/bibli-esi-admin-runtime/deploy

sudo -n docker exec -i supabase-db psql -X -v ON_ERROR_STOP=1 -Atq -U postgres -d postgres <<'SQL'
begin read only;
set local statement_timeout = '5s';
do $checks$
begin
  if not exists (select from public.bibli_profiles p join auth.users u on u.id=p.id
                 where p.role='super_admin' and u.deleted_at is null and (u.banned_until is null or u.banned_until<now()))
    then raise exception 'Aucun profil responsable actif.'; end if;
  if exists (select from pg_class c join pg_namespace n on n.oid=c.relnamespace
             where n.nspname='public' and c.relname like 'bibli\_%' and c.relkind='r'
             and (not c.relrowsecurity or has_table_privilege('anon', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE')
                  or has_any_column_privilege('anon', c.oid, 'INSERT,UPDATE')))
    then raise exception 'Vérifier la protection des tables de la bibliothèque.'; end if;
  if exists (select from pg_class c join pg_namespace n on n.oid=c.relnamespace
             where n.nspname='public' and c.relname in ('bibli_profiles','bibli_etudiants','bibli_prets',
               'bibli_activity_logs','bibli_pending_books','bibli_reservations','bibli_notification_logs')
             and has_any_column_privilege('anon', c.oid, 'SELECT'))
    then raise exception 'Vérifier les droits de lecture anonyme.'; end if;
end;
$checks$;
set local role anon;
select 'Titres publics ' || count(*) || ', exemplaires ' || coalesce(sum(exemplaires_total),0) from public.bibli_public_livres;
select 'Révision publique disponible' where public.bibli_public_version() is not null;
rollback;
SQL

request() {
  curl -q --silent --show-error --proto '=https' --connect-timeout 4 --max-time 18 "$@"
}
for app in admin public; do
  base="https://bibliesi-$app.75.119.140.201.nip.io"
  test "$(request -o /dev/null -w '%{http_code}' "$base/")" = 200
  test "$(request -o /dev/null -w '%{http_code}' "$base/direct-access.json")" = 404
  printf '%s disponible et accès direct absent\n' "$app"
done

request --fail --max-filesize 12582912 'https://bibliesi-public.75.119.140.201.nip.io/api/v1/catalogue' |
  python3 -c '
import json, sys, uuid
data=json.load(sys.stdin)
uuid.UUID(data["version"])
expected=set("id titre sous_titre auteur isbn editeur annee langue categorie tags resume description emplacement exemplaires_total exemplaires_disponibles statut disponible couverture_url date_ajout".split())
books=data["books"]
if set(data)!={"books","settings","version"} or not isinstance(books,list) or len(books)>10000: sys.exit("Instantané inattendu")
if any(set(row)!=expected for row in books) or len(set(row["id"] for row in books))!=len(books): sys.exit("Colonnes ou identifiants inattendus")
if any(set(row)!={"key","value"} or row["key"] not in ("library_hours","library_is_closed","library_closed_message") for row in data["settings"]): sys.exit("Réglages inattendus")
print("Instantané public vérifié,",len(books),"titres")
'
