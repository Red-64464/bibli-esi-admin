import test from "node:test";
import assert from "node:assert/strict";
import { confirmedChanges, editSetting, pendingSettings, remainingSettings, settingsRequest } from "../src/lib/settingsDraft.js";

const defaults = { days: "3", enabled: "false", comment: "" };

test("une modification vise seulement les valeurs saisies", () => {
  const stored = { days: "2", enabled: "false" };
  const draft = editSetting({}, stored, defaults, "days", "4");
  const remote = { ...stored, enabled: "true" };
  assert.deepEqual(pendingSettings(draft, remote), { patch: { days: "4" }, conflict: false });
  assert.deepEqual(settingsRequest({ days: "4" }, remote, defaults), {
    p_changes: { days: "4" }, p_expected: { days: "2" },
  });
  assert.deepEqual(editSetting(draft, remote, defaults, "days", "2"), {});
  assert.equal(draft.days.value, "4");
});

test("une actualisation et une nouvelle frappe ne masquent pas un conflit", () => {
  const draft = editSetting({}, { days: "2" }, defaults, "days", "4");
  const stored = { days: "6" };
  const next = editSetting(remainingSettings(draft, stored, defaults), stored, defaults, "days", "5");
  assert.deepEqual(next.days, { value: "5", initial: "2" });
  assert.deepEqual(pendingSettings(next, stored), { patch: { days: "5" }, conflict: true });
  assert.deepEqual(editSetting(next, stored, defaults, "days", "6"), {});
});

test("absence, chaîne vide et valeur implicite sont distinctes", () => {
  const draft = editSetting({}, {}, defaults, "days", "4");
  assert.equal(pendingSettings(draft, {}).conflict, false);
  assert.equal(pendingSettings(draft, { days: "3" }).conflict, true);
  assert.deepEqual(settingsRequest({ days: "4", comment: "Texte" }, { comment: "" }, defaults).p_expected,
    { comment: "" });
  assert.deepEqual(editSetting(draft, {}, defaults, "days", "3"), {});
});

test("la relecture après une réponse perdue ne renvoie pas une valeur déjà acceptée", () => {
  const first = editSetting({}, {}, defaults, "enabled", "true");
  const both = editSetting(first, {}, defaults, "days", "7");
  const confirmed = { enabled: "true" };
  const next = remainingSettings(both, confirmed, defaults);
  assert.deepEqual(pendingSettings(next, confirmed), { patch: { days: "7" }, conflict: false });
  assert.deepEqual(remainingSettings(next, { ...confirmed, days: "7" }, defaults), {});
});

test("un succès exige une relecture concordante des champs enregistrés", () => {
  const request = { days: "7", enabled: "true" };
  assert.equal(confirmedChanges(request, null), null);
  assert.equal(confirmedChanges(null, request), null);
  assert.equal(confirmedChanges(request, { days: "7" }), null);
  assert.equal(confirmedChanges(request, { ...request, days: "8" }), null);
  assert.equal(confirmedChanges(request, { ...request, comment: "autre champ" }), request);
});

test("le contrat refuse une clé retirée, héritée ou une valeur non textuelle", () => {
  for (const changes of [{ library_capacity: "2" }, { constructor: "test" }, { days: 5 }, { comment: null }]) {
    assert.throws(() => settingsRequest(changes, {}, defaults), /invalide/);
  }
});
