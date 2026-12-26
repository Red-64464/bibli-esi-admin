begin;

create or replace function public.bibli_search_admin(search_term text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  -- Calculer une seule fois les alias du terme, sans modifier la fiche.
  with input as (
    select lower(btrim(search_term)) as value,
           regexp_replace(upper(search_term), '[[:space:]‐‑‒–—―-]', '', 'g') as code
  ), term as (
    select value, code,
      case
        when code ~ '^[0-9]{9}[0-9X]$' and code <> '0000000000' then
          case when (select sum((11 - i) * case when substr(code, i, 1) = 'X' then 10 else substr(code, i, 1)::int end)
                     from generate_series(1,10) i) % 11 = 0 then '978' || left(code, 9) end
        when code ~ '^978[0-9]{10}$' then
          case when (select sum(substr(code, i, 1)::int * case when i % 2 = 1 then 1 else 3 end)
                     from generate_series(1,13) i) % 10 = 0 then left(code, 12) end
      end as edition
    from input
  ), matching_books as (
    select b.id, b.titre, b.auteur, b.isbn, b.statut, b.disponible, b.emplacement
    from public.bibli_livres b cross join term
    where length(term.value) >= 2 and (
      strpos(lower(concat_ws(' ', b.titre, b.auteur, b.isbn)), term.value) > 0
      or b.emplacement in (term.code, reverse(term.code))
      or b.isbn = term.code
      or (term.edition is not null and
          (case when length(b.isbn) = 10 then '978' || left(b.isbn, 9) else left(b.isbn, 12) end) = term.edition)
    )
  ), books as (
    select * from matching_books order by titre, id limit 10
  ),
  students as (
    select e.id, e.nom, e.prenom, e.email, e.numero_etudiant
    from public.bibli_etudiants e cross join term
    where length(term.value) >= 2 and strpos(lower(concat_ws(' ', e.prenom, e.nom, e.email, e.numero_etudiant)), term.value) > 0
    order by e.nom, e.prenom, e.id limit 10
  ),
  loans as (
    select p.id, p.date_pret, p.rendu, p.statut, p.date_retour_prevue,
      jsonb_build_object('titre', b.titre, 'isbn', b.isbn) as livres,
      jsonb_build_object('nom', e.nom, 'prenom', e.prenom) as etudiants
    from public.bibli_prets p
    join public.bibli_livres b on b.id = p.livre_id
    join public.bibli_etudiants e on e.id = p.etudiant_id
    cross join term
    where length(term.value) >= 2
      and (p.livre_id in (select id from matching_books)
        or strpos(lower(concat_ws(' ', e.prenom, e.nom, e.email, e.numero_etudiant)), term.value) > 0)
    order by p.date_pret desc, p.id limit 10
  )
  select jsonb_build_object(
    'livres', coalesce((select jsonb_agg(books order by titre, id) from books), '[]'::jsonb),
    'etudiants', coalesce((select jsonb_agg(students order by nom, prenom, id) from students), '[]'::jsonb),
    'prets', coalesce((select jsonb_agg(loans order by date_pret desc, id) from loans), '[]'::jsonb)
  );
$$;

revoke all on function public.bibli_search_admin(text) from public, anon;
grant execute on function public.bibli_search_admin(text) to authenticated;

commit;
