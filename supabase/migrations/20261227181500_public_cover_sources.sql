begin;
set local lock_timeout = '4s';
set local statement_timeout = '30s';

-- Une couverture téléchargée manuellement passe par le bucket public dédié.
-- Les autres chemins doivent être lisibles par le service de vignettes.
alter table public.bibli_livres add constraint bibli_cover_provider check (
  couverture_url is null or couverture_url = '' or (
    couverture_url !~ '[[:space:]\\#]' and (
      couverture_url ~ '^https://supabase\.75\.119\.140\.201\.nip\.io/storage/v1/object/public/bibli-covers/([a-zA-Z0-9_-]{1,45}/)?[a-zA-Z0-9_-]{1,120}\.(jpg|jpeg|png|webp)$'
      or couverture_url ~ '^https://covers\.openlibrary\.org/b/(id/[0-9]{1,12}|isbn/([0-9]{9}[0-9Xx]|[0-9]{13}))-[LMS]\.jpg(\?default=false)?$'
      or couverture_url ~ '^https://books\.(google|googleusercontent)\.com/books/content\?([^&]+&)*id=[a-zA-Z0-9_-]{1,32}(&[^&]+)*$'
      or couverture_url ~ '^https://catalogue\.bnf\.fr/couverture\?([^&]+&)*idArk=ark:/12148/cb[a-zA-Z0-9]{1,20}(&[^&]+)*$'
      or couverture_url ~ '^https://imgv2-1-f\.scribdassets\.com/img/document/[0-9]{1,15}/original/[0-9a-f]{10}/1(\?v=1)?$'
    )
  )
);

-- Les écrans, importations et la fonction d’ajout utilisent le même plafond.
alter table public.bibli_livres add constraint bibli_max_copies check (nb_exemplaires <= 500);
alter table public.bibli_pending_books add constraint bibli_pending_isbn_format
  check (isbn is null or private.bibli_valid_isbn(isbn)) not valid;

notify pgrst,'reload schema';
commit;
