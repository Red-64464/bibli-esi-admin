import PropTypes from "prop-types";
export default function StatCard({
  icon: Icon,
  label,
  value,
  color = "text-biblio-accent",
  onClick,
  active = false,
}) {
  const Card = onClick ? "button" : "div";
  return (
    <Card
      onClick={onClick}
      type={onClick ? "button" : undefined}
      aria-pressed={onClick ? active : undefined}
      data-motion-card={onClick ? "" : undefined}
      className={`relative min-w-0 bg-biblio-card rounded-xl p-4 sm:p-5 border flex flex-wrap items-center gap-x-3 gap-y-2 text-left
        ${onClick ? "cursor-pointer hover:border-biblio-accent/50 hover:bg-white/[0.03]" : ""}
        ${active ? "border-biblio-accent bg-biblio-accent/5" : "border-white/10"}
      `}
    >
      <div className={`shrink-0 p-2 rounded-lg bg-white/5 ${color}`}>
        <Icon className="w-5 h-5 sm:w-6 sm:h-6" />
      </div>
      <div className="min-w-0 flex-[1_1_7.5rem] [overflow-wrap:anywhere]">
        <p className="text-sm text-biblio-muted">{label}</p>
        <p key={String(value)} data-motion-results className="text-2xl font-bold tabular-nums">{value}</p>
      </div>
      {active && (
        <div data-motion-reveal className="absolute top-3 right-3 w-2 h-2 rounded-full bg-biblio-accent" />
      )}
    </Card>
  );
}

if (import.meta.env.DEV) {
  StatCard.propTypes = {
    icon: PropTypes.elementType.isRequired,
    label: PropTypes.string.isRequired,
    value: PropTypes.node.isRequired,
    color: PropTypes.string,
    onClick: PropTypes.func,
    active: PropTypes.bool,
  };
}
