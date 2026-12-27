import PropTypes from "prop-types";
import { useState, useEffect, useCallback, useRef } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { useAuth } from "../contexts/useAuth";
import { usePermissions } from "../contexts/usePermissions";
import { useTheme } from "../contexts/useTheme";
import { useAdminMotion } from "../contexts/useAdminMotion";
import { supabase } from "../lib/supabase";
import { overdueQuery } from "../lib/adminMetrics";
import { useLibraryDay } from "../lib/adminMetricsClock";
import { useRealtimeTables } from "../lib/realtime";
import { backdropMotion, popoverMotion } from "../lib/motion";
import OfflineSyncStatus from "./OfflineSyncStatus";
import {
  LayoutDashboard,
  BookOpen,
  Users,
  ArrowLeftRight,
  LogOut,
  Shield,
  Bell,
  History,
  BarChart2,
  UserCog,
  Settings,
  Menu,
  X,
  Search,
  BookMarked,
  Calendar,
  Sun,
  Moon,
} from "lucide-react";

const BASE_NAV_GROUPS = [
  {
    items: [
      {
        to: "/",
        label: "Tableau de bord",
        icon: LayoutDashboard,
        perm: "dashboard",
      },
      { to: "/livres", label: "Livres", icon: BookOpen, perm: "livres_voir" },
      {
        to: "/etudiants",
        label: "Étudiants",
        icon: Users,
        perm: "etudiants_voir",
      },
      {
        to: "/prets",
        label: "Prêts",
        icon: ArrowLeftRight,
        perm: "prets_voir",
      },
      {
        to: "/reservations",
        label: "Réservations",
        icon: BookMarked,
        perm: "reservations",
      },
      {
        to: "/calendrier",
        label: "Calendrier",
        icon: Calendar,
        perm: "dashboard",
      },
    ],
  },
  {
    items: [
      {
        to: "/notifications",
        label: "Notifications",
        icon: Bell,
        perm: "notifications",
      },
      {
        to: "/historique",
        label: "Historique",
        icon: History,
        perm: "historique",
      },
      {
        to: "/statistiques",
        label: "Statistiques",
        icon: BarChart2,
        perm: "statistiques",
      },
    ],
  },
];

const SUPER_ADMIN_GROUP = {
  items: [
    { to: "/admins", label: "Admins", icon: UserCog, perm: "admins" },
    {
      to: "/parametres",
      label: "Paramètres",
      icon: Settings,
      perm: "parametres",
    },
  ],
};

const ROLE_LABELS = {
  super_admin: "Super Admin",
  librarian: "Bibliothécaire",
};

export default function Layout({ children }) {
  const { signOut, session } = useAuth();
  const { can } = usePermissions();
  const { theme, toggleTheme } = useTheme();
  const { reduceMotion, setReduceMotion } = useAdminMotion();
  const navigate = useNavigate();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [overdueCount, setOverdueCount] = useState(null);
  const [alertsUnavailable, setAlertsUnavailable] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [overdueList, setOverdueList] = useState([]);
  const [searchQuery, setSearchQuery] = useState("");

  const isSuperAdmin = session?.role === "super_admin";
  const navGroups = isSuperAdmin
    ? [...BASE_NAV_GROUPS, SUPER_ADMIN_GROUP]
    : BASE_NAV_GROUPS;
  const closeSidebar = () => setSidebarOpen(false);

  const searchEnabled = can("recherche");
  const showAlerts = can("prets_voir") && can("livres_voir") && can("etudiants_voir");
  const bell = useRef(null);
  const lastRequest = useRef(0);
  const menuButton = useRef(null);
  const closeButton = useRef(null);
  const content = useRef(null);
  const alertsButton = useRef(null);

  const libraryDay = useLibraryDay();
  const fetchOverdue = useCallback(async () => {
    if (!showAlerts || !navigator.onLine || document.hidden) return;
    const request = ++lastRequest.current;
    try {
      const { data, count, error } = await overdueQuery(supabase, libraryDay);
      if (request !== lastRequest.current) return;
      if (error || count == null) throw error ?? new Error("Nombre de prêts indisponible.");
      setOverdueCount(count);
      setOverdueList(data || []);
      setAlertsUnavailable(false);
    } catch {
      if (request === lastRequest.current) setAlertsUnavailable(true);
    }
  }, [showAlerts, libraryDay]);

  useRealtimeTables(showAlerts ? ["bibli_prets", "bibli_livres", "bibli_etudiants"] : [], fetchOverdue);
  useEffect(() => {
    setOverdueCount(null);
    setOverdueList([]);
    setAlertsUnavailable(false);
    setBellOpen(false);
    if (!showAlerts) return;
    fetchOverdue();
    const interval = setInterval(fetchOverdue, 60_000);
    const invalidate = () => { lastRequest.current++; };
    return () => {
      clearInterval(interval);
      invalidate();
    };
  }, [fetchOverdue, showAlerts, session?.id]);

  useEffect(() => {
    if (!sidebarOpen) return;
    const desktop = window.matchMedia("(min-width: 1024px)");
    const viewport = content.current;
    const trigger = menuButton.current;
    const reset = () => { if (desktop.matches) setSidebarOpen(false); };
    desktop.addEventListener("change", reset);
    viewport.inert = true;
    closeButton.current?.focus();
    return () => {
      desktop.removeEventListener("change", reset);
      viewport.inert = false;
      if (!desktop.matches) trigger?.focus({ preventScroll: true });
    };
  }, [sidebarOpen]);

  useEffect(() => {
    const keyDown = event => {
      if (event.key === "Escape") {
        if (bellOpen) alertsButton.current?.focus();
        setBellOpen(false);
        setSidebarOpen(false);
      }
      if (!sidebarOpen && searchEnabled && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        if (document.querySelector(':is([role="dialog"], [role="alertdialog"])[aria-modal="true"]:not([aria-hidden="true"])')) return;
        event.preventDefault();
        const input = document.getElementById("global-search-input") || document.getElementById("header-search-input");
        if (input?.getClientRects().length) input.focus();
        else navigate("/recherche");
      }
    };
    const closeBell = event => {
      if (!bell.current?.contains(event.target)) setBellOpen(false);
    };
    document.addEventListener("keydown", keyDown);
    document.addEventListener("pointerdown", closeBell);
    return () => {
      document.removeEventListener("keydown", keyDown);
      document.removeEventListener("pointerdown", closeBell);
    };
  }, [navigate, searchEnabled, bellOpen, sidebarOpen]);

  const handleSearch = (e) => {
    e.preventDefault();
    if (searchQuery.trim()) {
      navigate(`/recherche?q=${encodeURIComponent(searchQuery.trim())}`);
      setSearchQuery("");
    }
  };

  return (
    <div className="flex min-h-screen relative w-full max-w-full overflow-x-hidden">
      {/* Backdrop mobile */}
      <AnimatePresence>
        {sidebarOpen && (
          <m.div
            {...backdropMotion}
            className="fixed inset-0 bg-black/60 z-30 lg:hidden"
            onClick={closeSidebar}
          />
        )}
      </AnimatePresence>

      <aside
        id="navigation-admin"
        className={`
          fixed h-full z-40 w-64 bg-biblio-card border-r border-white/10 flex flex-col
          duration-350 ease-[cubic-bezier(.22,.78,.24,1)]
          ${sidebarOpen ? "visible translate-x-0 transition-[translate]" : "invisible -translate-x-full transition-[translate,visibility]"}
          lg:visible lg:translate-x-0
        `}
      >
        {/* Logo */}
        <div className="flex items-center justify-between px-6 py-5 border-b border-white/10">
          <div className="flex items-center gap-2">
            <img
              src={theme === "light" ? "/images/brand/logo-light-156.webp" : "/images/brand/logo-dark-156.webp"}
              width={theme === "light" ? 468 : 428}
              height={156}
              alt="Bibl'ESI"
              className="h-9 w-auto object-contain"
            />
          </div>
          <button
            type="button"
            ref={closeButton}
            onClick={closeSidebar}
            aria-label="Fermer le menu"
            className="grid size-10 place-items-center lg:hidden text-biblio-muted hover:text-biblio-text transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation */}
        <nav className="flex-1 px-3 py-4 overflow-y-auto space-y-4">
          {navGroups.map((group, gi) => {
            const visibleItems = group.items.filter(({ perm, to }) =>
              (!perm || can(perm)) && (to !== "/calendrier" || showAlerts),
            );
            if (visibleItems.length === 0) return null;
            return (
              <div key={gi}>
                {gi > 0 && <div className="border-t border-white/10 mb-3" />}
                <div className="space-y-1">
                  {visibleItems.map(({ to, label, icon: Icon }) => (
                    <NavLink
                      key={to}
                      to={to}
                      end={to === "/"}
                      onClick={closeSidebar}
                      className={({ isActive }) =>
                        `flex items-center gap-3 px-4 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                          isActive
                            ? "bg-biblio-accent text-white"
                            : "text-biblio-muted hover:bg-white/5 hover:text-biblio-text"
                        }`
                      }
                    >
                      <Icon
                        className="w-4.5 h-4.5 shrink-0"
                        style={{ width: "1.125rem", height: "1.125rem" }}
                      />
                      {label}
                    </NavLink>
                  ))}
                </div>
              </div>
            );
          })}
        </nav>

        {/* Footer sidebar */}
        <div className="px-3 py-4 border-t border-white/10 space-y-1">
          {session && (
            <div className="flex items-center gap-2 px-4 py-2 rounded-lg bg-white/5 mb-2">
              <Shield className="w-4 h-4 text-biblio-accent shrink-0" />
              <div className="min-w-0">
                <span className="text-xs text-biblio-text truncate block">
                  {session.username}
                </span>
                <span className="text-xs text-biblio-muted">
                  {ROLE_LABELS[session.role] ?? session.role}
                </span>
              </div>
            </div>
          )}
          <button
            type="button"
            aria-pressed={reduceMotion}
            onClick={() => setReduceMotion((current) => !current)}
            className="w-full rounded-lg px-4 py-2.5 text-left text-sm font-medium text-biblio-muted hover:bg-white/10 hover:text-biblio-text"
          >
            Réduire les animations
          </button>
          <button
            onClick={signOut}
            className="w-full flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium text-biblio-muted hover:bg-biblio-danger/10 hover:text-biblio-danger transition-colors"
          >
            <LogOut className="w-5 h-5" />
            Déconnexion
          </button>
        </div>
      </aside>

      {/* Zone principale */}
      <div ref={content} className="flex-1 flex flex-col min-h-screen min-w-0 w-full max-w-full lg:ml-64">
        {/* Top bar */}
        <header className="sticky top-0 z-20 bg-biblio-card border-b border-white/10 px-4 py-3 flex items-center gap-3 min-w-0 max-w-full relative">
          {/* Burger mobile */}
          <button
            type="button"
            ref={menuButton}
            onClick={() => setSidebarOpen(true)}
            aria-label="Ouvrir le menu"
            aria-expanded={sidebarOpen}
            aria-controls="navigation-admin"
            className="grid size-10 shrink-0 place-items-center lg:hidden text-biblio-muted hover:text-biblio-text transition-colors z-10"
          >
            <Menu className="w-6 h-6" />
          </button>
          <img
            src={theme === "light" ? "/images/brand/logo-light-156.webp" : "/images/brand/logo-dark-156.webp"}
            width={theme === "light" ? 468 : 428}
            height={156}
            alt="Bibl'ESI"
            className="h-12 w-auto max-w-[36%] object-contain sm:hidden"
          />

          {/* Barre de recherche */}
          {searchEnabled && <form role="search"
            onSubmit={handleSearch}
            className="hidden sm:flex flex-1 max-w-xs ml-auto lg:ml-0"
          >
            <div className="relative w-full">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-biblio-muted pointer-events-none" />
              <input
                type="text"
                id="header-search-input"
                aria-label="Recherche globale"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Recherche globale… (Ctrl+K)"
                className="w-full pl-9 pr-4 py-2 text-sm bg-white/5 border border-white/10 rounded-lg text-biblio-text placeholder-biblio-muted focus:outline-none focus:ring-2 focus:ring-biblio-accent"
              />
            </div>
          </form>}

          <div className="ml-auto flex items-center gap-2 shrink-0 z-10">
            <OfflineSyncStatus />
            {/* Theme toggle */}
            <button
              onClick={toggleTheme}
              className="p-2 rounded-lg text-biblio-muted hover:text-biblio-text hover:bg-white/10 transition-colors"
              aria-label={theme === "dark" ? "Mode clair" : "Mode sombre"}
              title={theme === "dark" ? "Mode clair" : "Mode sombre"}
            >
              {theme === "dark" ? (
                <Sun className="w-5 h-5" />
              ) : (
                <Moon className="w-5 h-5" />
              )}
            </button>
            {/* Cloche notifications */}
            {showAlerts && <div ref={bell} className="relative">
              <button
                ref={alertsButton}
                onClick={() => {
                  if (!bellOpen && alertsUnavailable) fetchOverdue();
                  setBellOpen(v => !v);
                }}
                aria-label={overdueCount > 0 ? `Notifications, ${overdueCount} en retard` : "Notifications"}
                className="relative p-2 rounded-lg text-biblio-muted hover:text-biblio-text hover:bg-white/10 transition-colors"
                title="Notifications"
                aria-expanded={bellOpen}
              >
                <Bell className="w-5 h-5" />
                {overdueCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] flex items-center justify-center rounded-full bg-biblio-danger text-white text-[10px] font-bold px-1">
                    {overdueCount > 9 ? "9+" : overdueCount}
                  </span>
                )}
              </button>

              {/* Dropdown */}
              <AnimatePresence>{bellOpen && (
              <m.div
                {...popoverMotion}
                className="absolute right-0 top-full mt-2 w-72 max-w-[calc(100vw-2rem)] bg-biblio-card border border-white/10 rounded-xl shadow-xl z-50 overflow-hidden"
              >
                <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between">
                  <span className="text-sm font-semibold text-biblio-text">
                    Alertes
                  </span>
                  {overdueCount > 0 && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-biblio-danger/20 text-biblio-danger font-medium">
                      {overdueCount} en retard
                    </span>
                  )}
                </div>
                <div className="max-h-64 overflow-y-auto">
                  {alertsUnavailable && <p role="status" className="px-4 py-2 text-xs text-biblio-muted">
                    {overdueCount == null ? "Alertes indisponibles pour le moment." : "Dernières alertes connues. Actualisation impossible."}
                  </p>}
                  {overdueCount == null ? (
                    !alertsUnavailable && <p role="status" className="p-4 text-xs text-biblio-muted">
                      {navigator.onLine ? "Chargement des alertes…" : "Hors connexion"}
                    </p>
                  ) : overdueList.length === 0 ? (
                    <p className="text-xs text-biblio-muted text-center py-4">
                      Aucun retard en cours 🎉
                    </p>
                  ) : (
                    overdueList.map((p) => (
                      <NavLink
                        to={`/prets?statut=en_retard&pret=${encodeURIComponent(p.id)}`}
                        onClick={() => setBellOpen(false)}
                        key={p.id}
                        className="block px-4 py-2.5 border-b border-white/5 last:border-0 hover:bg-white/5"
                      >
                        <p className="text-xs font-medium text-biblio-text line-clamp-1">
                          {p.livres?.titre || "—"}
                        </p>
                        <p className="text-xs text-biblio-muted">
                          {p.etudiants
                            ? `${p.etudiants.prenom} ${p.etudiants.nom}`
                            : "—"}
                        </p>
                      </NavLink>
                    ))
                  )}
                </div>
                {overdueCount > 0 && (
                  <div className="px-4 py-2.5 border-t border-white/10">
                    <NavLink
                      to="/prets?statut=en_retard"
                      onClick={() => setBellOpen(false)}
                      className="text-xs text-biblio-accent hover:underline"
                    >
                      Voir tous les retards →
                    </NavLink>
                  </div>
                )}
              </m.div>
            )}</AnimatePresence>
            </div>}
          </div>
        </header>

        <main className="flex-1 min-w-0 w-full max-w-full p-4 lg:p-8 overflow-y-auto overflow-x-hidden">{children}</main>
      </div>
    </div>
  );
}

if (import.meta.env.DEV) {
  Layout.propTypes = { children: PropTypes.node.isRequired };
}
