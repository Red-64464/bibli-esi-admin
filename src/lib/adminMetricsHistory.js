import { startOfLibraryDay } from "./loanMetrics.js";
import { shiftDay } from "./circulation.js";

export const logFields = "id,action_type,description,user_info,created_at";
export const logPageSize = 30;

const actions = {
  pret_cree: ["pret_cree", "pret_modifie"],
  livre_ajoute: ["livre_ajoute", "livre_modifie", "livre_supprime", "livres_statut_masse", "livres_suppression_masse"],
  etudiant_cree: ["etudiant_cree", "etudiant_modifie", "etudiant_supprime"],
  reservation_creee: ["reservation_creee", "reservation_convertie", "reservation_annulee"],
  notification_envoyee: ["notification_envoyee", "notifications_test"],
};

export function filterLogs(query, { filter, search, dateDebut, dateFin, userFilter }) {
  if (Object.hasOwn(actions, filter)) query = query.in("action_type", actions[filter]);
  else if (filter !== "tous") query = query.eq("action_type", filter);
  if (search) query = query.ilike("description", "%" + search.replace(/[\\%_*]/g, "\\$&") + "%");
  if (dateDebut) query = query.gte("created_at", startOfLibraryDay(dateDebut));
  if (dateFin) query = query.lt("created_at", startOfLibraryDay(shiftDay(dateFin, 1)));
  if (userFilter) query = query.eq("user_info", userFilter);
  return query;
}

// Une ligne supplémentaire indique si la page suivante existe. Les deux
// colonnes triées donnent un curseur stable si le journal reçoit de nouvelles
// entrées entre deux clics, y compris à horodatage égal.
export function logQuery(client, filters, cursor) {
  let query = filterLogs(client.from("bibli_activity_logs").select(logFields), filters)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(logPageSize + 1);
  if (cursor) {
    query = query.or(`created_at.lt."${cursor.created_at}",and(created_at.eq."${cursor.created_at}",id.lt.${cursor.id})`);
  }
  return query;
}
