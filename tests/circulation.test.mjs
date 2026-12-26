import { test } from "node:test";
import assert from "node:assert/strict";
import { libraryDay, shiftDay, loanDates, updateLoanDates, loansByDay } from "../src/lib/circulation.js";

test("les jours SQL sont conservés et les horodatages convertis à Bruxelles", () => {
  assert.equal(libraryDay("2026-03-29"), "2026-03-29");
  assert.equal(libraryDay("2026-03-29T22:15:00Z"), "2026-03-30");
  assert.equal(libraryDay("2026-12-31T23:15:00Z"), "2027-01-01");
  assert.equal(libraryDay("2026-12-31T22:59:59Z"), "2026-12-31");
});

test("le calcul des jours traverse les changements d’heure et les années bissextiles", () => {
  assert.equal(shiftDay("2026-10-24", 2), "2026-10-26");
  assert.equal(shiftDay("2026-03-30", -2), "2026-03-28");
  assert.equal(shiftDay("2028-02-28", 1), "2028-02-29");
});

test("les préférences de la bibliothèque déterminent les échéances et rappels", () => {
  const prefs = { default_loan_days: "10", reminder_days_before: "4" };
  assert.deepEqual(loanDates(prefs, "2026-12-26"), {
    date_pret: "2026-12-26", date_retour_prevue: "2027-01-05", date_rappel: "2027-01-01",
  });
  assert.equal(loanDates(prefs, "2026-12-26", "2026-12-27").date_rappel, "2026-12-26");
  assert.equal(loanDates({ default_loan_days: "0" }, "2026-12-26").date_retour_prevue, "2027-01-09");
});

test("modifier la durée recalcule les dates automatiques et conserve les choix manuels valides", () => {
  const form = loanDates({}, "2026-12-01");
  const revised = updateLoanDates(form, "date_pret", "2026-12-03", {});
  assert.deepEqual(revised, loanDates({}, "2026-12-03"));
  const short = updateLoanDates(form, "date_retour_prevue", "2026-12-02", {});
  assert.equal(short.date_rappel, "2026-12-01");
  const custom = { ...form, date_rappel: "2026-12-09" };
  assert.equal(updateLoanDates(custom, "date_retour_prevue", "2026-12-20", {}).date_rappel, "2026-12-09");
  assert.equal(updateLoanDates(custom, "date_retour_prevue", "", {}).date_rappel, "");
});

test("le calendrier couvre chaque jour du prêt jusqu’au retour effectif, même à cheval sur deux mois", () => {
  const a = { date_pret: "2026-03-20", date_retour: "2026-03-31T22:50:00Z", date_retour_prevue: "2026-04-04" };
  const b = { date_pret: "2026-04-30", date_retour_prevue: "2026-05-04" };
  const c = { date_pret: "2026-03-02", date_retour_prevue: null };
  const d = { date_pret: "2026-03-02", date_retour: "2026-03-25T10:00:00Z" };
  assert.deepEqual(loansByDay([a,b,c,d], "2026-04-01", "2026-04-30"), { 1: [a,c], 30: [b] });
});
