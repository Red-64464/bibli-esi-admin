import assert from "node:assert/strict";
import test from "node:test";
import { loanSeries, registrationHour, startOfLibraryDay } from "../src/lib/loanMetrics.js";
import { cleanPayload, matchesReplay, transientWriteFailure } from "../src/lib/offlineReplay.js";
import { getPretStatut, joursRetard } from "../src/lib/utils.js";
import { readAllRows } from "../src/lib/readAllRows.js";

test("sept jours exacts, dont les jours sans opération et les retours après minuit à Bruxelles", () => {
  const events = [
    { date_pret: "2025-01-04" },
    { date_pret: "2026-03-26" },
    { date_pret: "2026-03-27", rendu: true, date_retour: "2026-03-31T22:15:00Z" },
    { date_pret: "2026-04-02" },
  ];
  const week = loanSeries(events, "7j", "2026-04-02");
  assert.deepEqual(week.map(day => day.prêts), [1,0,0,0,0,0,1]);
  assert.equal(week[5].retours, 1);
  assert.equal(loanSeries(events, "tout", "2026-04-02").length, 16);
  assert.equal(loanSeries(events, "1m", "2026-04-02")[0].prêts, 1);
  assert.equal(loanSeries([], "1an", "2026-04-02").length, 12);
});

test("horaires de Bruxelles en été et en hiver", () => {
  assert.equal(registrationHour("2026-04-05T13:13:00Z"), 15);
  assert.equal(startOfLibraryDay("2026-03-29"), "2026-03-28T23:00:00.000Z");
  assert.equal(startOfLibraryDay("2026-03-30"), "2026-03-29T22:00:00.000Z");
  assert.equal(startOfLibraryDay("2026-10-25"), "2026-10-24T22:00:00.000Z");
  assert.equal(startOfLibraryDay("2026-10-26"), "2026-10-25T23:00:00.000Z");
});

test("un statut périmé ne prévaut pas sur la date prolongée ou le retour", () => {
  const loan={date_retour_prevue:"2026-03-30",statut:"en_retard"};
  assert.equal(getPretStatut(loan, new Date("2026-03-30T21:59Z")), "en_cours");
  assert.equal(joursRetard(loan, new Date("2026-03-30T22:00Z")), 1);
  assert.equal(getPretStatut({...loan,rendu:true}), "retourné");
});

test("reprise locale par identifiant et données concordantes uniquement", () => {
  for (const [type,payload] of [
    ["book:create",{ titre:"Guide",isbn:"9782100081813",nb_pages:12,emplacement:"A1" }],
    ["student:create",{ numero_etudiant:"12345" }],
    ["loan:create",{ livre_id:"l",etudiant_id:"e",date_pret:"2026-03-01" }],
  ]) {
    const row=cleanPayload({type,payload});
    assert.ok(row.id);
    assert.deepEqual(cleanPayload({type,payload:row}),row);
    assert.equal(matchesReplay({type,payload:row},row),true);
    assert.equal(matchesReplay({type,payload:row},{...row,id:"autre"}),false);
    assert.equal(matchesReplay({type,payload:row},{id:row.id}),false);
    assert.equal("nb_pages" in row,false);
    if(type==="book:create") assert.equal(row.emplacement,"1A");
  }
});

test("ne pas rejouer les refus de droits ni les doublons", () => {
  assert.equal(transientWriteFailure({code:"23505",message:"duplicate"},false),false);
  assert.equal(transientWriteFailure({status:403,message:"Supabase"},true),false);
  assert.equal(transientWriteFailure(new Error("Failed to fetch"),true),true);
  assert.equal(transientWriteFailure({status:503},true),true);
});

test("pagination complète si le serveur plafonne ses réponses", async () => {
  const rows=Array.from({ length: 1071 },(_,i)=>({id:i+1}));
  function build() {
    return { order(){return this},limit(){return this},gt(_,id){this.after=id;return this},
      then(done){const after=this.after||0;done({data:rows.slice(after,after+70),count:rows.length-after})} };
  }
  assert.deepEqual(await readAllRows(build),rows);
  await assert.rejects(readAllRows(()=>({...build(),gt(){return this}})),/Pagination/);
});
