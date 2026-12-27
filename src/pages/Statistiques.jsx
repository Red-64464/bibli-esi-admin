import { usePermissions } from "../contexts/usePermissions";
import { loanSeries } from "../lib/loanMetrics";
import { useLibraryDay } from "../lib/adminMetricsClock";
import { pageReader, statisticsSummary } from "../lib/adminMetrics";
import { readAllRows } from "../lib/readAllRows";
import PropTypes from "prop-types";
import { chartTooltipProps } from "../lib/catalogPropTypes";
import { useAdminMotion } from "../contexts/useAdminMotion";
import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from "react";
import { flushSync } from "react-dom";
import { supabase } from "../lib/supabase";
import { useRealtimeTables } from "../lib/realtime";
import { formatDate } from "../lib/utils";
import {
  BarChart2,
  Loader2,
  AlertCircle,
  BookOpen,
  Users,
  ArrowLeftRight,
  AlertTriangle,
  TrendingUp,
  Tag,
  RefreshCw,
  Printer,
} from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Legend,
  LineChart,
  Line,
  CartesianGrid,
} from "recharts";
import StatCard from "../components/StatCard";

const CHART_COLORS = [
  "var(--color-biblio-accent)",
  "var(--color-biblio-success)",
  "var(--color-biblio-warning)",
  "var(--color-biblio-danger)",
  "#789699",
  "#b88791",
  "#c49170",
  "#7b9f8a",
];

const DarkTooltip = ({ active, payload, label }) => {
  if (!active || !payload?.length) return null;
  return (
    <div
      style={{
        background: "var(--color-biblio-card)",
        border: "1px solid rgba(255,255,255,0.1)",
        borderRadius: "8px",
        padding: "8px 12px",
      }}
    >
      {label && (
        <p style={{ color: "var(--color-biblio-muted)", fontSize: "12px", marginBottom: "4px" }}>
          {label}
        </p>
      )}
      <p style={{ color: "var(--color-biblio-text)", fontWeight: 600, fontSize: "14px" }}>
        {payload[0].value}
      </p>
    </div>
  );
};

const PieTooltip = ({ active, payload }) => {
  if (!active || !payload?.length) return null;
  return (
    <div
      style={{
        background: "var(--color-biblio-card)",
        border: "1px solid rgba(255,255,255,0.1)",
        borderRadius: "8px",
        padding: "8px 12px",
      }}
    >
      <p style={{ color: "var(--color-biblio-muted)", fontSize: "12px" }}>{payload[0].name}</p>
      <p style={{ color: "var(--color-biblio-text)", fontWeight: 600 }}>
        {payload[0].value} livre{payload[0].value !== 1 ? "s" : ""}
      </p>
    </div>
  );
};

function ChartSummary({ children }) {
  return (
    <p className="chart-summary mt-3 border-t border-white/10 pt-3 text-xs text-biblio-muted">
      {children}
    </p>
  );
}

// Chaque graphique réserve sa place dès le premier rendu. Le décalage se
// fait dans la carte pour ne pas rendre à nouveau tout le rapport à chaque trame.
function ReportChart({ order, height, printing, children }) {
  const slot = useRef(null);
  const [dimensions, setDimensions] = useState(null);
  useLayoutEffect(() => {
    if (dimensions) return;
    const mount = () => setDimensions({ width: slot.current.clientWidth, height });
    if (printing) {
      // Donner la largeur à Recharts sans attendre son ResizeObserver.
      mount();
      return;
    }
    let remaining = order;
    let frame;
    function advance() {
      if (--remaining === 0) mount();
      else frame = requestAnimationFrame(advance);
    }
    frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [order, height, printing, dimensions]);

  return (
    <div ref={slot} style={{ height }} aria-busy={!dimensions}>
      {dimensions && (
        <ResponsiveContainer width="100%" height={height} initialDimension={dimensions}>
          {children}
        </ResponsiveContainer>
      )}
    </div>
  );
}

export default function Statistiques() {
  const { can } = usePermissions();
  if (!can("livres_voir") || !can("etudiants_voir") || !can("prets_voir")) {
    return (
      <div className="space-y-3">
        <h1 className="text-2xl font-bold">Statistiques</h1>
        <p role="status">Pour consulter les statistiques, il faut pouvoir lire les livres, les étudiants et les prêts.</p>
      </div>
    );
  }
  return <StatisticsReport />;
}

function StatisticsReport() {
  const { reduceMotion } = useAdminMotion();
  const [printing, setPrinting] = useState(false);
  const chartAnimation = { isAnimationActive: !reduceMotion && !printing, animationDuration: 450, animationBegin: 0 };
  const [rows, setRows] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [periodFilter, setPeriodFilter] = useState("1an");

  const request = useRef(0);
  const day = useLibraryDay();

  // Le bouton et l’impression native doivent inclure les graphiques même
  // si l’aperçu est demandé avant la dernière trame.
  const preparePrint = useCallback(() => flushSync(() => setPrinting(true)), []);
  useLayoutEffect(() => {
    const finishPrint = () => setPrinting(false);
    window.addEventListener("beforeprint", preparePrint);
    window.addEventListener("afterprint", finishPrint);
    return () => {
      window.removeEventListener("beforeprint", preparePrint);
      window.removeEventListener("afterprint", finishPrint);
    };
  }, [preparePrint]);
  const readStats = useMemo(() => pageReader({
    bibli_prets: () => readAllRows(() => supabase.from("bibli_prets").select(
      "id,livre_id,date_pret,date_retour,date_retour_prevue,created_at,statut,rendu,etudiants:bibli_etudiants(id,nom,prenom)", { count: "exact" },
    )),
    bibli_livres: () => readAllRows(() => supabase.from("bibli_livres")
      .select("id,titre,categorie,date_ajout", { count: "exact" })),
    bibli_etudiants: async () => {
      const { count, error } = await supabase.from("bibli_etudiants").select("id", { count: "exact", head: true });
      if (error || count == null) throw error ?? new Error("Nombre d’étudiants indisponible.");
      return count;
    },
  }), []);

  const fetchStats = useCallback(async changed => {
    const revision = ++request.current;
    try {
      setLoading(true);
      // Le nom d’un lecteur est inclus dans la lecture des prêts.
      const refresh = changed?.has("bibli_etudiants") ? new Set([...changed, "bibli_prets"]) : changed;
      const result = await readStats(refresh);
      if (request.current !== revision) return;
      setRows(result);
      setError("");
    } catch {
      if (request.current === revision) setError("Impossible de charger les statistiques.");
    } finally {
      if (request.current === revision) setLoading(false);
    }
  }, [readStats]);

  useEffect(() => {
    fetchStats();
    const invalidate = () => { request.current++; };
    return invalidate;
  }, [fetchStats]);
  useRealtimeTables(["bibli_livres", "bibli_etudiants", "bibli_prets"], fetchStats);

  const data = useMemo(() => rows && statisticsSummary(rows, day), [rows, day]);
  const filteredPretsByMonth = useMemo(() =>
    loanSeries(data?.prets ?? [], periodFilter, day), [data, periodFilter, day]);
  const periodLoans = filteredPretsByMonth.reduce((sum, item) => sum + item.prêts, 0);
  const periodReturns = filteredPretsByMonth.reduce((sum, item) => sum + item.retours, 0);

  if (loading && !data) {
    return (
      <div role="status" aria-label="Chargement des statistiques" className="flex justify-center py-20">
        <Loader2 className="w-8 h-8 animate-spin text-biblio-accent" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div role="alert" className="bg-biblio-danger/10 text-biblio-danger p-4 rounded-lg text-sm flex items-center gap-2 max-w-xl mx-auto mt-8">
        <AlertCircle className="w-4 h-4 shrink-0" />
        {error}
        <button type="button" disabled={loading} onClick={() => fetchStats()} className="underline">Réessayer</button>
      </div>
    );
  }

  const {
    kpis,
    topLivres,
    topEtudiants,
    categories,
    allCategories,
    heatmapJours,
    heatmapHeures,
    dormantBooks,
  } = data;

  return (
    <div className="statistics-report mx-auto w-full max-w-[1200px] space-y-6">
      {/* En-tête */}
      <div className="flex items-start justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold flex items-center gap-3">
            <BarChart2 className="w-7 h-7 text-biblio-accent" />
            Statistiques
          </h1>
          <p className="text-biblio-muted mt-1 text-sm">
            Aperçu global de l&apos;activité de la bibliothèque.
          </p>
        </div>
        <div className="flex gap-2 flex-wrap">
          <button
            disabled={loading}
            onClick={() => { preparePrint(); window.print(); }}
            className="flex items-center gap-2 px-4 py-2 bg-biblio-accent/20 hover:bg-biblio-accent/30 text-biblio-accent text-sm rounded-lg transition-colors print:hidden"
          >
            <Printer className="w-4 h-4" />
            Exporter en PDF
          </button>
          <button
            onClick={() => fetchStats()}
            disabled={loading}
            className="flex items-center gap-2 px-4 py-2 bg-white/10 hover:bg-white/20 text-sm text-biblio-text rounded-lg transition-colors disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            Actualiser
          </button>
        </div>
      </div>

      {/* Filtre période */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-sm text-biblio-muted">Période :</span>
        {["7j", "1m", "3m", "6m", "1an", "tout"].map((p) => (
          <button
            key={p}
            aria-pressed={periodFilter === p}
            onClick={() => setPeriodFilter(p)}
            className={`px-3 py-1 rounded text-xs font-medium transition-colors ${
              periodFilter === p
                ? "bg-biblio-accent text-white"
                : "bg-white/10 text-biblio-muted hover:bg-white/20"
            }`}
          >
            {p}
          </button>
        ))}
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard
          label="Livres"
          value={kpis.totalLivres}
          icon={BookOpen}
          color="text-biblio-accent"
        />
        <StatCard
          label="Étudiants"
          value={kpis.totalEtudiants}
          icon={Users}
          color="text-biblio-accent"
        />
        <StatCard
          label="Total prêts"
          value={kpis.totalPrets}
          icon={ArrowLeftRight}
          color="text-biblio-accent"
        />
        <StatCard
          label="En cours"
          value={kpis.enCours}
          icon={TrendingUp}
          color="text-biblio-warning"
        />
        <StatCard
          label="En retard"
          value={kpis.enRetard}
          icon={AlertTriangle}
          color="text-biblio-danger"
        />
        <StatCard
          label="Ajoutés ce mois"
          value={kpis.livresAjoutees}
          icon={BookOpen}
          color="text-biblio-success"
        />
        <StatCard
          label="Taux de rotation"
          value={`${kpis.tauxRotation}x`}
          icon={TrendingUp}
          color="text-biblio-accent"
        />
        <StatCard
          label="Durée moy. prêt"
          value={`${kpis.dureeMoyenne}j`}
          icon={Tag}
          color="text-biblio-muted"
        />
      </div>

      {/* Prêts par mois */}
      <div className="bg-biblio-card rounded-xl border border-white/10 p-5">
        <h2 className="text-base font-semibold mb-4">{periodFilter === "7j" ? "Prêts par jour" : "Prêts par mois"}</h2>
        <ReportChart order={1} height={220} printing={printing}>
          <BarChart data={filteredPretsByMonth} barSize={22}>
            <XAxis
              dataKey="name"
              interval="preserveStartEnd"
              minTickGap={18}
              tick={{ fill: "var(--color-biblio-muted)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              tick={{ fill: "var(--color-biblio-muted)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              allowDecimals={false}
            />
            <Tooltip
              content={<DarkTooltip />}
              cursor={{ fill: "rgba(255,255,255,0.04)" }}
            />
            <Bar {...chartAnimation} dataKey="prêts" fill="var(--color-biblio-accent)" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ReportChart>
        <ChartSummary>
          Total sur la période affichée : {periodLoans} prêt{periodLoans !== 1 ? "s" : ""}.
        </ChartSummary>
      </div>

      {/* Emprunts vs Retours */}
      <div className="bg-biblio-card rounded-xl border border-white/10 p-5">
        <h2 className="text-base font-semibold mb-4 flex items-center gap-2">
          <TrendingUp className="w-4 h-4 text-biblio-accent" />
          Emprunts vs Retours
        </h2>
        <ReportChart order={2} height={220} printing={printing}>
          <LineChart data={filteredPretsByMonth}>
            <CartesianGrid
              stroke="rgba(255,255,255,0.05)"
              strokeDasharray="3 3"
            />
            <XAxis
              dataKey="name"
              interval="preserveStartEnd"
              minTickGap={18}
              tick={{ fill: "var(--color-biblio-muted)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              tick={{ fill: "var(--color-biblio-muted)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              allowDecimals={false}
            />
            <Tooltip
              contentStyle={{
                background: "var(--color-biblio-card)",
                border: "1px solid rgba(255,255,255,0.1)",
                borderRadius: "8px",
              }}
              labelStyle={{ color: "var(--color-biblio-muted)", fontSize: "12px" }}
              itemStyle={{ color: "var(--color-biblio-text)" }}
            />
            <Legend
              formatter={(v) => (
                <span style={{ color: "var(--color-biblio-muted)", fontSize: "11px" }}>{v}</span>
              )}
            />
            <Line {...chartAnimation}
              type="monotone"
              dataKey="prêts"
              stroke="var(--color-biblio-accent)"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4 }}
            />
            <Line {...chartAnimation}
              type="monotone"
              dataKey="retours"
              stroke="var(--color-biblio-success)"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4 }}
            />
          </LineChart>
        </ReportChart>
        <ChartSummary>
          {periodLoans} emprunt{periodLoans !== 1 ? "s" : ""} et {periodReturns} retour{periodReturns !== 1 ? "s" : ""} sur la période affichée.
        </ChartSummary>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Top livres */}
        <div className="bg-biblio-card rounded-xl border border-white/10 p-5">
          <h2 className="text-base font-semibold mb-4 flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-biblio-accent" />
            Top 10 livres empruntés
          </h2>
          {topLivres.length === 0 ? (
            <p className="text-biblio-muted text-sm text-center py-4">
              Pas encore de données.
            </p>
          ) : (
            <ReportChart order={3} height={280} printing={printing}>
              <BarChart
                data={topLivres}
                layout="vertical"
                barSize={16}
                margin={{ left: 0, right: 10 }}
              >
                <XAxis
                  type="number"
                  tick={{ fill: "var(--color-biblio-muted)", fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  allowDecimals={false}
                />
                <YAxis
                  type="category"
                  dataKey="name"
                  tick={{ fill: "var(--color-biblio-muted)", fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  width={130}
                />
                <Tooltip
                  content={<DarkTooltip />}
                  cursor={{ fill: "rgba(255,255,255,0.04)" }}
                />
                <Bar {...chartAnimation} dataKey="prêts" fill="var(--color-biblio-accent)" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ReportChart>
          )}
          {topLivres.length > 0 && (
            <ChartSummary>
              {topLivres.map((book) => `${book.name} : ${book.prêts}`).join(" · ")}.
            </ChartSummary>
          )}
        </div>

        {/* Catégories */}
        <div className="bg-biblio-card rounded-xl border border-white/10 p-5">
          <h2 className="text-base font-semibold mb-4 flex items-center gap-2">
            <Tag className="w-4 h-4 text-biblio-accent" />
            Livres par catégorie
          </h2>
          {categories.length === 0 ? (
            <p className="text-biblio-muted text-sm text-center py-4">
              Pas encore de données.
            </p>
          ) : (
            <ReportChart order={4} height={280} printing={printing}>
              <PieChart>
                <Pie {...chartAnimation}
                  data={categories}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="45%"
                  outerRadius={90}
                  innerRadius={50}
                  paddingAngle={3}
                  label={false}
                >
                  {categories.map((_, i) => (
                    <Cell
                      key={i}
                      fill={CHART_COLORS[i % CHART_COLORS.length]}
                    />
                  ))}
                </Pie>
                <Tooltip content={<PieTooltip />} />
                <Legend
                  iconSize={8}
                  formatter={(v) => (
                    <span style={{ color: "var(--color-biblio-muted)", fontSize: "11px" }}>
                      {v}
                    </span>
                  )}
                />
              </PieChart>
            </ReportChart>
          )}
          {categories.length > 0 && (
            <ChartSummary>
              {allCategories.map((category) => `${category.name} : ${category.value}`).join(" · ")} {kpis.totalLivres === 1 ? "livre" : "livres"}.
            </ChartSummary>
          )}
        </div>
      </div>

      {/* Top étudiants */}
      <div className="bg-biblio-card rounded-xl border border-white/10 p-5">
        <h2 className="text-base font-semibold mb-4 flex items-center gap-2">
          <Users className="w-4 h-4 text-biblio-accent" />
          Top 5 étudiants les plus actifs
        </h2>
        {topEtudiants.length === 0 ? (
          <p className="text-biblio-muted text-sm text-center py-4">
            Pas encore de données.
          </p>
        ) : (
          <div className="space-y-2">
            {topEtudiants.map((s, i) => (
              <div key={i} className="flex items-center gap-3">
                <span className="w-6 text-xs font-bold text-biblio-muted text-right shrink-0">
                  #{i + 1}
                </span>
                <span className="text-sm text-biblio-text flex-1 truncate">
                  {s.name}
                </span>
                <div className="flex-1 max-w-xs bg-white/5 rounded-full h-2 overflow-hidden">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${(s.prêts / (topEtudiants[0]?.prêts || 1)) * 100}%`,
                      background: CHART_COLORS[i],
                    }}
                  />
                </div>
                <span className="text-sm font-semibold text-biblio-text w-6 text-right shrink-0">
                  {s.prêts}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Heatmap: prêts par jour */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="bg-biblio-card rounded-xl border border-white/10 p-5">
          <h2 className="text-base font-semibold mb-4">
            Prêts par jour de la semaine
          </h2>
          <ReportChart order={5} height={200} printing={printing}>
            <BarChart data={heatmapJours} barSize={30}>
              <XAxis
                dataKey="name"
                tick={{ fill: "var(--color-biblio-muted)", fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                tick={{ fill: "var(--color-biblio-muted)", fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                allowDecimals={false}
              />
              <Tooltip
                content={<DarkTooltip />}
                cursor={{ fill: "rgba(255,255,255,0.04)" }}
              />
              <Bar {...chartAnimation} dataKey="prêts" radius={[4, 4, 0, 0]}>
                {heatmapJours.map((entry, i) => {
                  const max = Math.max(...heatmapJours.map((d) => d.prêts), 1);
                  const intensity = entry.prêts / max;
                  const r = Math.round(99 + (34 - 99) * intensity);
                  const g = Math.round(102 + (197 - 102) * intensity);
                  const b = Math.round(241 + (94 - 241) * intensity);
                  return <Cell key={i} fill={`rgb(${r},${g},${b})`} />;
                })}
              </Bar>
            </BarChart>
          </ReportChart>
          <ChartSummary>
            {heatmapJours.filter((day) => day.prêts > 0).length > 0
              ? heatmapJours.filter((day) => day.prêts > 0).map((day) => `${day.name} : ${day.prêts}`).join(" · ")
              : "Aucun prêt enregistré."}
            .
          </ChartSummary>
        </div>

        <div className="bg-biblio-card rounded-xl border border-white/10 p-5">
          <h2 className="text-base font-semibold mb-4">Prêts par heure</h2>
          <ReportChart order={6} height={200} printing={printing}>
            <BarChart data={heatmapHeures} barSize={16}>
              <XAxis
                dataKey="name"
                tick={{ fill: "var(--color-biblio-muted)", fontSize: 10 }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                tick={{ fill: "var(--color-biblio-muted)", fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                allowDecimals={false}
              />
              <Tooltip
                content={<DarkTooltip />}
                cursor={{ fill: "rgba(255,255,255,0.04)" }}
              />
              <Bar {...chartAnimation} dataKey="prêts" fill="#b88791" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ReportChart>
          <ChartSummary>
            {heatmapHeures.filter((hour) => hour.prêts > 0).length > 0
              ? heatmapHeures.filter((hour) => hour.prêts > 0).map((hour) => `${hour.name} : ${hour.prêts}`).join(" · ")
              : "Aucun prêt enregistré."}
            .
          </ChartSummary>
        </div>
      </div>

      {/* Livres dormants */}
      {dormantBooks.length > 0 && (
        <div className="bg-biblio-card rounded-xl border border-white/10 p-5">
          <h2 className="text-base font-semibold mb-4 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-biblio-warning" />
            Livres dormants (jamais empruntés)
            <span className="ml-auto text-xs text-biblio-muted font-normal">
              {dormantBooks.length} livre{dormantBooks.length !== 1 ? "s" : ""}{dormantBooks.length > 20 && " · 20 affichés"}
            </span>
          </h2>
          <div className="overflow-x-auto" role="region" tabIndex={0} aria-label="Livres dormants, jamais empruntés">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-biblio-muted border-b border-white/10">
                  <th className="py-2 text-left font-medium">Titre</th>
                  <th className="py-2 text-left font-medium">Catégorie</th>
                  <th className="py-2 text-left font-medium">Ajouté le</th>
                </tr>
              </thead>
              <tbody>
                {dormantBooks.slice(0, 20).map((b) => (
                  <tr
                    key={b.id}
                    className="border-b border-white/5 hover:bg-white/5"
                  >
                    <td className="py-2 text-biblio-text">{b.titre}</td>
                    <td className="py-2 text-biblio-muted">{b.categorie}</td>
                    <td className="py-2 text-biblio-muted">
                      {formatDate(b.ajout)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

if (import.meta.env.DEV) {
  DarkTooltip.propTypes = chartTooltipProps;
  PieTooltip.propTypes = chartTooltipProps;
  ChartSummary.propTypes = { children: PropTypes.node.isRequired };
  ReportChart.propTypes = {
    order: PropTypes.number.isRequired,
    height: PropTypes.number.isRequired,
    printing: PropTypes.bool.isRequired,
    children: PropTypes.element.isRequired,
  };
}
