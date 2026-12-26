// PostgREST peut limiter une réponse même si la requête demande davantage.
// Chaque page repart du dernier identifiant, y compris si une ligne est supprimée.
export async function readAllRows(buildQuery) {
  const rows = [];
  let after;
  for (;;) {
    let query = buildQuery().order("id").limit(500);
    if (after !== undefined) query = query.gt("id", after);
    const { data, error, count } = await query;
    if (error) throw error;
    rows.push(...data);
    if (!data.length || (count !== null && count !== undefined && data.length >= count)) return rows;
    const next = data.at(-1)?.id;
    if (next == null || next === after) throw new Error("Pagination interrompue. Actualisez la liste.");
    after = next;
  }
}
