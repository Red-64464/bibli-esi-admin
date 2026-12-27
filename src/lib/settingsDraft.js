// Conserver la valeur brute de la première modification, même après un rechargement.
export function editSetting(draft, stored, defaults, key, value) {
  const next = { ...draft };
  if (value === (stored[key] ?? defaults[key])) delete next[key];
  else next[key] = { value, initial: draft[key] ? draft[key].initial : stored[key] };
  return next;
}

export function remainingSettings(draft, stored, defaults) {
  return Object.fromEntries(Object.entries(draft).filter(
    ([key, item]) => item.value !== (stored[key] ?? defaults[key]),
  ));
}

export function pendingSettings(draft, stored) {
  const patch = {};
  let conflict = false;
  for (const [key, { value, initial }] of Object.entries(draft)) {
    if (initial !== stored?.[key]) conflict = true;
    patch[key] = value;
  }
  return { patch, conflict };
}

export function settingsRequest(changes, stored, defaults) {
  const expected = {};
  for (const [key, value] of Object.entries(changes)) {
    if (!Object.hasOwn(defaults, key) || typeof value !== "string") {
      throw new Error("Paramètre invalide.");
    }
    // Une ligne absente n'est pas une ligne qui contient la valeur par défaut.
    if (Object.hasOwn(stored, key)) expected[key] = stored[key];
  }
  return { p_changes: changes, p_expected: expected };
}
