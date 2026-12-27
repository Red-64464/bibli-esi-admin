import { formatShelfLocation } from "../lib/shelfLocation";
import { usePermissions } from "../contexts/usePermissions";
import PropTypes from "prop-types";
import { useState, useEffect, useCallback, useRef } from "react";
import { useSearchParams, Link } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { useRealtimeTables } from "../lib/realtime";
import { useDebounce, formatDate, getPretStatut } from "../lib/utils";
import {
  Search,
  Loader2,
  BookOpen,
  Users,
  ArrowLeftRight,
  AlertCircle,
} from "lucide-react";

export default function RechercheGlobale() {
  const { can } = usePermissions();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialQ = searchParams.get("q") || "";
  const [query, setQuery] = useState(initialQ);
  const debouncedQuery = useDebounce(query, 400);
  const typed = useRef(false);
  const [results, setResults] = useState({ livres: [], etudiants: [], prets: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [hasSearched, setHasSearched] = useState(false);

  // La recherche de l'en-tête peut changer l'URL sans remonter cette page.
  useEffect(() => { typed.current = false; setQuery(initialQ); }, [initialQ]);

  const searchRequest = useRef(0);
  const doSearch = useCallback(async (q) => {
    const requestId = ++searchRequest.current;
    if (!q || q.trim().length < 2) {
      setResults({ livres: [], etudiants: [], prets: [] });
      setHasSearched(false);
      setError("");
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      setError("");
      const { data, error: searchError } = await supabase.rpc("bibli_search_admin", { search_term: q });
      if (requestId !== searchRequest.current) return;
      if (searchError) throw searchError;
      setResults({
        livres: can("livres_voir") ? data?.livres ?? [] : [],
        etudiants: can("etudiants_voir") ? data?.etudiants ?? [] : [],
        prets: can("prets_voir") ? data?.prets ?? [] : [],
      });
      setHasSearched(true);
    } catch (err) {
      if (requestId === searchRequest.current) { setHasSearched(false); setError("Erreur de recherche : " + err.message); }
    } finally {
      if (requestId === searchRequest.current) setLoading(false);
    }
  }, [can]);

  const retrying = useRef(null);
  const retrySearch = async () => {
    // Une relance lente du terme précédent ne doit pas bloquer la recherche actuelle.
    if (retrying.current === searchRequest.current || loading || !error || query !== initialQ) return;
    const search = doSearch(initialQ);
    const id = searchRequest.current;
    retrying.current = id;
    try {
      await search;
    } finally {
      if (retrying.current === id) retrying.current = null;
    }
  };

  useRealtimeTables(["bibli_livres", "bibli_etudiants", "bibli_prets"], () => doSearch(initialQ));
  useEffect(() => {
    doSearch(initialQ);
  }, [initialQ, doSearch]);

  useEffect(() => {
    if (typed.current && query === debouncedQuery && debouncedQuery !== initialQ) {
      setSearchParams(debouncedQuery ? { q: debouncedQuery } : {}, { replace: true });
    }
  }, [debouncedQuery, initialQ, query, setSearchParams]);

  const totalResults =
    results.livres.length + results.etudiants.length + results.prets.length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold flex items-center gap-3">
          <Search className="w-8 h-8 text-biblio-accent" />
          Recherche globale
        </h1>
        <p className="text-biblio-muted mt-1">
          Recherchez parmi les livres, étudiants et prêts
        </p>
      </div>

      {/* Barre de recherche */}
      <div className="relative">
        <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-biblio-muted pointer-events-none" />
        <input
          aria-label="Rechercher un livre, un étudiant ou un prêt"
          id="global-search-input"
          type="text"
          value={query}
          onChange={(e) => { typed.current = true; setQuery(e.target.value); }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.repeat || event.nativeEvent.isComposing) return;
            if (query !== initialQ) setSearchParams(query ? { q: query } : {}, { replace: true });
            else retrySearch();
          }}
          placeholder="Rechercher un livre, un étudiant, un prêt… (Ctrl+K)"
          autoFocus
          className="w-full pl-12 pr-4 py-4 bg-biblio-card border border-white/10 rounded-xl text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent text-base"
        />
        {loading && (
          <Loader2 className="absolute right-4 top-1/2 -translate-y-1/2 w-5 h-5 animate-spin text-biblio-accent" />
        )}
      </div>

      {error && query === initialQ && (
        <div role="alert" className="bg-biblio-danger/10 text-biblio-danger p-4 rounded-lg text-sm flex flex-wrap items-center gap-2 break-words">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span className="min-w-0 flex-1">{error}</span>
          <button type="button" className="underline min-h-11" disabled={loading} onClick={retrySearch}>Réessayer</button>
        </div>
      )}

      {/* Résultats */}
      {hasSearched && !loading && query === initialQ && (
        <>
          {totalResults === 0 ? (
            <div className="text-center py-12 text-biblio-muted">
              Aucun résultat pour &laquo; {initialQ} &raquo;
            </div>
          ) : (
            <div className="space-y-6">
              <p className="text-sm text-biblio-muted">
                {totalResults} résultat{totalResults !== 1 ? "s" : ""} pour{" "}
                &laquo; {initialQ} &raquo;
                {Object.values(results).some(rows => rows.length === 10) && " · 10 résultats maximum par section"}
              </p>

              {/* Livres */}
              {results.livres.length > 0 && (
                <ResultSection
                  label="Livres"
                  icon={BookOpen}
                  count={results.livres.length}
                >
                  {results.livres.map((l) => (
                    <Link
                      key={l.id}
                      to={`/livres?q=${encodeURIComponent(l.isbn || l.titre)}`}
                      className="flex items-center justify-between px-4 py-3 hover:bg-white/5 transition-colors"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-biblio-text line-clamp-1">
                          {l.titre}
                        </p>
                        <p className="text-xs text-biblio-muted">
                          {l.auteur || "Auteur inconnu"} {l.isbn && "· ISBN " + l.isbn}
                          {l.emplacement && " · " + formatShelfLocation(l.emplacement)}
                        </p>
                      </div>
                      <span
                        className={`text-xs px-2 py-0.5 rounded-full ml-3 shrink-0 ${
                          l.disponible
                            ? "bg-biblio-success/20 text-biblio-success"
                            : "bg-biblio-warning/20 text-biblio-warning"
                        }`}
                      >
                        {l.disponible ? "Disponible" : ({ perdu: "Perdu", reserve: "Réservé", en_reparation: "En réparation" }[l.statut] ?? "Emprunté")}
                      </span>
                    </Link>
                  ))}
                </ResultSection>
              )}

              {/* Étudiants */}
              {results.etudiants.length > 0 && (
                <ResultSection
                  label="Étudiants"
                  icon={Users}
                  count={results.etudiants.length}
                >
                  {results.etudiants.map((e) => (
                    <Link
                      key={e.id}
                      to={`/etudiants/${e.id}`}
                      className="flex items-center justify-between px-4 py-3 hover:bg-white/5 transition-colors"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-biblio-text">
                          {e.prenom} {e.nom}
                        </p>
                        <p className="text-xs text-biblio-muted">
                          {e.email || "Pas d'email"}
                          {e.numero_etudiant && ` · N° ${e.numero_etudiant}`}
                        </p>
                      </div>
                      <span className="text-xs text-biblio-accent hover:underline shrink-0 ml-3">
                        Voir profil →
                      </span>
                    </Link>
                  ))}
                </ResultSection>
              )}

              {/* Prêts */}
              {results.prets.length > 0 && (
                <ResultSection
                  label="Prêts"
                  icon={ArrowLeftRight}
                  count={results.prets.length}
                >
                  {results.prets.map((p) => {
                    const statut = getPretStatut(p);
                    return (
                      <Link
                        key={p.id}
                        to={`/prets?statut=tous&pret=${encodeURIComponent(p.id)}`}
                        className="flex items-center justify-between px-4 py-3 hover:bg-white/5 transition-colors"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-biblio-text line-clamp-1">
                            {p.livres?.titre || "—"}
                          </p>
                          <p className="text-xs text-biblio-muted">
                            {p.etudiants
                              ? `${p.etudiants.prenom} ${p.etudiants.nom}`
                              : "—"}{" "}
                            · {formatDate(p.date_pret)}
                          </p>
                        </div>
                        <span
                          className={`text-xs px-2 py-0.5 rounded-full ml-3 shrink-0 ${
                            statut === "retourné"
                              ? "bg-biblio-success/20 text-biblio-success"
                              : statut === "en_retard"
                                ? "bg-biblio-danger/20 text-biblio-danger"
                                : "bg-biblio-warning/20 text-biblio-warning"
                          }`}
                        >
                          {statut === "retourné"
                            ? "Rendu"
                            : statut === "en_retard"
                              ? "En retard"
                              : "En cours"}
                        </span>
                      </Link>
                    );
                  })}
                </ResultSection>
              )}
            </div>
          )}
        </>
      )}

      {!hasSearched && !loading && (
        <div className="text-center py-12 text-biblio-muted">
          <Search className="w-12 h-12 mx-auto mb-4 opacity-30" />
          <p>Tapez au moins 2 caractères pour rechercher</p>
          <p className="text-sm mt-1">
            Raccourci : Ctrl+K (Windows/Linux) ou Cmd+K (Mac)
          </p>
        </div>
      )}
    </div>
  );
}

function ResultSection({ label, icon: Icon, count, children }) {
  return (
    <div className="bg-biblio-card rounded-xl border border-white/10 overflow-hidden">
      <div className="px-4 py-3 border-b border-white/10 flex items-center gap-2">
        <Icon className="w-4 h-4 text-biblio-accent" />
        <h3 className="text-sm font-semibold text-biblio-text">{label}</h3>
        <span className="text-xs text-biblio-muted ml-1">({count})</span>
      </div>
      <div data-motion-results className="divide-y divide-white/5">{children}</div>
    </div>
  );
}

if (import.meta.env.DEV) {
  ResultSection.propTypes = {
    label: PropTypes.string.isRequired,
    icon: PropTypes.elementType.isRequired,
    count: PropTypes.number.isRequired,
    children: PropTypes.node.isRequired,
  };
}
