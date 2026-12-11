"""Checks for the usability-review fixes (2026-12): sample cases as regression tests, the safety-data
gaps, the pregnancy status used by the treatment check, sex-specific patterns and base formulas."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "app" / "interview"
node = pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")


def run_node(tmp_path, body):
    script = tmp_path / "run.js"
    script.write_text(f"""
global.window = global;
const fs = require("fs");
for (const f of ["kb.js", "treatment_kb.js"]) new Function(fs.readFileSync({json.dumps(str(APP))} + "/" + f, "utf8"))();
const Eng = require({json.dumps(str(APP / "engine.js"))});
global.TCMEngine = Eng;
const D = require({json.dumps(str(APP / "demo_cases.js"))});
const E = Eng.createEngine(global.TCM_KB);
{body}
""", encoding="utf-8")
    return json.loads(subprocess.run(["node", str(script)], capture_output=True, text=True, check=True).stdout)


@node
def test_sample_cases_rank_their_pattern():
    out = json.loads(subprocess.run(["node", str(ROOT / "tools" / "interview" / "eval_scenarios.js")],
                                    capture_output=True, text=True, check=True).stdout)
    for c in out["curated"]:
        if c["id"] == "chest_pain":
            continue
        assert c["rank"] and c["rank"] <= 5, c
    preg = next(c for c in out["curated"] if c["id"] == "pregnant_nausea")
    assert preg["rank"] <= 3, preg   # the review found a male pattern first and the expected one fourth


@node
def test_safety_gaps_and_pregnancy_status(tmp_path):
    out = run_node(tmp_path, """
const P = Eng.pregnancyFor, G = Eng.missingSafetyData;
console.log(JSON.stringify({
  notSure: P({ sex: "F", age: 30, pregnancy: "unknown" }),
  noAnswer: P({ sex: "F", age: 30 }),
  unstatedSex: P({ sex: "X", age: 30 }),
  man: P({ sex: "M", age: 30 }),
  older: P({ sex: "F", age: 70 }),
  gapsEmpty: G({}),
  gapsSkipped: G({ sex: "M", age: 40, medications_status: "unanswered" }),
  gapsNone: G({ sex: "M", age: 40, medications_status: "none" }),
}));
""")
    assert out["notSure"] == out["noAnswer"] == out["unstatedSex"] == "unknown"
    assert out["man"] == out["older"] == "no"
    assert set(out["gapsEmpty"]) == {"age", "sex", "pregnancy", "medications"}
    assert out["gapsSkipped"] == ["medications"]
    assert out["gapsNone"] == []


@node
def test_no_male_pattern_for_a_woman(tmp_path):
    out = run_node(tmp_path, """
const c = D.CASES.find(x => x.id === "pregnant_nausea");
const s = E.newState({});
const obj = D.run(E, s, c);
E.setObjective(s, "tongue", obj.tongue); E.setObjective(s, "pulse", obj.pulse);
const rep = E.report(s, {});
const sex = Object.fromEntries(global.TCM_KB.syndromes.filter(x => x.sex).map(x => [x.id, x.sex]));
console.log(JSON.stringify({ diff: rep.differential.map(d => sex[d.syndrome_id] || "") }));
""")
    assert "M" not in out["diff"]


@node
def test_pregnancy_never_preselects_a_forbidden_formula(tmp_path):
    out = run_node(tmp_path, """
const T = require(""" + json.dumps(str(APP / "treatment.js")) + """).createTreatment(global.TCM_TX, () => null);
const res = [];
for (const sid of Object.keys(T.tx.links)) {
  const sugg = T.suggest([sid], []);
  if (!sugg.formulas.length) continue;
  for (const pregnancy of ["yes", "unknown"]) {
    const patient = { sex: "F", age: 30, pregnancy };
    const plan = T.newPlan([sid], sugg, patient);
    if (plan.formula_id) res.push(T.formulaPregnancyHerbs(patient, plan.formula_id).length);
  }
}
console.log(JSON.stringify({ n: res.length, bad: res.filter(Boolean).length }));
""")
    assert out["n"] > 0
    assert out["bad"] == 0
