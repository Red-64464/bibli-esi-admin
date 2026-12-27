begin;
set local lock_timeout = '4s';
set local statement_timeout = '30s';

-- Un ancien onglet ne peut pas rouvrir une fiche déjà classée. Le lien vers le
-- livre reste nullable, notamment pour la clé étrangère ON DELETE SET NULL.
alter policy bibli_pending_books_update on public.bibli_pending_books using (
  (select private.bibli_has_permission('livres_modifier'))
  and status in ('pending','researching','ready') and resolved_livre_id is null
) with check ((select private.bibli_has_permission('livres_modifier')));

create or replace function public.bibli_resolve_pending(
  pending_id uuid, pending_revision timestamptz, cover_name text, evidence_name text, book_data jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  pending_row public.bibli_pending_books%rowtype;
  book public.bibli_livres%rowtype;
  can_remove boolean;
begin
  if not (private.bibli_has_permission('livres_ajouter') and private.bibli_has_permission('livres_modifier')) then
    raise insufficient_privilege;
  end if;
  if pending_id is null or pending_revision is null or cover_name is null or evidence_name is null or
     jsonb_typeof(book_data) is distinct from 'object' or pg_column_size(book_data)>150000 then
    raise exception 'La fiche transmise est incomplète.';
  end if;
  if (book_data - array['id','titre','sous_titre','auteur','isbn','editeur','annee','langue','categorie',
      'tags','resume','description','emplacement','nb_exemplaires','statut','disponible','couverture_url']) <> '{}'::jsonb
    or coalesce(book_data->>'id','') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
    or nullif(btrim(book_data->>'titre'),'') is null or nullif(btrim(book_data->>'categorie'),'') is null
    or char_length(book_data->>'titre') > 220 then
    raise exception 'Vérifiez les champs du livre.';
  end if;
  book := jsonb_populate_record(null::public.bibli_livres, book_data);
  if book.id = pending_id or book.nb_exemplaires is null or book.statut is null then
    raise exception 'Vérifiez le livre et sa quantité.';
  end if;
  -- La révision serveur provient du clic sur « Préparer l’ajout ». La base
  -- confronte la même révision et les deux chemins avant la moindre insertion.
  select * into pending_row from public.bibli_pending_books
  where id = pending_id and status='researching' and resolved_livre_id is null
    and updated_at = pending_revision and cover_path = cover_name and evidence_path = evidence_name
  for update;
  if not found then
    raise exception using errcode='PT409', message='Cette fiche a changé ou a déjà été classée. Actualisez la liste.';
  end if;
  if not (private.bibli_has_permission('livres_ajouter') and private.bibli_has_permission('livres_modifier')) then
    raise insufficient_privilege;
  end if;
  can_remove := private.bibli_has_permission('livres_supprimer');
  insert into public.bibli_livres
    (id,titre,sous_titre,auteur,isbn,editeur,annee,langue,categorie,tags,resume,description,
     emplacement,nb_exemplaires,statut,disponible,couverture_url)
  values
    (book.id,book.titre,book.sous_titre,book.auteur,book.isbn,book.editeur,book.annee,book.langue,
     book.categorie,coalesce(book.tags,'{}'),book.resume,book.description,book.emplacement,
     book.nb_exemplaires,book.statut,book.statut='disponible',book.couverture_url);

  if can_remove then
    delete from public.bibli_pending_books where id=pending_id and updated_at=pending_revision;
  else
    update public.bibli_pending_books set status='added', resolved_livre_id=book.id
      where id=pending_id and updated_at=pending_revision;
  end if;
  if not found then
    raise exception using errcode='PT409', message='Clôture non confirmée. Aucun livre ajouté.';
  end if;
  return jsonb_build_object('id',book.id,'removed',can_remove,'pending_id',pending_id,
    'cover_path',pending_row.cover_path,'evidence_path',pending_row.evidence_path);
end;
$$;
revoke all on function public.bibli_resolve_pending(uuid,timestamptz,text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.bibli_resolve_pending(uuid,timestamptz,text,text,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
