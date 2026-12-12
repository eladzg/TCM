// Treatment step of the interview prototype: draft suggestions per pattern, the safety check, and the
// clinician's plan editor. Suggestions come from app/interview/treatment_kb.js (built by
// tools/treatment/build_treatment.py); every one names its source and is a draft for the clinician.
// No gram dose is ever suggested: dose fields start empty and only the clinician fills them.
// The logic (suggest, checkSafety, newPlan) runs in Node too, so tests can drive it.
(function (root) {
  "use strict";

  var PATIENT_POINT_BONUS = 0.6;     // per patient finding a point's indications list
  var PATIENT_FORMULA_BONUS = 0.4;   // per patient finding a formula's clauses describe
  var SECOND_PATTERN_SHARE = 0.6;    // a second selected pattern counts this much
  var DEFAULT_POINTS = 6;
  var POINT_SHARE = 0.5;   // DRAFT default for preselection only, not a clinical weight
  var BLOOD_MOVING = /活血|破血|破宿血|逐瘀|散瘀|祛瘀|去瘀|化瘀|行血|破瘀|通经|通經/;   // DRAFT heuristic, no source: checked against anticoagulants
  // PubMed safety topics (tools/ingest/pubmed.py): Hebrew name, and whether the topic needs a matching
  // medication or background flag (otherwise: pregnancy status) before it is shown.
  var PUBMED_TOPICS = {
    anticoagulant: "נוגדי קרישה", antidiabetic: "תרופות לסוכרת", antidepressant: "נוגדי דיכאון",
    immunosuppressant: "מדכאי חיסון", digoxin: "דיגוקסין", hepatotoxicity: "פגיעה בכבד",
    nephrotoxicity: "פגיעה בכליות", pregnancy: "היריון"
  };
  var NO_PRESSURE = /orbit|eyeball|canthus|nipple|umbilicus/i; // not offered for shiatsu pressure
  // Body region of a point, from the first matching word of its AcuAtlas location (order matters).
  var REGIONS = [
    ["head", "ראש ופנים", /\b(head|face|scalp|eye|ear|nose|nasal|mouth|lip|temple|temporal|forehead|vertex|occip\w*|chin|jaw|mandib\w*|eyebrow|canthus|hairline|cheek|zygom\w*|philtrum|tragus|auricle)\b/i],
    ["neck", "צוואר וגרון", /\b(neck|throat|larynx|laryngeal|thyroid|sternocleidomastoid|adam's apple)\b/i],
    ["back", "גב ועמוד השדרה", /\b(spinous|vertebra\w*|spine|scapula\w*|sacr\w*|lumbar|coccyx|buttock|gluteal|posterior midline)\b/i],
    ["chest", "חזה", /\b(chest|stern\w*|intercostal|clavic\w*|nipple|breast|axill\w*|thora\w*|costal)\b/i],
    ["abdomen", "בטן", /\b(abdomen|abdominal|umbilic\w*|pubic|pubis|epigastr\w*|inguinal)\b/i],
    ["arm", "זרוע ויד", /\b(arm|elbow|forearm|wrist|hand|finger|thumb|palm|cubital|radi\w*|ulna\w*|humer\w*|metacarpal|shoulder|deltoid)\b/i],
    ["leg", "רגל וכף רגל", /\b(thigh|knee|leg|ankle|foot|toe|malleol\w*|patella|popliteal|tibia\w*|fibula\w*|calf|heel|metatars\w*|sole|femur|femoral)\b/i]
  ];

  function createTreatment(tx, heOf) {
    heOf = heOf || function () { return ""; };
    var rulesByEntity = {};
    tx.safety.forEach(function (r) {
      r.ids.forEach(function (id) { (rulesByEntity[id] = rulesByEntity[id] || []).push(r); });
    });

    function addScore(map, id, score, extra) {
      var cur = map[id];
      if (!cur) { cur = map[id] = { id: id, score: 0, from: [] }; }
      cur.score += score;
      if (extra) cur.from.push(extra);
      return cur;
    }

    // Suggestions for the selected patterns, re-ranked by the patient's own present findings.
    function suggest(patternIds, presentFindings) {
      var present = {};
      (presentFindings || []).forEach(function (f) { present[f] = true; });
      var methods = [], points = {}, herbs = {}, formulas = {};
      patternIds.forEach(function (sid, n) {
        var l = tx.links[sid];
        if (!l) return;
        var share = n === 0 ? 1 : SECOND_PATTERN_SHARE;
        l.m.forEach(function (m) {
          if (!methods.some(function (x) { return x.i === m.i; })) {
            methods.push({ i: m.i, s: m.s, sid: sid, method: tx.methods[m.i], ok: !!m.ok });
          }
        });
        l.p.forEach(function (p) {
          var pt = tx.points[p.id];
          addScore(points, p.id, p.s * share, { sid: sid, actions: p.a.map(function (i) { return pt.act[i]; }), findings: p.f, ok: !!p.ok });
        });
        l.h.forEach(function (h) {
          var herb = tx.herbs[h.id];
          addScore(herbs, h.id, h.s * share, { sid: sid, actions: h.a.map(function (i) { return herb.act[i]; }), ok: !!h.ok });
        });
        l.fm.forEach(function (f) {
          addScore(formulas, f.id, f.s * share, { sid: sid, herbs: f.h, findings: f.f, ind: f.q || null, cat: f.cat || null, ok: !!f.ok });
        });
      });
      Object.keys(points).forEach(function (id) {
        var hits = tx.points[id].find.filter(function (x) { return present[x.f]; });
        points[id].patient = hits;
        points[id].score += PATIENT_POINT_BONUS * hits.length;
      });
      Object.keys(formulas).forEach(function (id) {
        var hits = tx.formulas[id].find.filter(function (x) { return present[x.f]; });
        formulas[id].patient = hits;
        formulas[id].score += PATIENT_FORMULA_BONUS * hits.length;
      });
      function ranked(map) {
        return Object.keys(map).map(function (k) { return map[k]; })
          .sort(function (a, b) { return b.score - a.score || (a.id < b.id ? -1 : 1); });
      }
      return { methods: methods, points: ranked(points), herbs: ranked(herbs), formulas: ranked(formulas) };
    }

    function pregnancyRisk(id) {
      return (rulesByEntity[id] || []).filter(function (r) { return r.cond === "pregnancy"; });
    }

    function shiatsuAllowed(id) {
      return !NO_PRESSURE.test(tx.points[id].loc || "");
    }

    // A first plan from the suggestions. With a reported or unconfirmed pregnancy every item a pregnancy
    // rule names starts unselected, and so does a base formula that holds such an herb. The clinician
    // can add them back (a formula only with a stated reason, see formulaBlocked in the UI).
    function pregnancyOf(patient) {
      var P = typeof window !== "undefined" && window.TCMEngine && window.TCMEngine.pregnancyFor;
      return P ? P(patient) : (patient && patient.pregnancy) || "no";
    }
    function blockedFor(patient, id) {
      var pregnancy = pregnancyOf(patient);
      return (pregnancy === "yes" || pregnancy === "unknown") && pregnancyRisk(id).length > 0;
    }
    // The herbs of a formula that a pregnancy rule names, when pregnancy is reported or unconfirmed.
    function formulaPregnancyHerbs(patient, formulaId) {
      var f = tx.formulas[formulaId];
      if (!f) return [];
      var out = [];
      f.comp.forEach(function (c) {
        if (c.h && out.indexOf(c.h) === -1 && pregnancyRisk(c.h).some(function (r) { return r.sev === "contraindicated"; }) && blockedFor(patient, c.h)) out.push(c.h);
      });
      return out;
    }

    function newPlan(patternIds, sugg, patient) {
      function blocked(id) { return blockedFor(patient, id); }
      var safe = sugg.formulas.filter(function (s) { return !formulaPregnancyHerbs(patient, s.id).length; })[0];
      var formula = safe ? safe.id : null;
      var plan = {
        patterns: patternIds.slice(),
        principle_he: "",
        methods: sugg.methods.map(function (m) { return m.i; }),
        points: [], shiatsu: [], formula_id: formula, herbs: [],
        followup: { interval: "week", sessions: "", notes_he: "" },
        decisions: {}, clinician_note: "", dirty: false
      };
      // Preselected: at most DEFAULT_POINTS, and only those scoring at least POINT_SHARE of the best
      // suggestion (usability review 5.1: weak matches were ticked too). The rest stay one click away.
      // Shiatsu is a per-point switch now (5.3), so nothing is preselected for it.
      var best = sugg.points.length ? sugg.points[0].score || 0 : 0;
      sugg.points.filter(function (p) { return !blocked(p.id) && (p.score || 0) >= best * POINT_SHARE; }).slice(0, DEFAULT_POINTS).forEach(function (p) {
        plan.points.push({ id: p.id, technique: "even", moxa: false, note: "", origin: "suggested" });
      });
      if (formula) setFormula(plan, formula);
      return plan;
    }

    function setFormula(plan, formulaId) {
      plan.formula_id = formulaId;
      plan.herbs = plan.herbs.filter(function (h) { return h.origin === "added"; });
      if (!formulaId) return;
      tx.formulas[formulaId].comp.forEach(function (c) {
        if (!c.h || plan.herbs.some(function (h) { return h.id === c.h; })) return;
        plan.herbs.push({ id: c.h, dose_original: c.d, dose_g: "", note: "", origin: "formula" });
      });
    }

    // Safety check of a plan. Each issue: {sev: red|amber|info, he, ids, rule, src}.
    function checkSafety(plan, patient, constraints) {
      var out = [];
      var pregnancy = pregnancyOf(patient);
      var herbIds = plan.herbs.map(function (h) { return h.id; });
      var pointIds = plan.points.map(function (p) { return p.id; });
      var pressIds = plan.shiatsu.map(function (p) { return p.id; });
      var all = herbIds.concat(pointIds, pressIds);
      var seen = {};
      function push(issue) {
        var key = issue.rule + "|" + issue.ids.join(",");
        if (seen[key]) return;
        seen[key] = true;
        out.push(issue);
      }
      if (pregnancy === "yes" || pregnancy === "unknown") {
        all.forEach(function (id) {
          pregnancyRisk(id).forEach(function (r) {
            var sev = r.sev === "contraindicated" ? "red" : "amber";
            push({ sev: sev, ids: [id], rule: r.id, src: r.src, note: r.note,
                   he: (pregnancy === "yes" ? "היריון: " : "סטטוס היריון לא אושר: ") + label(id) +
                       (r.sev === "contraindicated" ? " אסור בהיריון לפי המקור" : " דורש זהירות בהיריון לפי המקור") });
          });
        });
      }
      herbIds.forEach(function (id) {
        (rulesByEntity[id] || []).forEach(function (r) {
          if (r.cond !== "other") return;
          if (r.ids.length > 1) {
            if (r.ids.every(function (x) { return herbIds.indexOf(x) !== -1; })) {
              push({ sev: r.sev === "contraindicated" ? "red" : "amber", ids: r.ids, rule: r.id, src: r.src, note: r.note,
                     he: "שילוב אסור במרשם: " + r.ids.map(label).join(" + ") });
            }
          } else if (/毒/.test(r.note)) {
            push({ sev: "amber", ids: [id], rule: r.id, src: r.src, note: r.note, he: "צמח רעיל לפי המקור: " + label(id) });
          }
        });
      });
      plan.points.forEach(function (p) {
        (rulesByEntity[p.id] || []).forEach(function (r) {
          if (/NO_NEEDLE/.test(r.id)) {
            push({ sev: "amber", ids: [p.id], rule: r.id, src: r.src, note: r.note, he: "דיקור אסור בנקודה לפי ג'ן ג'יו דא צ'נג: " + label(p.id) });
          } else if (/NO_MOXA/.test(r.id) && p.moxa) {
            push({ sev: "amber", ids: [p.id], rule: r.id, src: r.src, note: r.note, he: "מוקסה אסורה בנקודה לפי ג'ן ג'יו דא צ'נג: " + label(p.id) });
          }
        });
        var caution = tx.points[p.id].caution;
        if (caution) {
          push({ sev: "info", ids: [p.id], rule: "ACUATLAS.CAUTION." + p.id, src: tx.points[p.id].src, note: caution,
                 he: "אזהרת דיקור: " + label(p.id) });
        }
      });
      (constraints || []).forEach(function (c) {
        if (c === "anticoagulant") {
          var moving = herbIds.filter(function (id) { return BLOOD_MOVING.test(tx.herbs[id].act.join("，")); });
          if (moving.length) {
            push({ sev: "red", ids: moving, rule: "DRAFT.ANTICOAGULANT.BLOOD_MOVING", src: "",
                   note: "Draft rule without a source: blood-moving herbs with anticoagulant or antiplatelet drugs.",
                   he: "נוגדי קרישה ברשימת התרופות, וצמחים שמניעים דם לפי המקור: " + moving.map(label).join(", ") + ". כלל טיוטה ללא מקור, לאישור המטפל" });
          }
          if (pointIds.length) {
            push({ sev: "amber", ids: [], rule: "DRAFT.ANTICOAGULANT.NEEDLING", src: "",
                   note: "Draft rule without a source: bleeding risk when needling patients on anticoagulants.",
                   he: "נוגדי קרישה: סיכון מוגבר לדימום בדיקור. כלל טיוטה ללא מקור, לאישור המטפל" });
          }
        } else if (c === "device" && pointIds.length) {
          push({ sev: "amber", ids: [], rule: "DRAFT.DEVICE.ELECTRO", src: "",
                 note: "Draft rule without a source: no electro-acupuncture with an implanted device.",
                 he: "קוצב או מכשיר מושתל: לא לחבר אלקטרו-דיקור. כלל טיוטה ללא מקור, לאישור המטפל" });
        } else if (c === "organ" && herbIds.length) {
          push({ sev: "amber", ids: [], rule: "DRAFT.ORGAN.HERBS", src: "",
                 note: "Draft rule without a source: herbs with liver or kidney disease.",
                 he: "מחלת כבד או כליות ברקע: לבדוק כל צמח במרשם. כלל טיוטה ללא מקור, לאישור המטפל" });
        } else if (c === "allergy" && herbIds.length) {
          push({ sev: "amber", ids: [], rule: "DRAFT.ALLERGY", src: "", note: "Allergy reported.",
                 he: "דווחה אלרגיה: לבדוק את הרכב המרשם מול האלרגיה" });
        }
      });
      // PubMed literature on a herb in the plan and a drug class on the medication list (or liver/kidney
      // disease, or pregnancy). Evidence for the clinician to read, not a rule: amber, or info for pregnancy,
      // whose classical rules above already decide the severity.
      var ev = tx.evidence || { topics: {}, herbs: {} };
      herbIds.forEach(function (id) {
        var byTopic = ev.herbs[id] || {};
        Object.keys(byTopic).forEach(function (topic) {
          var need = ev.topics[topic];
          var applies = need ? (constraints || []).indexOf(need) !== -1 : pregnancy === "yes" || pregnancy === "unknown";
          if (!applies) return;
          var hit = byTopic[topic];
          push({ sev: topic === "pregnancy" ? "info" : "amber", ids: [id], rule: "PUBMED." + topic.toUpperCase() + "." + id,
                 src: "PUBMED", note: "", pubmed: hit[1],
                 he: "ספרות מחקרית: " + label(id) + " ו" + PUBMED_TOPICS[topic] + ", " + hit[0] + " מאמרים ב-PubMed. ראיות לקריאה, לא כלל" });
        });
      });
      plan.herbs.forEach(function (h) {
        if (h.dose_g === "" || h.dose_g === null || h.dose_g === undefined) {
          push({ sev: "info", ids: [h.id], rule: "DOSE.MISSING." + h.id, src: "", note: "",
                 he: "לא נקבע מינון בגרם: " + label(h.id) });
        }
      });
      var order = { red: 0, amber: 1, info: 2 };
      out.sort(function (a, b) { return order[a.sev] - order[b.sev]; });
      return out;
    }

    function label(id) {
      if (tx.points[id]) return id + " " + (heOf(tx.points[id].zh) ? heOf(tx.points[id].zh) + " " : "") + tx.points[id].zh;
      if (tx.herbs[id]) return (heOf(tx.herbs[id].zh) || tx.herbs[id].py) + " " + tx.herbs[id].zh;
      return id;
    }

    function region(id) {
      var loc = (tx.points[id] && tx.points[id].loc) || "";
      for (var i = 0; i < REGIONS.length; i++) if (REGIONS[i][2].test(loc)) return REGIONS[i][0];
      return "other";
    }

    // DRAFT split of the plan into a series of n sessions (7 or 14), each with a focus. Session 1 treats
    // the root of the pattern with the chosen points; the middle sessions keep a core of the chosen points
    // and add points whose indications list one of the patient's findings (one finding per session,
    // preferring points no earlier session used); a 14-session series reassesses at session 7 and tapers at 13; the last
    // session reassesses. No source: a scheduling heuristic for the clinician to edit.
    function series(plan, sugg, presentFindings, n, patient) {
      var chosen = plan.points.map(function (p) { return p.id; });
      var order = {};
      sugg.points.forEach(function (s, i) { order[s.id] = i; });
      function rank(id) { var c = chosen.indexOf(id); return c !== -1 ? c : 100 + (id in order ? order[id] : 1000); }
      var pool = chosen.concat(sugg.points.map(function (s) { return s.id; })
        .filter(function (id) { return chosen.indexOf(id) === -1 && !blockedFor(patient, id); }));
      var base = chosen.length ? chosen : pool;
      var core = base.slice(0, 3);
      var present = presentFindings || [];
      function hits(id) { return tx.points[id].find.filter(function (x) { return present.indexOf(x.f) !== -1; }).length; }
      // any point whose indications list the finding, apart from the core: chosen, then suggested, then the rest
      function noNeedle(id) { return (rulesByEntity[id] || []).some(function (r) { return /NO_NEEDLE/.test(r.id); }); }
      var candidates = Object.keys(tx.points).filter(function (id) { return core.indexOf(id) === -1 && !blockedFor(patient, id) && !noNeedle(id); });
      var topics = [];
      present.forEach(function (f) {
        var pts = candidates.filter(function (id) { return tx.points[id].find.some(function (x) { return x.f === f; }); })
          .sort(function (a, b) { return rank(a) - rank(b) || hits(b) - hits(a) || (a < b ? -1 : 1); }).slice(0, 12);
        if (pts.length) topics.push({ finding: f, points: pts });
      });
      topics.sort(function (a, b) { return rank(a.points[0]) - rank(b.points[0]) || b.points.length - a.points.length; });
      if (!topics.length) {   // no finding is listed by a point: one region of the suggested points per session
        var byRegion = {};
        pool.forEach(function (id) { (byRegion[region(id)] = byRegion[region(id)] || []).push(id); });
        topics = Object.keys(byRegion).map(function (r) { return { region: r, points: byRegion[r].slice(0, 3) }; });
      }
      function uniq(list) { return list.filter(function (x, i) { return list.indexOf(x) === i; }); }
      function session(kind, points, topic, focusPts) {
        var pts = uniq(points).slice(0, 8);
        var regions = uniq((focusPts || pts).map(region));
        return { kind: kind, finding: topic && topic.finding || null, regions: topic && topic.region ? [topic.region] : regions,
                 points: pts, shiatsu: pts.filter(shiatsuAllowed).slice(0, 5) };
      }
      var out = [], t = 0, used = {};
      base.slice(0, 6).forEach(function (id) { used[id] = true; });   // session 1 already treats these
      function pick(tp) {   // three of the topic's points, preferring ones earlier focus sessions did not use
        var fresh = tp.points.filter(function (id) { return !used[id]; });
        var pts = fresh.concat(tp.points.filter(function (id) { return used[id]; })).slice(0, 3);
        pts.forEach(function (id) { used[id] = true; });
        return pts;
      }
      for (var i = 1; i <= n; i++) {
        if (i === 1) out.push(session("root", base.slice(0, 6)));
        else if (i === n) out.push(session("review", core));
        else if (n >= 14 && i === Math.ceil(n / 2)) out.push(session("midreview", base.slice(0, 6)));
        else if (n >= 14 && i === n - 1) out.push(session("taper", core.slice(0, 2).concat(topics.length ? topics[0].points.slice(0, 1) : [])));
        else if (topics.length) { var tp = topics[t++ % topics.length], fp = pick(tp); out.push(session("focus", core.slice(0, 2).concat(fp), tp, fp)); }
        else out.push(session("root", base.slice(0, 6)));
      }
      out.forEach(function (s, k) { s.n = k + 1; });
      return out;
    }

    return { suggest: suggest, newPlan: newPlan, setFormula: setFormula, checkSafety: checkSafety, series: series, region: region,
             pregnancyRisk: pregnancyRisk, formulaPregnancyHerbs: formulaPregnancyHerbs, pregnancyOf: pregnancyOf, shiatsuAllowed: shiatsuAllowed, label: label, tx: tx, REGIONS: REGIONS };
  }

  var api = { createTreatment: createTreatment };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }
  root.TCMTreatment = api;

  // ---------------- browser UI ----------------
  var I = root.TCMI18n;
  var T = createTreatment(root.TCM_TX, I.he);
  api.label = T.label; api.tx = T.tx;   // for the figure's hover cards (hero3d.js)
  var tx = root.TCM_TX;
  var plan = null;          // the plan being edited
  var userPicked = false;   // the clinician chose the patterns, so a re-ranking does not move them
  var ctx = null;           // {report, state, featById, rerender}
  var host = null;
  var STORE = "tcm_treatment_plans.v1";

  var TECH = { even: "ניטרלי", tonify: "חיזוק", reduce: "פיזור" };
  var INTERVAL = { week: "בעוד שבוע", two_weeks: "בעוד שבועיים", month: "בעוד חודש", custom: "אחר (בהערות)" };

  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === "text") n.textContent = v;
      else if (k === "class") n.className = v;
      else if (k.slice(0, 2) === "on") n.addEventListener(k.slice(2), v);
      else if (k === "value") n.value = v;
      else if (k === "checked") n.checked = !!v;
      else n.setAttribute(k, v === true ? "" : v);
    });
    (children || []).forEach(function (c) { if (c) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return n;
  }

  function presentFindings() {
    return ctx.report.findings.filter(function (f) { return f.value === "present"; }).map(function (f) { return f.feature_id; });
  }
  function constraints() {
    return (ctx.state.flags || []).filter(function (f) { return f.category === "C"; }).map(function (f) { return f.type; });
  }
  function patternName(sid) {
    var d = ctx.report.differential.filter(function (x) { return x.syndrome_id === sid; })[0];
    if (d) return I.heOr(d.names.zh) + " (" + [d.names.en, d.names.zh].filter(Boolean).join(", ") + ")";
    var l = (root.TCM_KB.syndromes || []).filter(function (s) { return s.id === sid; })[0];
    return l ? I.heOr(l.zh) + " (" + [l.en, l.zh].filter(Boolean).join(", ") + ")" : sid;
  }

  function render(container, context) {
    host = container;
    ctx = context;
    var diff = ctx.report.differential;
    host.textContent = "";
    host.appendChild(el("h2", {}, ["תכנית טיפול ", el("span", { class: "draft", text: "טיוטה · כל קישור לאישור המטפל" })]));
    if (!diff.length) {
      host.appendChild(el("p", { class: "empty", text: "תכנית הטיפול תופיע אחרי שתהיה תבנית מובילה." }));
      return;
    }
    host.appendChild(el("p", { class: "hint", text: "התרגומים לעברית של הטקסט הסיני הם טיוטה שנכתבה בעזרת Claude ומחכה לבדיקת מטפל. המקור הסיני מוצג לידם, וקישור \"מקור\" פותח את הטקסט המקורי." }));
    var ids = diff.map(function (d) { return d.syndrome_id; });
    if (!plan || !userPicked && !plan.dirty && plan.patterns[0] !== ids[0]) {
      build([ids[0]]);
    } else if (!plan.dirty && !plan.restored) {
      build(plan.patterns);   // nothing edited yet, so the default selection follows the new answers
    } else {
      plan.sugg = T.suggest(plan.patterns, presentFindings());   // the patient's findings may have changed
    }
    if (plan.patterns.some(function (sid) { return ids.indexOf(sid) === -1; }) || (!userPicked && plan.patterns[0] !== ids[0])) {
      host.appendChild(el("div", { class: "flag amber" }, [
        "הדירוג השתנה מאז שהתכנית נבנתה. ",
        el("button", { class: "mini", type: "button", text: "בנייה מחדש לפי התבנית המובילה",
                       onclick: function () { userPicked = false; build([ids[0]]); draw(); } })
      ]));
    }
    var body = el("div", { class: "tx", id: "tx-body" });
    host.appendChild(body);
    draw();
  }

  function build(patternIds) {
    var sugg = T.suggest(patternIds, presentFindings());
    plan = T.newPlan(patternIds, sugg, ctx.state.patient);
    plan.sugg = sugg;
  }

  function touch() {
    plan.dirty = true; draw();
    if (root.TCMInterviewUI && root.TCMInterviewUI.saveDraft) root.TCMInterviewUI.saveDraft();
  }

  // Approving or rejecting a suggestion's link is calibration of the knowledge base, not part of the
  // work with a patient (usability review 5.2), so the buttons show only in calibration mode.
  var calib = false;
  try { calib = root.localStorage.getItem("dots-calib") === "1"; } catch (e) { /* storage off */ }
  function calibToggle() {
    var n = plan ? Object.keys(plan.decisions).length : 0;
    return el("label", { class: "opt calib-toggle", title: "אישור או דחייה של הקישור בין התבנית לכל הצעה, לשיפור המאגר. נשמר בקובץ ה-JSON ובלשונית האישור הקליני." }, [
      el("input", { type: "checkbox", checked: calib, onchange: function (e) {
        calib = e.target.checked;
        try { root.localStorage.setItem("dots-calib", calib ? "1" : "0"); } catch (x) { /* storage off */ }
        draw();
      } }), "מצב כיול" + (n ? " (" + n + " החלטות)" : "")]);
  }
  function decisionButtons(kind, id) {
    if (!calib) return null;
    var key = plan.patterns[0] + "|" + kind + "|" + id;
    var cur = plan.decisions[key];
    function set(v) { if (cur === v) delete plan.decisions[key]; else plan.decisions[key] = v; touch(); }
    return el("span", { class: "mini-row", title: "החלטה על הקישור בין התבנית להצעה, לשמירה במאגר" }, [
      el("button", { class: "mini" + (cur === "approved" ? " on" : ""), type: "button", text: "אישור קישור", onclick: function () { set("approved"); } }),
      el("button", { class: "mini" + (cur === "rejected" ? " on no" : ""), type: "button", text: "דחייה", onclick: function () { set("rejected"); } })
    ]);
  }

  function zh(text) { return el("bdi", { class: "zh", lang: "zh", text: text }); }

  function srcLink(ref, q) {
    var s = I.source(ref, q);
    return s ? el("a", { class: "srclink", href: s.url, target: "_blank", rel: "noopener", title: s.he + " · " + ref, "aria-label": "מקור: " + s.he, text: "מקור" }) : null;
  }

  // A quote from a Chinese source: the Hebrew translation, the original, and a link that opens the
  // source at the quoted words. parts, when given, are translated one by one (a herb's action list).
  function quote(text, ref, who, parts) {
    var heText = parts ? parts.map(I.heOr).join("; ") : I.heOr(text);
    var han = /[\u4e00-\u9fff]/.test(text);
    // the quoted text sits in its own bidi island, so English or Chinese inside Hebrew keeps its order
    // and the quotation marks stay on the right sides
    return el("span", { class: "q" }, [who ? who + ": " : "", el("bdi", { dir: "auto" }, ["“", el("bdi", { dir: "auto", text: heText }), "”"]), " ", han ? zh(text) : null, " ", srcLink(ref, han ? (parts ? parts[0] : text) : null)]);
  }

  function findingNames(list) {
    return list.map(function (f) { var x = ctx.featById[f.f || f]; return x ? x.label_he : f.f || f; }).join(", ");
  }

  function draw() {
    var body = document.getElementById("tx-body");
    if (!body) return;
    body.textContent = "";
    closePop();
    var F = root.DOTSFold;
    body.appendChild(el("div", { class: "aside-row" }, [calibToggle()]));
    var sugg = plan.sugg;
    var issues = T.checkSafety(plan, ctx.state.patient, constraints());

    // 1. patterns
    var diff = ctx.report.differential;
    body.appendChild(F.panel(el("div", { class: "panel" }, [
      el("h3", { text: "התבניות שהתכנית מטפלת בהן" }),
      el("p", { class: "hint", text: "ברירת המחדל היא התבנית המובילה. אפשר לסמן תבנית נוספת, והצעות שלה ייכנסו במשקל נמוך יותר." }),
      el("div", { class: "checks" }, diff.map(function (d) {
        var on = plan.patterns.indexOf(d.syndrome_id) !== -1;
        return el("label", { class: "opt" }, [
          el("input", { type: "checkbox", checked: on, onchange: function (e) {
            var next = plan.patterns.filter(function (x) { return x !== d.syndrome_id; });
            if (e.target.checked) next.push(d.syndrome_id);
            if (!next.length) { e.target.checked = true; return; }
            next.sort(function (a, b) { return diff.findIndex(function (x) { return x.syndrome_id === a; }) - diff.findIndex(function (x) { return x.syndrome_id === b; }); });
            userPicked = true;
            build(next);
            draw();
          } }),
          d.rank + ". " + I.heOr(d.names.zh) + " ", el("span", { class: "zh", text: d.names.zh }), " ", el("span", { class: "en", text: d.names.en })
        ]);
      }))
    ]), "tx:patterns", { badge: plan.patterns.map(function (sid) { return patternName(sid).replace(/ \(.*$/, ""); }).join(" + ") }));

    // 2. principle
    var prin = el("div", { class: "panel" }, [el("h3", { text: "עקרון טיפול" })]);
    if (sugg.methods.length) {
      prin.appendChild(el("ul", { class: "ev" }, sugg.methods.map(function (m) {
        var on = plan.methods.indexOf(m.i) !== -1;
        return el("li", {}, [
          el("label", {}, [el("input", { type: "checkbox", checked: on, onchange: function (e) {
            plan.methods = plan.methods.filter(function (x) { return x !== m.i; });
            if (e.target.checked) plan.methods.push(m.i);
            touch();
          } }), " ", el("b", { text: I.heOr(m.method.zh) }), " ", zh(m.method.zh), " ", el("span", { class: "en", text: m.method.en })]),
          " ", el("span", { class: "id", text: "WHO 2022 #" + m.method.no + " · התאמה " + m.s }), " ", srcLink("WHO-ISTTCM-2022"), approvedMark(m.ok),
          " ", decisionButtons("method", "WHO" + m.method.no),
          el("div", { class: "src", text: m.method.def })
        ]);
      })));
    } else {
      prin.appendChild(el("p", { class: "empty", text: "לא נמצאה במונחי WHO 2022 שיטת טיפול שמוגדרת במפורש לתבנית הזו. נסחו את העיקרון בשדה למטה." }));
    }
    prin.appendChild(el("label", { class: "field" }, ["עקרון הטיפול במילים שלך",
      el("textarea", { value: plan.principle_he, placeholder: "למשל: להרגיע את הכבד ולהוריד את היאנג", oninput: function (e) { plan.principle_he = e.target.value; plan.dirty = true; } })]));
    body.appendChild(F.panel(prin, "tx:principle", { badge: plan.methods.length || plan.principle_he ? plan.methods.length + " שיטות" + (plan.principle_he ? " · ניסוח שלך" : "") : "לא נבחר" }));

    // 3. safety (live)
    body.appendChild(F.panel(safetyPanel(issues), "tx:safety", safetyBadge(issues)));

    // 4. acupuncture
    var ptWarn = plan.points.concat(plan.shiatsu).filter(function (x) { return warningsFor(issues, x.id).length; }).length;
    body.appendChild(F.panel(pointsPanel(issues), "tx:points", { badge: plan.points.length + " לדיקור" + (plan.shiatsu.length ? " · " + plan.shiatsu.length + " ללחיצה" : "") + (ptWarn ? " · ⚠ " + ptWarn + " עם אזהרה" : ""), sev: ptWarn ? sevOfList(issues, plan.points.concat(plan.shiatsu)) : "" }));

    // 5. herbs
    var hbWarn = plan.herbs.filter(function (h) { return warningsFor(issues, h.id).length; }).length;
    var noDose = plan.herbs.filter(function (h) { return h.dose_g === "" || h.dose_g === null || h.dose_g === undefined; }).length;
    body.appendChild(F.panel(herbsPanel(issues), "tx:herbs", { badge: (plan.formula_id ? I.heOr(tx.formulas[plan.formula_id].zh) + " · " : plan.free_formula_he ? "מרשם חופשי · " : "") + plan.herbs.length + " צמחים" +
      (plan.herbs.length && noDose ? " · " + noDose + " בלי גרם" : "") + (hbWarn ? " · ⚠ " + hbWarn + " עם אזהרה" : ""), sev: hbWarn ? sevOfList(issues, plan.herbs) : "" }));

    // 6. shiatsu
    // shiatsu is a switch on each chosen point (pointsPanel), not a second list

    // 7. the plan's points on the figure (acupuncture and shiatsu together)
    var planMap = mapBlock("plan", plan.points.map(function (x) { return x.id; }), plan.shiatsu.map(function (x) { return x.id; }), true,
                           "הנקודות של התכנית על הדמות (דיקור ושיאצו)", warnedIds(issues));
    if (planMap) body.appendChild(F.section("tx:map", [el("h3", { text: "הנקודות על הדמות" })], [planMap], { cls: "panel" }));

    // 8. series of sessions
    body.appendChild(F.panel(seriesPanel(), "tx:series", { badge: plan.series ? plan.series.sessions.length + " מפגשים" + (plan.series.count === "custom" || plan.series.custom ? " · מותאמת" : "") : "בלי סדרה" }));

    // 9. follow-up and save
    var nSaved = loadSaved().length;
    body.appendChild(F.panel(followupPanel(issues), "tx:followup", { badge: INTERVAL[plan.followup.interval] + (nSaved ? " · " + nSaved + " שמורות" : "") }));
  }

  // ---- body map and series of sessions ----
  var BM = root.TCMBodyMap;

  var viewers = {};      // slot -> 3D viewer, kept across redraws (one WebGL context each)
  var openMaps = {};     // slot -> whether its block is open, kept across redraws

  function legend(all, warn) {
    return el("div", { class: "bm-legend" }, BM.channels(all).map(function (c) {
      return el("span", {}, [el("i", { style: "background:" + c.color }), c.ch + " " + c.he]);
    }).concat([el("span", {}, [el("b", { text: "●" }), " דיקור"]), el("span", {}, [el("b", { text: "◯" }), " שיאצו"]),
      warn && warn.length ? el("span", {}, [el("b", { class: "warn-dot", text: "●" }), " יש אזהרה בבדיקת הבטיחות"]) : null]));
  }

  // The points of a list on the 3D figure (when WebGL and the model are available), with the 2D figure
  // as a fallback and for print. slot names the viewer; open is the default state of the block.
  function mapBlock(slot, acu, press, open, title, warn) {
    warn = warn || [];
    if (!BM || !acu.length && !press.length) return null;
    var all = acu.concat(press.filter(function (id) { return acu.indexOf(id) === -1; }));
    var flat = el("div", { class: "bm-wrap" }, [BM.figure({ acu: acu, shiatsu: press, warn: warn, label: T.label })]);
    var B3 = root.TCMBody3D, C = root.TCMCompanion;
    var body = [];
    var sel = { acu: acu, shiatsu: press, warn: warn };
    if (C && C.column()) {
      // Wide screens: the figure beside the page shows these points; no second figure here.
      if (slot === "plan") C.focus(sel, "נקודות התכנית");
      body.push(el("p", { class: "hint" }, ["הנקודות מודגשות על הדמות שבצד המסך: הן פועמות, הקוד של כל אחת מופיע לידה, והמרידיאנים שלהן בולטים. ",
        el("button", { type: "button", class: "btn ghost", text: "הצגה על הדמות", onclick: function () { C.focus(sel, title || "נקודות התכנית"); } })]),
        legend(all, warn),
        el("details", {}, [el("summary", { text: "תרשים סכמטי דו־ממדי" }), flat]));
    } else if (B3 && B3.available) {
      var host3 = el("div", { class: "b3d-host" });
      if (!viewers[slot]) viewers[slot] = B3.create(host3, { label: T.label });
      else host3.appendChild(viewers[slot].element);
      viewers[slot].show({ acu: acu, shiatsu: press, warn: warn });
      body.push(host3, legend(all, warn),
        el("p", { class: "hint", text: "גוררים לכל כיוון כדי לסובב ומגלגלים כדי להתקרב. המרידיאנים של הנקודות שנבחרו מודגשים בשני צדי הגוף, והחצים מראים את כיוון הזרימה (לפי סדר מספרי הנקודות). כל שאר המרידיאנים והנקודות מוצגים בעמעום, וריחוף על נקודה מציג את שמה. מיקום הנקודות על הדמות משוער; המיקום המדויק מופיע בתיאור של כל נקודה (AcuAtlas)." }),
        el("p", { class: "hint credit" }, ["דמות: ", el("a", { href: "https://sketchfab.com/3d-models/male-base-muscular-anatomy-0954aa04666d45aab9633009318f7b66", target: "_blank", rel: "noopener", text: "Male base muscular anatomy" }),
          " מאת Harshit Prajapati, ברישיון ", el("a", { href: "https://creativecommons.org/licenses/by/4.0/", target: "_blank", rel: "noopener", text: "CC BY 4.0" })]),
        el("details", {}, [el("summary", { text: "תרשים סכמטי דו־ממדי" }), flat]));
    } else {
      body.push(flat, legend(all, warn),
        el("p", { class: "hint", text: "תרשים סכמטי: הקווים מראים את מהלך המרידיאן והחץ את כיוון הזרימה בו (לפי סדר מספרי הנקודות). מיקום הנקודה משוער לאורך הקו; המיקום המדויק מופיע בתיאור של כל נקודה (AcuAtlas). המרידיאנים מצוירים בצד אחד של הגוף, והנקודות הן דו־צדדיות למעט אלה שבקו האמצע (CV, GV)." }));
    }
    var isOpen = slot in openMaps ? openMaps[slot] : !!open;
    var det = el("details", isOpen ? { open: "" } : {}, [el("summary", { text: title || "הנקודות על הדמות" })].concat(body));
    det.addEventListener("toggle", function () { openMaps[slot] = det.open; });
    return det;
  }

  root.addEventListener && root.addEventListener("tcm-body3d-ready", function () { if (plan && document.getElementById("tx-body")) draw(); });

  var REGION_HE = {};
  T.REGIONS.forEach(function (r) { REGION_HE[r[0]] = r[1]; });
  REGION_HE.other = "אחר";

  function sessionFocus(s) {
    var regions = s.regions.map(function (r) { return REGION_HE[r]; }).join(", ");
    if (s.kind === "root") return "שורש התבנית: " + patternName(plan.patterns[0]).replace(/ \(.*$/, "") + " · אזורים: " + regions;
    if (s.kind === "focus") return (s.finding ? "מוקד: " + findingNames([s.finding]) + " · " : "") + "אזורים: " + regions;
    if (s.kind === "midreview") return "הערכת ביניים: לבדוק שוב לשון, דופק ותלונות עיקריות ולעדכן את התכנית";
    if (s.kind === "custom") return s.focus_he || "";
    if (s.kind === "taper") return "ביסוס: פחות נקודות ומרווח ארוך יותר עד המפגש הבא";
    return "סיכום: הערכה מחדש של הלשון, הדופק והתלונות, והחלטה על המשך";
  }

  function buildSeries(count) {
    var sessions = T.series(plan, plan.sugg, presentFindings(), count, ctx.state.patient);
    sessions.forEach(function (s) { s.focus_he = sessionFocus(s); s.note_he = ""; });
    plan.series = { count: count, sessions: sessions, edited: false, custom: !!(plan.series && plan.series.custom && plan.series.count === count) };
  }

  function seriesPanel() {
    var cur = plan.series ? plan.series.count : 0;
    if (cur && !plan.series.edited) { var wasCustom = plan.series.custom; buildSeries(cur); plan.series.custom = wasCustom; }   // follows the plan until a session is edited
    var p = el("div", { class: "panel", id: "tx-series" }, [el("h3", { text: "פירוק לסדרת מפגשים" }),
      el("p", { class: "hint", text: "הצעת טיוטה לפי הנקודות שנבחרו: המפגש הראשון מטפל בשורש התבנית, המפגשים באמצע שומרים על גרעין של הנקודות שנבחרו ומוסיפים בכל פעם נקודות לתלונה אחת של המטופל (לפי ההתוויות של הנקודות), והאחרון מוקדש להערכה מחדש. זו חלוקה מוצעת בלי מקור, והמטפל מחליט." })]);
    // 7 or 14 sessions, or a series of the clinician's own length (1 to 40); in every kind the sessions
    // can be edited, removed, added and given points.
    var custom = !!(plan.series && plan.series.custom);
    var nIn = el("input", { type: "number", min: "1", max: "40", value: custom ? plan.series.sessions.length : 10, style: "width:5em", "aria-label": "מספר מפגשים" });
    var emptyBox = el("input", { type: "checkbox" });
    p.appendChild(el("div", { class: "checks" }, [[0, "בלי סדרה"], [7, "7 מפגשים"], [14, "14 מפגשים"]].map(function (o) {
      return el("label", { class: "opt" }, [el("input", { type: "radio", name: "tx-series", checked: cur === o[0] && !custom, onchange: function () {
        if (o[0]) buildSeries(o[0]); else plan.series = null;
        touch();
      } }), o[1]]);
    }).concat([el("label", { class: "opt" }, [el("input", { type: "radio", name: "tx-series", checked: custom, onchange: function () { buildCustom(); } }), "מותאמת אישית"])])));
    function buildCustom() {
      var n = Math.max(1, Math.min(40, Math.round(Number(nIn.value) || 10)));
      if (emptyBox.checked) {
        var sessions = [];
        for (var i = 1; i <= n; i++) sessions.push({ n: i, kind: "custom", finding: null, regions: [], points: [], shiatsu: [], focus_he: "", note_he: "" });
        plan.series = { count: n, sessions: sessions, edited: true, custom: true };
      } else {
        buildSeries(n);
        plan.series.custom = true;
      }
      touch();
    }
    p.appendChild(el("div", { class: "row series-custom" }, [el("span", { text: "סדרה מותאמת: " }), nIn, el("span", { text: " מפגשים " }),
      el("label", { class: "opt" }, [emptyBox, "מפגשים ריקים, אמלא בעצמי"]),
      el("button", { class: "mini", type: "button", text: custom ? "בנייה מחדש" : "בנייה", onclick: buildCustom })]));
    if (!cur) return p;
    if (plan.series.edited) {
      p.appendChild(el("div", { class: "row" }, [el("span", { class: "hint", text: "הסדרה נערכה ידנית ולא מתעדכנת אוטומטית. " }),
        el("button", { class: "mini", type: "button", text: "בנייה מחדש לפי התכנית", onclick: function () { var c = plan.series.custom; buildSeries(plan.series.sessions.length); plan.series.custom = c; touch(); } })]));
    }
    var view = Math.min(plan.series.view || 0, plan.series.sessions.length - 1);
    var shown = plan.series.sessions[view];
    var shownIssues = T.checkSafety({ points: shown.points.map(function (id) { return { id: id, moxa: false }; }),
                                      shiatsu: shown.shiatsu.map(function (id) { return { id: id }; }), herbs: [] }, ctx.state.patient, constraints());
    if (shown.points.length || shown.shiatsu.length) p.appendChild(mapBlock("series", shown.points, shown.shiatsu, true, "מפגש " + shown.n + " על הדמות: " + shown.focus_he, warnedIds(shownIssues)));
    function renumber() { plan.series.sessions.forEach(function (x, i) { x.n = i + 1; }); plan.series.count = plan.series.sessions.length; plan.series.custom = true; }
    var list = el("ol", { class: "sessions" });
    plan.series.sessions.forEach(function (s, k) {
      // the session's own points through the same safety rules (they can differ from the chosen ones)
      var own = T.checkSafety({ points: s.points.map(function (id) { return { id: id, moxa: false }; }),
                                shiatsu: s.shiatsu.map(function (id) { return { id: id }; }), herbs: [] }, ctx.state.patient, constraints())
        .filter(function (i) { return i.sev !== "info"; });
      function edited() { plan.series.edited = true; plan.dirty = true; }
      function chips(ids, kind) {
        return el("span", { class: "chips" }, ids.map(function (id) {
          var sev = sevOf(own, id);
          return el("span", { class: "chip" + (sev ? " risk-" + sev : ""), title: T.label(id) }, [el("b", { text: id }), " " + I.heOr(tx.points[id].zh),
            el("button", { class: "x", type: "button", "aria-label": "הסרה", text: "×", onclick: function () {
              s[kind].splice(s[kind].indexOf(id), 1); edited(); draw(); } })]);
        }));
      }
      list.appendChild(el("li", { class: "session" }, [
        el("div", { class: "txhead" }, [el("b", { text: "מפגש " + s.n }),
          el("input", { type: "text", class: "note focus", value: s.focus_he, "aria-label": "מוקד המפגש", oninput: function (e) { s.focus_he = e.target.value; edited(); } })]),
        el("div", {}, ["דיקור: ", s.points.length ? chips(s.points, "points") : el("span", { class: "hint", text: "אין" })]),
        el("div", {}, ["שיאצו: ", s.shiatsu.length ? chips(s.shiatsu, "shiatsu") : el("span", { class: "hint", text: "אין" })]),
        own.length ? el("div", { class: "flags" }, own.map(function (i) { return el("div", { class: "flag " + i.sev, title: i.rule, text: i.he }); })) : null,
        el("input", { type: "text", class: "note", placeholder: "הערה למפגש", value: s.note_he, oninput: function (e) { s.note_he = e.target.value; edited(); } }),
        el("div", { class: "row" }, [
          sessionAdd(s, function () { edited(); draw(); }),
          el("button", { class: "mini" + (view === k ? " on" : ""), type: "button", text: view === k ? "מוצג על הדמות" : "הצגה על הדמות",
            onclick: function () { plan.series.view = k; openMaps.series = true; draw(); } }),
          plan.series.sessions.length > 1 ? el("button", { class: "mini ghost", type: "button", text: "מחיקת המפגש", onclick: function () {
            plan.series.sessions.splice(k, 1); renumber(); edited(); plan.series.view = 0; draw(); } }) : null])
      ]));
    });
    p.appendChild(list);
    if (plan.series.sessions.length < 40) p.appendChild(el("div", { class: "row" }, [el("button", { class: "btn ghost", type: "button", text: "הוספת מפגש בסוף הסדרה", onclick: function () {
      var last = plan.series.sessions[plan.series.sessions.length - 1];
      plan.series.sessions.push({ n: 0, kind: "custom", finding: null, regions: [], points: last ? last.points.slice(0, 3) : [], shiatsu: [], focus_he: "", note_he: "" });
      renumber(); plan.series.edited = true; plan.dirty = true; draw();
    } })]));
    return p;
  }

  // A point typed by code into one session of the series (acupuncture, or pressure when allowed).
  function sessionAdd(sess, done) {
    var inp = el("input", { type: "text", class: "note short", list: "dl-series-points", placeholder: "הוספת נקודה (קוד)", "aria-label": "הוספת נקודה למפגש " + sess.n });
    var press = el("input", { type: "checkbox" });
    function go() {
      var v = inp.value.trim().split(" ")[0].toUpperCase();
      if (!tx.points[v]) { inp.setCustomValidity("לא נמצא במאגר"); inp.reportValidity(); return; }
      var kind = press.checked && T.shiatsuAllowed(v) ? "shiatsu" : "points";
      if (sess[kind].indexOf(v) === -1) sess[kind].push(v);
      done();
    }
    inp.addEventListener("input", function () { inp.setCustomValidity(""); });
    inp.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); go(); } });
    if (!document.getElementById("dl-series-points")) document.body.appendChild(el("datalist", { id: "dl-series-points" }, pointsList().map(function (o) { return el("option", { value: o.value, text: o.label }); })));
    return el("span", { class: "row" }, [inp, el("label", { class: "opt" }, [press, "שיאצו"]), el("button", { class: "mini", type: "button", text: "הוספה", onclick: go })]);
  }

  function sevOf(issues, id) {
    var s = issues.filter(function (i) { return i.ids.indexOf(id) !== -1 && i.sev !== "info"; }).map(function (i) { return i.sev; });
    return s.indexOf("red") !== -1 ? "red" : s.indexOf("amber") !== -1 ? "amber" : "";
  }

  // Warnings that concern one point or herb: every safety finding except the reminder that no gram
  // dose is set. They link to the finding's line in the safety check (anchor warn-<index>).
  function warningsFor(issues, id) {
    return issues.filter(function (i) { return i.ids.indexOf(id) !== -1 && !/^DOSE/.test(i.rule); });
  }
  function warnedIds(issues) {
    var out = [];
    issues.forEach(function (i) { if (!/^DOSE/.test(i.rule)) i.ids.forEach(function (id) { if (out.indexOf(id) === -1) out.push(id); }); });
    return out;
  }
  function riskClass(issues, id) {
    return sevOf(issues, id) || (warningsFor(issues, id).length ? "note" : "");
  }
  function sevOfList(issues, items) {
    var s = items.map(function (x) { return sevOf(issues, x.id); });
    return s.indexOf("red") !== -1 ? "red" : s.indexOf("amber") !== -1 ? "amber" : "";
  }
  // Warnings that have no single point or herb (anticoagulants, implanted device, liver or kidney
  // disease, allergy) concern the whole plan; the pop-up of a point or herb lists them apart.
  function generalFor(issues, kind) {
    var re = kind === "herb" ? /ORGAN|ALLERGY/ : /NEEDLING|DEVICE/;
    return issues.filter(function (i) { return !i.ids.length && re.test(i.rule); });
  }
  var SEV_HE = { red: "אדומה", amber: "צהובה", info: "לעיון" };
  // The count on the safety chapter's heading is made from the same list that the chapter shows.
  function safetyShown(issues) {
    return issues.filter(function (i) { return !/^DOSE/.test(i.rule); });
  }
  function safetyBadge(issues) {
    var shown = safetyShown(issues);
    var n = { red: 0, amber: 0, info: 0 };
    shown.forEach(function (i) { n[i.sev]++; });
    var parts = [];
    if (n.red) parts.push(n.red + " אדומות");
    if (n.amber) parts.push(n.amber + " צהובות");
    if (n.info) parts.push(n.info + " לעיון");
    return { badge: parts.length ? parts.join(" · ") : "לא נמצאה התנגשות", sev: n.red ? "red" : n.amber ? "amber" : "" };
  }

  // One safety finding as a line: the same node in the safety chapter and in a point's or herb's pop-up.
  function flagNode(i, issues, anchor) {
    var caution = /^ACUATLAS/.test(i.rule);
    return el("div", { class: caution ? "flag info caution" : "flag " + i.sev, title: i.rule, id: anchor ? "warn-" + issues.indexOf(i) : null }, [
      el("span", { class: "flag-sev", text: SEV_HE[i.sev] + " · " }), i.he,
      caution ? el("div", { class: "src" }, [el("bdi", { class: "en", dir: "ltr", text: i.note })]) : null,
      !caution && i.note ? el("span", { class: "en", text: " · " + I.heOr(i.note) }) : null,
      !caution && i.note && I.he(i.note) ? zh(" " + i.note) : null,
      i.src && !i.pubmed ? el("span", { class: "id", text: " · " + I.books(i.src) + " " }) : null, i.src && !i.pubmed ? srcLink(i.src) : null,
      i.pubmed ? pubmedList(i.pubmed) : null]);
  }

  // The warnings of one point or herb open in a pop-up next to it (user request 2026-12-11), instead
  // of sending the clinician to the safety chapter. The number on the button is the number of lines
  // in the pop-up's first list.
  var pop = null;
  function closePop() {
    if (!pop) return;
    var p = pop; pop = null;
    p.remove();
    if (p._anchor) p._anchor.setAttribute("aria-expanded", "false");
    document.removeEventListener("keydown", popKey, true);
    document.removeEventListener("pointerdown", popOutside, true);
    root.removeEventListener("resize", closePop);
  }
  function popKey(e) { if (e.key === "Escape" && pop) { var a = pop._anchor; closePop(); if (a && a.isConnected) a.focus(); } }
  function popOutside(e) { if (pop && !pop.contains(e.target) && !pop._anchor.contains(e.target)) closePop(); }
  function openPop(btn, id, list, general, issues) {
    closePop();
    var close = el("button", { class: "mini ghost pop-x", type: "button", "aria-label": "סגירה", text: "×", onclick: function () { closePop(); btn.focus(); } });
    pop = el("div", { class: "warn-pop", role: "dialog", "aria-label": "אזהרות: " + T.label(id) }, [
      el("div", { class: "pop-head" }, [el("b", { text: T.label(id) }), el("span", { class: "id", text: " · " + list.length + (list.length > 1 ? " אזהרות" : " אזהרה") }), close]),
      el("div", { class: "flags" }, list.map(function (i) { return flagNode(i, issues, false); })),
      general.length ? el("div", { class: "pop-general" }, [el("div", { class: "hint", text: "בנוסף, אזהרות שחלות על כל התכנית:" }),
        el("div", { class: "flags" }, general.map(function (i) { return flagNode(i, issues, false); }))]) : null,
      el("div", { class: "pop-foot" }, [el("a", { href: "#tx-safety", text: "לכל בדיקת הבטיחות", onclick: function (e) {
        e.preventDefault(); closePop();
        var t = document.getElementById("tx-safety");
        if (t) { root.DOTSFold.reveal(t); t.open = true; t.scrollIntoView({ behavior: "smooth", block: "start" }); }
      } })])]);
    pop._anchor = btn;
    document.body.appendChild(pop);
    var r = btn.getBoundingClientRect();
    var w = Math.min(440, root.innerWidth - 16);
    pop.style.width = w + "px";
    var right = Math.max(8, Math.min(root.innerWidth - r.right, root.innerWidth - w - 8));   // RTL: line up with the button's right edge
    pop.style.right = right + "px";
    var top = r.bottom + 6;
    var h = pop.offsetHeight;
    if (top + h > root.innerHeight - 8 && r.top - h - 6 > 8) top = r.top - h - 6;
    pop.style.top = (top + root.scrollY) + "px";
    btn.setAttribute("aria-expanded", "true");
    document.addEventListener("keydown", popKey, true);
    document.addEventListener("pointerdown", popOutside, true);
    root.addEventListener("resize", closePop);
    close.focus({ preventScroll: true });
  }
  function warnLink(issues, id, kind) {
    var w = warningsFor(issues, id);
    if (!w.length) return null;
    var general = generalFor(issues, kind);
    var btn = el("button", { class: "warnlink " + (sevOf(issues, id) || "note"), type: "button", "aria-haspopup": "dialog", "aria-expanded": "false",
      title: "הצגת האזהרות", text: "⚠ " + (w.length > 1 ? w.length + " אזהרות" : "אזהרה"), onclick: function (e) {
        e.preventDefault(); e.stopPropagation();
        if (pop && pop._anchor === btn) { closePop(); return; }
        openPop(btn, id, w, general, issues);
      } });
    return btn;
  }

  function safetyPanel(issues) {
    var p = el("div", { class: "panel", id: "tx-safety" }, [el("h3", { text: "בדיקת בטיחות" })]);
    var shown = issues.filter(function (i) { return i.sev !== "info" || !/^DOSE|^ACUATLAS/.test(i.rule); });
    var cautions = issues.filter(function (i) { return /^ACUATLAS/.test(i.rule); });
    var doses = issues.filter(function (i) { return /^DOSE/.test(i.rule); });
    var preg = T.pregnancyOf(ctx.state.patient);
    // Missing age, sex, pregnancy status or medications: the check ran on part of the data, so it must
    // not read as a clean bill. The link opens the patient details in the summary to complete them.
    var gaps = root.TCMEngine && root.TCMEngine.missingSafetyData ? root.TCMEngine.missingSafetyData(ctx.state.patient) : [];
    if (gaps.length) {
      var names = gaps.map(function (g) { return root.TCMEngine.GAP_HE[g]; });
      p.appendChild(el("div", { class: "flag amber partial", role: "status" }, [
        el("b", { text: "הבדיקה חלקית: " + (names.length > 1 ? "חסרים " : "חסר ") + names.slice(0, -1).join(", ") + (names.length > 1 ? " ו" : "") + names[names.length - 1] + ". " }),
        gaps.indexOf("pregnancy") !== -1 ? "כל עוד סטטוס ההיריון לא אושר, הבדיקה מתייחסת אליו כהיריון. " : "",
        gaps.indexOf("medications") !== -1 ? "שאלת התרופות לא נענתה, וזה לא אותו דבר כמו 'אין תרופות'. " : "",
        el("a", { href: "#pt-details", text: "להשלמת הפרטים", onclick: function (e) {
          e.preventDefault();
          var t = document.getElementById("pt-details");
          if (t) { t.open = true; t.scrollIntoView({ behavior: "smooth", block: "center" }); var f = t.querySelector("input"); if (f) f.focus({ preventScroll: true }); }
        } })]));
    }
    p.appendChild(el("p", { class: "hint", text: "נבדק מול " + tx.safety.length + " כללי הבטיחות שבמאגר (היריון, שמונה-עשר הניגודים ותשע-עשרה הרתיעות בין צמחים, צמחים רעילים, נקודות אסורות לדיקור או למוקסה), מול רשימת התרופות, מול אזהרות הדיקור של AcuAtlas ומול מאמרים ב-PubMed על הצמחים שבמרשם." +
      (preg === "yes" ? " המטופלת דיווחה על היריון אפשרי." : preg === "unknown" ? " סטטוס ההיריון לא אושר, ולכן כל פריט שאסור או דורש זהירות בהיריון מסומן כמו בהיריון." : "") }));
    if (!shown.length) p.appendChild(el("div", { class: "flag " + (gaps.length ? "amber" : "info"), text: gaps.length
      ? "בנתונים שיש, לא נמצאה התנגשות עם כללי הבטיחות שבמאגר. זה לא אישור: חסרים נתונים."
      : "לא נמצאה התנגשות עם כללי הבטיחות שבמאגר." }));
    shown.forEach(function (i) { p.appendChild(flagNode(i, issues, true)); });
    if (doses.length) p.appendChild(el("div", { class: "flag info", text: "לא נקבע מינון בגרם ל-" + doses.length + " צמחים. המינון הוא החלטה של המטפל, והמערכת לא מציעה אותו." }));
    if (cautions.length) {
      p.appendChild(el("details", {}, [el("summary", { text: "אזהרות דיקור לנקודות שנבחרו (" + cautions.length + ")" })].concat(
        cautions.map(function (i) { return flagNode(i, issues, true); }))));
    }
    return p;
  }

  function pubmedList(pmids) {
    var arts = (tx.evidence && tx.evidence.articles) || {};
    return el("details", { class: "pubmed" }, [el("summary", { text: "המאמרים הרלוונטיים ביותר" })].concat(pmids.map(function (p) {
      var a = arts[p] || ["", "", "", 0];
      return el("div", { class: "src" }, [
        el("a", { href: "https://pubmed.ncbi.nlm.nih.gov/" + p + "/", target: "_blank", rel: "noopener", text: a[0] || "PMID " + p }),
        el("span", { class: "en", text: " · " + [a[2], a[1]].filter(Boolean).join(", ") + (a[3] ? " · סקירה" : "") })]);
    })));
  }

  // A suggestion the clinician approved in the clinic server's approval tab (build_treatment.py marks it `ok`).
  function approvedMark(s) {
    var ok = s === true || !!(s && s.from && s.from.some(function (f) { return f.ok; }));
    return ok ? el("span", { class: "approved", title: "אושר במסך תבניות טיפול וכללים קליניים", text: "✓ מאושר" }) : null;
  }

  function pointRow(s, list, kind, issues) {
    var pt = tx.points[s.id];
    var item = list.filter(function (x) { return x.id === s.id; })[0];
    // In the points list a chosen point is either needled (plan.points) or pressed (plan.shiatsu).
    var pressed = false;
    if (kind === "points") {
      item = plan.points.filter(function (x) { return x.id === s.id; })[0];
      if (!item) { item = plan.shiatsu.filter(function (x) { return x.id === s.id; })[0]; pressed = !!item; }
      list = pressed ? plan.shiatsu : plan.points;
    }
    var pressToggle = kind === "points" && item && T.shiatsuAllowed(s.id) ? el("label", { class: "opt" }, [
      el("input", { type: "checkbox", checked: pressed, onchange: function (e) {
        list.splice(list.indexOf(item), 1);
        if (e.target.checked) plan.shiatsu.push({ id: s.id, note: item.note || "", origin: item.origin });
        else plan.points.push({ id: s.id, technique: "even", moxa: false, note: item.note || "", origin: item.origin });
        touch();
      } }), "לחיצה במקום מחט (שיאצו)"]) : null;
    var sev = riskClass(issues, s.id);
    var from = s.from || [];
    var actions = [].concat.apply([], from.map(function (f) { return f.actions; }));
    var finds = [].concat.apply([], from.map(function (f) { return f.findings; }));
    var why = [];
    if (actions.length) why.push(el("div", {}, ["פעולה (AcuAtlas): ", el("bdi", { class: "en", dir: "ltr", text: actions.filter(function (x, i) { return actions.indexOf(x) === i; }).join("; ") })]));
    if (finds.length) why.push(el("div", {}, ["ממצאי התבנית בהתוויות: " + findingNames(finds.filter(function (x, i) { return finds.indexOf(x) === i; }))]));
    if (s.patient && s.patient.length) {
      var seenQ = {};
      var quotes = s.patient.filter(function (h) { var k = h.src + h.ev; if (seenQ[k]) return false; seenQ[k] = true; return true; })
        .map(function (h) { return quote(h.ev.replace(/^[;\s]+/, ""), h.src === "WS-ZJDC" ? pt.zjdc || "WS-ZJDC" : "ACUATLAS", h.src === "WS-ZJDC" ? "ג'ן ג'יו דא צ'נג" : "AcuAtlas"); });
      why.push(el("div", {}, [el("b", { text: "ממצאי המטופל בהתוויות: " }), findingNames(s.patient)]));
      why.push(el("div", { class: "quote" }, quotes));
    }
    var row = el("li", { class: "txrow" + (item ? " on" : "") + (sev ? " risk-" + sev : "") });
    row.appendChild(el("div", { class: "txhead" }, [
      el("label", { class: "txname" }, [
        el("input", { type: "checkbox", checked: !!item, onchange: function (e) {
          if (e.target.checked) list.push(kind === "points" ? { id: s.id, technique: "even", moxa: false, note: "", origin: s.from ? "suggested" : "added" } : { id: s.id, note: "", origin: s.from ? "suggested" : "added" });
          else list.splice(list.indexOf(item), 1);
          touch();
        } }),
        " ", el("b", { text: s.id }), " ", I.heOr(pt.zh) + " ", zh(pt.zh + " " + pt.py), " ", el("span", { class: "en", text: pt.en })
      ]),
      el("span", { class: "row" }, [
        warnLink(issues, s.id, "point"), approvedMark(s),
        s.score !== undefined ? el("span", { class: "id", text: "ציון " + s.score.toFixed(1) }) : el("span", { class: "id", text: "נוספה ידנית" }),
        s.from ? decisionButtons(kind === "points" ? "point" : "shiatsu", s.id) : null])
    ]));
    if (item && kind === "points" && !pressed) {
      row.appendChild(el("div", { class: "row" }, [
        pressToggle,
        el("select", { "aria-label": "טכניקה", onchange: function (e) { item.technique = e.target.value; touch(); } },
          Object.keys(TECH).map(function (k) { return el("option", { value: k, text: TECH[k], selected: item.technique === k }); })),
        el("label", { class: "opt" }, [el("input", { type: "checkbox", checked: item.moxa, onchange: function (e) { item.moxa = e.target.checked; touch(); } }), "מוקסה"]),
        el("input", { type: "text", class: "note", placeholder: "הערה (צד, עומק, זמן השארה)", value: item.note, oninput: function (e) { item.note = e.target.value; plan.dirty = true; } })
      ]));
    } else if (item) {
      row.appendChild(el("div", { class: "row" }, [
        pressToggle,
        el("input", { type: "text", class: "note", placeholder: "הערה (לחץ, משך, תרגול בבית)", value: item.note, oninput: function (e) { item.note = e.target.value; plan.dirty = true; } })
      ]));
    }
    if (!item) {
      if (why.length) row.appendChild(el("details", {}, [el("summary", { text: "למה הוצעה" }), el("div", { class: "why" }, why)]));
      return row;
    }
    if (why.length) row.appendChild(el("div", { class: "why" }, why));
    row.appendChild(el("details", {}, [el("summary", { text: "מיקום והתוויות" }),
      el("div", { class: "src" }, [pt.loc]), el("div", { class: "src" }, [pt.ind]),
      pt.needle && kind === "points" && !pressed ? el("div", { class: "src" }, [pt.needle]) : null,
      el("div", { class: "hint" }, [pt.src + " ", srcLink(pt.src), pt.zjdc ? " · " + I.books(pt.zjdc) + " " : null, pt.zjdc ? srcLink(pt.zjdc) : null])]));
    return row;
  }

  function addBox(placeholder, options, onAdd) {
    var listId = "dl-" + placeholder.length + "-" + options.length;
    var inp = el("input", { type: "text", list: listId, placeholder: placeholder, class: "note" });
    var dl = el("datalist", { id: listId }, options.map(function (o) { return el("option", { value: o.value, text: o.label }); }));
    function go() {
      var v = inp.value.trim().split(" ")[0].toUpperCase();
      var hit = options.filter(function (o) { return o.value.toUpperCase() === v || o.label.indexOf(inp.value.trim()) !== -1 && inp.value.trim(); })[0];
      if (hit) { onAdd(hit.value); } else { inp.setCustomValidity("לא נמצא במאגר"); inp.reportValidity(); }
    }
    inp.addEventListener("input", function () { inp.setCustomValidity(""); });
    inp.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); go(); } });
    return el("div", { class: "row" }, [inp, dl, el("button", { class: "btn ghost", type: "button", text: "הוספה", onclick: go })]);
  }

  var pointOptions = null, herbOptions = null;
  function pointsList() {
    if (!pointOptions) pointOptions = Object.keys(tx.points).map(function (id) { return { value: id, label: id + " " + I.heOr(tx.points[id].zh) + " " + tx.points[id].zh + " " + tx.points[id].py }; });
    return pointOptions;
  }
  function herbsList() {
    if (!herbOptions) herbOptions = Object.keys(tx.herbs).map(function (id) { return { value: id, label: I.heOr(tx.herbs[id].zh) + " " + tx.herbs[id].zh + " " + tx.herbs[id].py }; });
    return herbOptions;
  }

  // Chosen points first, with their reasons; the other suggestions in a closed list below.
  function splitList(panel, suggestions, list, kind, issues) {
    var chosen = el("ul", { class: "txlist" });
    var rest = el("ul", { class: "txlist" });
    var bySugg = {};
    suggestions.forEach(function (s) { bySugg[s.id] = s; });
    list.forEach(function (x) { chosen.appendChild(pointRow(bySugg[x.id] || { id: x.id }, list, kind, issues)); });
    var others = suggestions.filter(function (s) { return !list.some(function (x) { return x.id === s.id; }); });
    others.forEach(function (s) { rest.appendChild(pointRow(s, list, kind, issues)); });
    panel.appendChild(chosen);
    if (others.length) panel.appendChild(el("details", {}, [el("summary", { text: "הצעות נוספות (" + others.length + ")" }), rest]));
  }

  function pointsPanel(issues) {
    var p = el("div", { class: "panel" }, [el("h3", { text: "נקודות (" + plan.points.length + " לדיקור" + (plan.shiatsu.length ? ", " + plan.shiatsu.length + " ללחיצה" : "") + ")" }),
      el("p", { class: "hint", text: "הצעות לפי פעולות הנקודה ב-AcuAtlas שמטפלות באותו איבר ובאותה הפרעה, ולפי ההתוויות ב-AcuAtlas ובג'ן ג'יו דא צ'נג (针灸大成, 1601) שתואמות את ממצאי התבנית והמטופל." })]);
    if (!plan.sugg.points.length) p.appendChild(el("p", { class: "empty", text: "אין הצעות נקודות לתבנית הזו במאגר." }));
    p.appendChild(el("p", { class: "hint", text: "בכל נקודה שנבחרה אפשר לסמן 'לחיצה במקום מחט'. נקודות סביב העין, הפטמה והטבור אינן לחיצה. כללי ההיריון חלים גם על לחיצה." }));
    splitList(p, plan.sugg.points, plan.points.concat(plan.shiatsu), "points", issues);
    p.appendChild(addBox("הוספת נקודה לפי קוד (למשל LR3)", pointsList(), function (id) {
      if (!plan.points.some(function (x) { return x.id === id; })) plan.points.push({ id: id, technique: "even", moxa: false, note: "", origin: "added" });
      touch();
    }));
    return p;
  }

  function shiatsuPanel(issues) {
    var p = el("div", { class: "panel" }, [el("h3", { text: "נקודות לשיאצו (" + plan.shiatsu.length + " נבחרו)" }),
      el("p", { class: "hint", text: "אותן הצעות כמו בדיקור, בלי נקודות סביב העין, הפטמה והטבור. כללי ההיריון חלים גם על לחיצה." })]);
    splitList(p, plan.sugg.points.filter(function (s) { return T.shiatsuAllowed(s.id); }), plan.shiatsu, "shiatsu", issues);
    p.appendChild(addBox("הוספת נקודה לשיאצו", pointsList(), function (id) {
      if (!plan.shiatsu.some(function (x) { return x.id === id; })) plan.shiatsu.push({ id: id, note: "", origin: "added" });
      touch();
    }));
    return p;
  }

  function herbsPanel(issues) {
    var p = el("div", { class: "panel" }, [el("h3", { text: "מרשם צמחים" }),
      el("p", { class: "hint", text: "מרשמי הבסיס הם משאנג האן לון (傷寒論), מג'ין גוויי יאו לואה (金匱要略) ומיי פאנג ג'י ג'יה (醫方集解, 1682), 469 מרשמים במאגר. בתעתיק של יי פאנג ג'י ג'יה רשימות רכיבים רבות קטועות, ולכן ההרכב שמוצג עלול להיות חלקי; השוו למקור. המינון המקורי מוצג לעיון; המינון בגרם נקבע על ידך." })]);
    var fr = el("div", { class: "checks" });
    var patient = ctx.state.patient;
    function formulaOption(id, s) {
      var f = tx.formulas[id];
      var risky = T.formulaPregnancyHerbs(patient, id);
      return el("label", { class: "opt" + (risky.length ? " risky" : "") }, [
        el("input", { type: "radio", name: "tx-formula", checked: plan.formula_id === id, onchange: function (e) {
          if (risky.length) return askOverride(e.target, id, risky);
          plan.formula_override = null;
          T.setFormula(plan, id); touch();
        } }),
        I.heOr(f.zh) + " ", zh(f.zh + " " + f.py), s ? el("span", { class: "id", text: " · " + s.score.toFixed(1) }) : null, approvedMark(s),
        risky.length ? el("span", { class: "risk-tag", text: " · מכיל צמח אסור בהיריון: " + risky.map(T.label).join(", ") }) : null
      ]);
    }
    // A formula with an herb that is contraindicated in pregnancy (reported or unconfirmed) is never
    // picked by default and sits at the end of the list; choosing it asks for a reason that is saved.
    function askOverride(input, id, risky) {
      input.checked = false;
      var old = fr.querySelector(".override");
      if (old) old.remove();
      var reason = el("input", { type: "text", class: "override-reason", placeholder: "סיבה (נשמרת בתכנית)", "aria-label": "סיבה לבחירת המרשם" });
      var ok = el("button", { class: "btn", type: "button", text: "בחירה בכל זאת", disabled: "" });
      var cancel = el("button", { class: "btn no", type: "button", text: "ביטול" });
      reason.addEventListener("input", function () { if (reason.value.trim()) ok.removeAttribute("disabled"); else ok.setAttribute("disabled", ""); });
      ok.addEventListener("click", function () {
        plan.formula_override = { formula_id: id, herbs: risky.slice(), reason_he: reason.value.trim(), at: new Date().toISOString() };
        T.setFormula(plan, id); touch();
      });
      cancel.addEventListener("click", function () { box.remove(); });
      var box = el("div", { class: "flag red override", role: "alertdialog" }, [
        el("b", { text: "המרשם מכיל צמח אסור בהיריון לפי המקור (" + risky.map(T.label).join(", ") + ")." }),
        " " + (T.pregnancyOf(patient) === "yes" ? "המטופלת דיווחה על היריון אפשרי." : "סטטוס ההיריון לא אושר, ולכן הוא נבדק כמו היריון.") + " כדי לבחור בו בכל זאת, כתבו סיבה.",
        el("div", { class: "row" }, [reason, ok, cancel])]);
      input.closest("label").after(box);
      reason.focus();
    }
    var ordered = plan.sugg.formulas.filter(function (s) { return !T.formulaPregnancyHerbs(patient, s.id).length; })
      .concat(plan.sugg.formulas.filter(function (s) { return T.formulaPregnancyHerbs(patient, s.id).length; }));
    ordered.forEach(function (s) { fr.appendChild(formulaOption(s.id, s)); });
    if (plan.formula_id && !plan.sugg.formulas.some(function (s) { return s.id === plan.formula_id; })) fr.appendChild(formulaOption(plan.formula_id));
    fr.appendChild(el("label", { class: "opt" }, [el("input", { type: "radio", name: "tx-formula", checked: !plan.formula_id, onchange: function () { plan.formula_override = null; T.setFormula(plan, null); touch(); } }), "בלי מרשם בסיס"]));
    if (plan.formula_override && plan.formula_override.formula_id === plan.formula_id) {
      fr.appendChild(el("div", { class: "flag amber" }, ["נבחר למרות צמח אסור בהיריון. הסיבה שנרשמה: ", el("bdi", { text: plan.formula_override.reason_he })]));
    }
    p.appendChild(fr);
    if (!plan.sugg.formulas.length) p.appendChild(el("p", { class: "empty", text: "אין במאגר מרשם קלאסי לתבנית הזו (המאגר כולל את שאנג האן לון, ג'ין גוויי יאו לואה ויי פאנג ג'י ג'יה). אפשר לכתוב מרשם בסיס חופשי למטה, או לבנות מרשם מהצמחים המוצעים." }));
    // A base formula the knowledge base does not hold (5.4), typed by the clinician and saved with the plan.
    if (!plan.formula_id) {
      p.appendChild(el("label", { class: "field" }, ["מרשם בסיס חופשי (לא מהמאגר)",
        el("input", { type: "text", class: "note", value: plan.free_formula_he || "", placeholder: "למשל: 天麻钩藤饮 טיאן מא גואו טנג יין, לפי שיקולך",
          oninput: function (e) { plan.free_formula_he = e.target.value; plan.dirty = true; } })]));
      if (plan.free_formula_he) p.appendChild(el("p", { class: "hint", text: "מרשם שלא מהמאגר לא נבדק מול כללי הבטיחות. הוסיפו את הצמחים שלו לטבלה כדי שייבדקו." }));
    }

    var sel = plan.sugg.formulas.filter(function (s) { return s.id === plan.formula_id; })[0];
    if (plan.formula_id) {
      var f = tx.formulas[plan.formula_id];
      var why = [];
      if (sel) {
        var carrying = [].concat.apply([], sel.from.map(function (x) { return x.herbs; }));
        var finds = [].concat.apply([], sel.from.map(function (x) { return x.findings; }));
        if (carrying.length) why.push(el("div", {}, ["צמחים במרשם שפעולתם תואמת את עקרון הטיפול: " + carrying.filter(function (x, i) { return carrying.indexOf(x) === i; }).map(T.label).join(", ")]));
        var inds = sel.from.filter(function (x) { return x.ind; }), cats = sel.from.filter(function (x) { return x.cat; });
        if (inds.length) why.push(el("div", { class: "quote" }, ["ההתוויה בספר תואמת את התבנית: ", quote(inds[0].ind.ev, "WS-YFJJ", I.books(inds[0].ind.c))]));
        if (cats.length) why.push(el("div", {}, ["קבוצת המרשמים בספר מתאימה לעקרון הטיפול: " + I.books(cats[0].cat)]));
        if (finds.length) why.push(el("div", {}, ["ממצאי התבנית בסעיפים: " + findingNames(finds.filter(function (x, i) { return finds.indexOf(x) === i; }))]));
        if (sel.patient && sel.patient.length) {
          why.push(el("div", {}, ["ממצאי המטופל בסעיפים: " + findingNames(sel.patient)]));
          why.push(el("div", { class: "quote" }, sel.patient.map(function (h) { return quote(h.ev, /^金匱/.test(h.c) ? "WS-JINGUI" : /^醫方集解/.test(h.c) ? "WS-YFJJ" : "GUT-SHANGHAN", I.books(h.c)); })));
        }
      }
      p.appendChild(el("div", { class: "why" }, why.concat([el("div", { class: "hint" }, ["הרכב: " + I.books(f.src) + " ", srcLink(f.src, f.anchor || f.zh),
        f.ind_src ? " · התוויה: " + I.books(f.ind_src) : null]), sel ? decisionButtons("formula", plan.formula_id) : null])));
    }

    var table = el("table", { class: "herbs" }, [el("thead", {}, [el("tr", {}, ["צמח", "מינון מקורי", "גרם", "הערה", ""].map(function (h) { return el("th", { text: h }); }))])]);
    var tb = el("tbody");
    plan.herbs.forEach(function (h) {
      var herb = tx.herbs[h.id] || { zh: h.id, py: "" };
      var sev = riskClass(issues, h.id);
      tb.appendChild(el("tr", { class: sev ? "risk-" + sev : "" }, [
        el("td", {}, [el("b", { text: I.heOr(herb.zh) }), " ", zh(herb.zh + " " + herb.py), " ", kindTag(h.id), warnLink(issues, h.id, "herb")]),
        el("td", {}, h.dose_original ? [I.heOr(h.dose_original), " ", zh(h.dose_original)] : []),
        el("td", {}, [el("input", { type: "number", min: "0", step: "0.5", inputmode: "decimal", class: "gram", "aria-label": "גרם " + herb.zh, value: h.dose_g,
          oninput: function (e) { h.dose_g = e.target.value === "" ? "" : Number(e.target.value); plan.dirty = true; },
          onchange: function () { touch(); } })]),
        el("td", {}, [el("input", { type: "text", class: "note", value: h.note, oninput: function (e) { h.note = e.target.value; plan.dirty = true; } })]),
        el("td", {}, [el("button", { class: "mini", type: "button", text: "הסרה", onclick: function () { plan.herbs.splice(plan.herbs.indexOf(h), 1); touch(); } })])
      ]));
    });
    table.appendChild(tb);
    if (plan.herbs.length) p.appendChild(el("div", { class: "scroll" }, [table]));
    if (plan.herbs.length) p.appendChild(rxBox(issues));

    if (plan.sugg.herbs.length) {
      // Protected species, minerals and animal products are hidden unless asked for (1.7).
      var hidden = plan.sugg.herbs.filter(function (s) { return herbKind(s.id); });
      var shownHerbs = showAllHerbs ? plan.sugg.herbs : plan.sugg.herbs.filter(function (s) { return !herbKind(s.id); });
      var det = el("details", { open: "" }, [el("summary", { text: "צמחים בודדים שפעולתם בבן צאו ביי יאו (本草備要) תואמת את עקרון הטיפול (" + shownHerbs.length + ")" })]);
      if (hidden.length) det.appendChild(el("label", { class: "opt" }, [el("input", { type: "checkbox", checked: showAllHerbs, onchange: function (e) { showAllHerbs = e.target.checked; draw(); } }),
        "הצגה גם של " + hidden.length + " מינים מוגנים, מינרלים ומוצרים מן החי"]));
      det.appendChild(el("ul", { class: "ev" }, shownHerbs.map(function (s) {
        var herb = tx.herbs[s.id];
        var acts = [].concat.apply([], s.from.map(function (x) { return x.actions; }));
        var inPlan = plan.herbs.some(function (h) { return h.id === s.id; });
        return el("li", {}, [el("b", { text: I.heOr(herb.zh) }), " ", zh(herb.zh + " " + herb.py), " ", kindTag(s.id), approvedMark(s),
          quote(acts.join("，"), herb.src, I.books(herb.src).replace(/ \(.*$/, ""), acts),
          " ",
          inPlan ? el("span", { class: "id", text: "במרשם" }) : el("button", { class: "mini", type: "button", text: "הוספה למרשם", onclick: function () {
            plan.herbs.push({ id: s.id, dose_original: "", dose_g: "", note: "", origin: "added" });
            touch();
          } }),
          " ", decisionButtons("herb", s.id)]);
      })));
      p.appendChild(det);
    }
    p.appendChild(addBox("הוספת צמח (שם בעברית, סינית או פיניין)", herbsList(), function (id) {
      if (!plan.herbs.some(function (h) { return h.id === id; })) plan.herbs.push({ id: id, dose_original: "", dose_g: "", note: "", origin: "added" });
      touch();
    }));
    return p;
  }

  // "protected" (an endangered or legally protected animal), "mineral" or "animal", from the Bencao
  // Beiyao section (金石水土部, 禽獸部, 鱗介魚蟲部, 人部) or, for herbs from the Shanghan/Jingui formulas
  // that have no section, from the lists below. Null for plants.
  var PROTECTED = /^(虎骨|犀角|羚羊角|麝香|熊膽|象皮|穿山甲|龜板|蛤蚧|玳瑁|海馬)$/;
  var ANIMAL_NO_SECTION = /^(水蛭|虻蟲|文蛤|雞子黃|雞子|豬膚|豬膽汁|蠐螬|䗪蟲|蜘蛛)$/;
  var MINERAL_NO_SECTION = /^(鉛丹)$/;
  var showAllHerbs = false;
  function herbKind(id) {
    var h = tx.herbs[id];
    if (!h) return null;
    if (PROTECTED.test(h.zh)) return "protected";
    if (/金石水土部/.test(h.src || "") || MINERAL_NO_SECTION.test(h.zh)) return "mineral";
    if (/禽獸部|鱗介魚蟲部|人部/.test(h.src || "") || ANIMAL_NO_SECTION.test(h.zh)) return "animal";
    return null;
  }
  function kindTag(id) {
    var k = herbKind(id);
    if (!k) return null;
    return el("span", { class: "kind-tag " + k, text: k === "protected" ? "מין מוגן" : k === "mineral" ? "מינרל" : "מן החי" });
  }


  // ---- the prescription as a printed page / PDF (user request 2026-12-11) ----
  // A formal page with the DOTS mark: clinic details (kept in this browser), the patient's name (typed
  // here or taken from the open record, never saved in the plan), the herbs with grams, how to take
  // them, and a signature line. It opens the browser's print dialog, where "Save as PDF" makes the file.
  var RX_CLINIC = "dots-rx-clinic";
  var LOGO = '<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="none" stroke="currentColor" stroke-width="1.2" opacity=".55"/><path d="M24 6c-5 6-5 12 0 18s5 12 0 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="24" cy="15" r="2.2" fill="currentColor"/><circle cx="24" cy="33" r="2.2" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M14 30c3-1 5-3 6-6M34 18c-3 1-5 3-6 6" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" opacity=".7"/></svg>';
  function clinicInfo() {
    try { return JSON.parse(root.localStorage.getItem(RX_CLINIC) || "{}") || {}; } catch (e) { return {}; }
  }
  function esc(t) { return String(t === null || t === undefined ? "" : t).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function gramsOk(h) { return h.dose_g !== "" && h.dose_g !== null && h.dose_g !== undefined && Number(h.dose_g) > 0; }

  function rxBox(issues) {
    plan.rx = plan.rx || { instructions_he: "", days: "" };
    var info = clinicInfo();
    var missing = plan.herbs.filter(function (h) { return !gramsOk(h); });
    var reds = issues.filter(function (i) { return i.sev === "red"; });
    var ident = root.TCMRecords && root.TCMRecords.identity ? root.TCMRecords.identity() : null;
    var patientName = el("input", { type: "text", class: "note", value: ident && ident.name || "", placeholder: "שם המטופל (לא נשמר בתכנית)", "aria-label": "שם המטופל" });
    var clinicFields = [["clinic", "שם הקליניקה"], ["clinician", "שם המטפל"], ["license", "מספר רישיון / חברות באגודה"], ["address", "כתובת"], ["phone", "טלפון"]].map(function (f) {
      return el("label", { class: "field" }, [f[1], el("input", { type: "text", class: "note", value: info[f[0]] || "", oninput: function (e) {
        var cur = clinicInfo(); cur[f[0]] = e.target.value.trim();
        try { root.localStorage.setItem(RX_CLINIC, JSON.stringify(cur)); } catch (x) { /* storage off */ }
      } })]);
    });
    var msg = el("span", { class: "hint", role: "status" });
    var btn = el("button", { class: "btn", type: "button", text: "הפקת מרשם (PDF)", onclick: function () {
      if (missing.length) return;
      if (reds.length && !root.confirm("יש " + reds.length + " התראות בטיחות אדומות בתכנית. להפיק את המרשם בכל זאת?")) return;
      printRx(patientName.value.trim());
      msg.textContent = "נפתח חלון ההדפסה. לשמירה כקובץ בחרו 'שמירה כ-PDF' (Save as PDF) כיעד.";
    } });
    if (missing.length) btn.setAttribute("disabled", "");
    return el("div", { class: "rx-box" }, [
      el("h4", { text: "מרשם להדפסה" }),
      el("div", { class: "row" }, [
        el("label", { class: "field", style: "flex:2;min-width:14em" }, ["הוראות נטילה", el("input", { type: "text", class: "note", value: plan.rx.instructions_he,
          placeholder: "למשל: לבשל במים 30 דקות, לשתות פעמיים ביום אחרי האוכל", oninput: function (e) { plan.rx.instructions_he = e.target.value; plan.dirty = true; } })]),
        el("label", { class: "field" }, ["מספר מנות (ימים)", el("input", { type: "number", min: "1", max: "90", style: "width:6em", value: plan.rx.days,
          oninput: function (e) { plan.rx.days = e.target.value; plan.dirty = true; } })])]),
      el("label", { class: "field" }, ["שם המטופל על המרשם", patientName]),
      el("details", { class: "rx-clinic" }, [el("summary", { text: "פרטי הקליניקה על המרשם" + (info.clinic || info.clinician ? ": " + [info.clinic, info.clinician].filter(Boolean).join(", ") : " (עוד לא מולאו)") }),
        el("div", { class: "rx-grid" }, clinicFields), el("p", { class: "hint", text: "נשמרים בדפדפן הזה בלבד." })]),
      el("div", { class: "row" }, [btn, missing.length ? el("span", { class: "flag amber", text: "חסר משקל בגרם ל-" + missing.length + " צמחים: " + missing.map(function (h) { return T.label(h.id); }).join(", ") }) : msg])
    ]);
  }

  function rxHtml(patientName) {
    var info = clinicInfo();
    var today = new Date();
    var date = today.toLocaleDateString("he-IL");
    var vid = root.TCMInterviewUI && root.TCMInterviewUI.visitId ? root.TCMInterviewUI.visitId() : "";
    var days = Number(plan.rx.days) || 0;
    var total = 0;
    var rows = plan.herbs.map(function (h, i) {
      var herb = tx.herbs[h.id] || { zh: h.id, py: "" };
      var g = Number(h.dose_g) || 0;
      total += g;
      return "<tr><td class=n>" + (i + 1) + "</td><td><b>" + esc(I.heOr(herb.zh)) + "</b></td><td class=zh lang=zh>" + esc(herb.zh) + "</td><td class=py lang=en>" + esc(herb.py) +
        "</td><td class=g>" + esc(g) + "</td>" + (days ? "<td class=g>" + esc(Math.round(g * days * 10) / 10) + "</td>" : "") + "<td>" + esc(h.note) + "</td></tr>";
    }).join("");
    var f = plan.formula_id ? tx.formulas[plan.formula_id] : null;
    var base = f ? esc(I.heOr(f.zh)) + " <span class=zh lang=zh>" + esc(f.zh) + "</span> <span class=py>" + esc(f.py) + "</span>" : plan.free_formula_he ? esc(plan.free_formula_he) : "";
    var who = [info.clinician, info.license ? "רישיון " + info.license : ""].filter(Boolean).join(" · ");
    var contact = [info.address, info.phone].filter(Boolean).join(" · ");
    var title = "מרשם " + (vid ? vid + " " : "") + today.toISOString().slice(0, 10);
    return '<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8"><title>' + esc(title) + '</title>' +
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Heebo:wght@300;400;500;700&display=swap">' +
      '<style>@page{size:A4;margin:16mm 15mm}*{box-sizing:border-box}body{margin:0;font-family:Heebo,"Segoe UI",Arial,sans-serif;color:#2a2619;font-size:11.5pt;line-height:1.5}' +
      'header{display:flex;align-items:center;gap:14px;border-bottom:2px solid #4f6b3a;padding-bottom:10px}header svg{width:54px;height:54px;color:#4f6b3a;flex:none}' +
      '.brand{font-weight:300;font-size:22pt;letter-spacing:.04em;line-height:1}.brand small{display:block;font-size:9pt;letter-spacing:0;color:#6b6352;margin-top:4px}' +
      '.clinic{margin-inline-start:auto;text-align:left;font-size:10pt;color:#2a2619}.clinic b{font-size:12pt;font-weight:500}' +
      'h1{font-weight:400;font-size:17pt;margin:18px 0 6px;color:#4f6b3a}.meta{display:flex;flex-wrap:wrap;gap:6px 28px;font-size:10.5pt;margin-bottom:12px}.meta b{font-weight:500}' +
      '.base{margin:6px 0 10px;font-size:11.5pt}table{width:100%;border-collapse:collapse;font-size:10.5pt}th{background:#e6ebd9;font-weight:500;text-align:right;padding:6px 8px;border-bottom:1px solid #4f6b3a}' +
      'td{padding:5px 8px;border-bottom:1px solid #ddd5c4;vertical-align:top}td.n{color:#6b6352;width:2em}td.g{text-align:left;font-variant-numeric:tabular-nums;white-space:nowrap}' +
      '.zh{font-family:"Noto Serif SC","Songti SC",serif}.py{direction:ltr;unicode-bidi:isolate;color:#6b6352;font-size:9.5pt}tfoot td{font-weight:500;border-top:1px solid #4f6b3a;border-bottom:0}' +
      '.instr{margin-top:14px;padding:10px 12px;border:1px solid #ddd5c4;border-radius:8px}.instr b{font-weight:500}' +
      '.sign{display:flex;justify-content:space-between;gap:30px;margin-top:40px}.sign div{flex:1;border-top:1px solid #2a2619;padding-top:4px;font-size:9.5pt;color:#6b6352}' +
      'footer{margin-top:26px;font-size:8.5pt;color:#6b6352;border-top:1px solid #ddd5c4;padding-top:6px}</style></head><body>' +
      '<header>' + LOGO + '<div class=brand>DOTS<small>יועץ קליני לרפואה סינית</small></div>' +
      '<div class=clinic>' + (info.clinic ? "<b>" + esc(info.clinic) + "</b><br>" : "") + (who ? esc(who) + "<br>" : "") + esc(contact) + '</div></header>' +
      '<h1>מרשם צמחי מרפא</h1>' +
      '<div class=meta><span><b>תאריך:</b> ' + esc(date) + '</span>' + (patientName ? '<span><b>שם המטופל:</b> ' + esc(patientName) + '</span>' : '<span><b>שם המטופל:</b> ____________________</span>') +
      (vid ? '<span><b>מספר ביקור:</b> <bdi>' + esc(vid) + '</bdi></span>' : "") + (days ? '<span><b>מספר מנות:</b> ' + days + '</span>' : "") + '</div>' +
      (base ? '<div class=base><b>מרשם בסיס:</b> ' + base + '</div>' : "") +
      '<table><thead><tr><th></th><th>צמח</th><th>סינית</th><th>פין-יין</th><th>גרם למנה</th>' + (days ? '<th>סה״כ גרם</th>' : "") + '<th>הערה</th></tr></thead><tbody>' + rows + '</tbody>' +
      '<tfoot><tr><td></td><td colspan=3>סה״כ ' + plan.herbs.length + ' צמחים</td><td class=g>' + (Math.round(total * 10) / 10) + '</td>' + (days ? '<td class=g>' + (Math.round(total * days * 10) / 10) + '</td>' : "") + '<td></td></tr></tfoot></table>' +
      (plan.rx.instructions_he ? '<div class=instr><b>הוראות נטילה:</b> ' + esc(plan.rx.instructions_he) + '</div>' : "") +
      '<div class=sign><div>חתימת המטפל</div><div>חותמת</div></div>' +
      '<footer>המרשם נקבע על ידי המטפל. המינונים בגרם הם החלטה של המטפל. יש להתייעץ עם המטפל לפני שילוב עם תרופות, בהיריון או בהנקה.</footer>' +
      '</body></html>';
  }

  function printRx(patientName) {
    var old = document.getElementById("rx-frame");
    if (old) old.remove();
    var fr = el("iframe", { id: "rx-frame", title: "מרשם להדפסה", style: "position:fixed;left:-10000px;top:0;width:210mm;height:297mm;border:0" });
    document.body.appendChild(fr);
    var d = fr.contentWindow.document;
    d.open(); d.write(rxHtml(patientName)); d.close();
    var go = function () { try { fr.contentWindow.focus(); fr.contentWindow.print(); } catch (e) { /* print blocked */ } };
    // wait for the web font, so the page prints in Heebo and not in a fallback
    if (d.fonts && d.fonts.ready) d.fonts.ready.then(function () { setTimeout(go, 50); }); else setTimeout(go, 400);
  }
  api.rxHtml = function (name) { return rxHtml(name); };   // for tests

  function exportPlan(issues) {
    var rep = ctx.report;
    return {
      schema_version: "treatment_plan.v1",
      status: "draft",
      created_at: new Date().toISOString(),
      kb_version: tx.kb_version,
      visit_id: (root.TCMInterviewUI && root.TCMInterviewUI.visitId()) || null,
      patient: rep.patient,
      patterns: plan.patterns.map(function (sid) { return { syndrome_id: sid, name: patternName(sid) }; }),
      principle: {
        methods: plan.methods.map(function (i) { var m = tx.methods[i]; return { who_no: m.no, zh: m.zh, he: I.he(m.zh) || null, en: m.en, source: "WHO-ISTTCM-2022 #" + m.no }; }),
        text_he: plan.principle_he
      },
      acupuncture: plan.points.map(function (p) { return { point_id: p.id, technique: p.technique, moxa: p.moxa, note_he: p.note, origin: p.origin }; }),
      herbal: {
        free_formula_he: !plan.formula_id && plan.free_formula_he ? plan.free_formula_he : null,
        instructions_he: plan.rx && plan.rx.instructions_he || null,
        doses: plan.rx && Number(plan.rx.days) || null,
        base_formula: plan.formula_id ? { formula_id: plan.formula_id, zh: tx.formulas[plan.formula_id].zh, he: I.he(tx.formulas[plan.formula_id].zh) || null, source: tx.formulas[plan.formula_id].src,
          pregnancy_override: plan.formula_override && plan.formula_override.formula_id === plan.formula_id ? plan.formula_override : null } : null,
        herbs: plan.herbs.map(function (h) { return { herb_id: h.id, zh: (tx.herbs[h.id] || {}).zh, he: I.he((tx.herbs[h.id] || {}).zh) || null, dose_original: h.dose_original || null, dose_g: h.dose_g === "" ? null : h.dose_g, note_he: h.note, origin: h.origin }; })
      },
      shiatsu: plan.shiatsu.map(function (p) { return { point_id: p.id, note_he: p.note, origin: p.origin }; }),
      series: plan.series ? { sessions_planned: plan.series.sessions.length, custom: !!plan.series.custom, edited: plan.series.edited, sessions: plan.series.sessions.map(function (x) {
        return { n: x.n, kind: x.kind, focus_he: x.focus_he, focus_finding: x.finding, regions: x.regions, acupuncture: x.points, shiatsu: x.shiatsu, note_he: x.note_he };
      }) } : null,
      followup: { interval: plan.followup.interval, sessions: plan.followup.sessions === "" ? null : Number(plan.followup.sessions), notes_he: plan.followup.notes_he },
      safety_check: issues.map(function (i) { return { severity: i.sev, rule_id: i.rule, entity_ids: i.ids, message_he: i.he, source: i.src || null, pubmed_ids: i.pubmed || [] }; }),
      link_decisions: Object.keys(plan.decisions).map(function (k) {
        var parts = k.split("|");
        return { syndrome_id: parts[0], kind: parts[1], target_id: parts[2], decision: plan.decisions[k] };
      }),
      clinician_note_he: plan.clinician_note
    };
  }

  function planText(doc) {
    var lines = ["תכנית טיפול (טיוטה) · " + doc.created_at.slice(0, 10)];
    lines.push("תבניות: " + doc.patterns.map(function (p) { return p.name; }).join("; "));
    if (doc.principle.methods.length || doc.principle.text_he) lines.push("עקרון טיפול: " + doc.principle.methods.map(function (m) { return I.heOr(m.zh) + " (" + m.zh + ")"; }).join("; ") + (doc.principle.text_he ? " · " + doc.principle.text_he : ""));
    if (doc.acupuncture.length) lines.push("דיקור: " + doc.acupuncture.map(function (p) { return p.point_id + " " + TECH[p.technique] + (p.moxa ? " + מוקסה" : "") + (p.note_he ? " (" + p.note_he + ")" : ""); }).join(", "));
    if (doc.herbal.herbs.length) lines.push("צמחים" + (doc.herbal.base_formula ? " (בסיס " + I.heOr(doc.herbal.base_formula.zh) + " " + doc.herbal.base_formula.zh + ")" : "") + ": " + doc.herbal.herbs.map(function (h) { return I.heOr(h.zh) + " " + h.zh + " " + (h.dose_g === null ? "[מינון לא נקבע]" : h.dose_g + " גרם"); }).join(", "));
    if (doc.shiatsu.length) lines.push("שיאצו: " + doc.shiatsu.map(function (p) { return p.point_id + (p.note_he ? " (" + p.note_he + ")" : ""); }).join(", "));
    if (doc.series) {
      lines.push("סדרה של " + doc.series.sessions_planned + " מפגשים:");
      doc.series.sessions.forEach(function (x) {
        lines.push("  " + x.n + ". " + x.focus_he + " · דיקור: " + (x.acupuncture.join(", ") || "-") + " · שיאצו: " + (x.shiatsu.join(", ") || "-") + (x.note_he ? " · " + x.note_he : ""));
      });
    }
    lines.push("מעקב: " + INTERVAL[doc.followup.interval] + (doc.followup.sessions ? " · " + doc.followup.sessions + " טיפולים" : "") + (doc.followup.notes_he ? " · " + doc.followup.notes_he : ""));
    var risks = doc.safety_check.filter(function (s) { return s.severity !== "info"; });
    if (risks.length) lines.push("בטיחות: " + risks.map(function (s) { return s.message_he; }).join(" | "));
    if (doc.clinician_note_he) lines.push("הערה: " + doc.clinician_note_he);
    return lines.join("\n");
  }

  // Saved plans: {doc, resume} (resume = the interview and the plan as they were, so it opens again);
  // entries from before 2026-12 are the bare doc and can only be downloaded or deleted.
  function loadSaved() {
    var list;
    try { list = JSON.parse(root.localStorage.getItem(STORE) || "[]"); } catch (e) { list = []; }
    return list.map(function (x) { return x && x.schema_version ? { doc: x, resume: null } : x; });
  }
  function writeSaved(list) { root.localStorage.setItem(STORE, JSON.stringify(list.slice(0, 50))); }
  function download(d) {
    var blob = new Blob([JSON.stringify(d, null, 2)], { type: "application/json" });
    var a = el("a", { href: URL.createObjectURL(blob), download: "treatment_plan_" + (d.visit_id ? d.visit_id + "_" : "") + d.created_at.slice(0, 10) + ".json" });
    document.body.appendChild(a); a.click(); a.remove();
  }
  function savedList() {
    var saved = loadSaved();
    var ul = el("ul", { class: "ev saved-plans" });
    saved.forEach(function (entry, i) {
      var d = entry.doc;
      ul.appendChild(el("li", {}, [
        el("span", { text: d.created_at.slice(0, 16).replace("T", " ") + (d.visit_id ? " · " + d.visit_id : "") + " · " + d.patterns.map(function (x) { return x.name; }).join("; ") + " " }),
        el("span", { class: "mini-row" }, [
          entry.resume ? el("button", { class: "mini", type: "button", text: "פתיחה", onclick: function () {
            if (plan && plan.dirty && !root.confirm("התכנית הפתוחה לא נשמרה. לפתוח בכל זאת?")) return;
            root.TCMInterviewUI.openSaved(entry.resume);
          } }) : null,
          el("button", { class: "mini", type: "button", text: "הורדה", onclick: function () { download(d); } }),
          el("button", { class: "mini ghost", type: "button", text: "מחיקה", onclick: function () {
            if (!root.confirm("למחוק את התכנית מהדפדפן הזה?")) return;
            var list = loadSaved(); list.splice(i, 1);
            try { writeSaved(list); } catch (e) { /* storage off */ }
            draw();
          } })
        ])]));
    });
    return { n: saved.length, ul: ul };
  }

  function followupPanel(issues) {
    var p = el("div", { class: "panel" }, [el("h3", { text: "מעקב ושמירה" })]);
    p.appendChild(el("div", { class: "row" }, [
      el("label", { class: "row" }, ["הטיפול הבא: ", el("select", { onchange: function (e) { plan.followup.interval = e.target.value; touch(); } },
        Object.keys(INTERVAL).map(function (k) { return el("option", { value: k, text: INTERVAL[k], selected: plan.followup.interval === k }); }))]),
      el("label", { class: "row" }, ["מספר טיפולים מתוכנן: ", el("input", { type: "number", min: "1", max: "50", style: "width:5em", value: plan.followup.sessions,
        oninput: function (e) { plan.followup.sessions = e.target.value; plan.dirty = true; } })])
    ]));
    p.appendChild(el("label", { class: "field" }, ["מה לבדוק בטיפול הבא",
      el("textarea", { value: plan.followup.notes_he, placeholder: "למשל: שינה, תדירות כאבי הראש, לשון ודופק", oninput: function (e) { plan.followup.notes_he = e.target.value; plan.dirty = true; } })]));
    p.appendChild(el("label", { class: "field" }, ["הערה כללית",
      el("textarea", { value: plan.clinician_note, oninput: function (e) { plan.clinician_note = e.target.value; plan.dirty = true; } })]));

    var reds = issues.filter(function (i) { return i.sev === "red"; });
    var status = el("span", { class: "progress", role: "status", id: "tx-save-status" });
    var out = el("pre", { class: "json", hidden: true });
    function doc() { return exportPlan(T.checkSafety(plan, ctx.state.patient, constraints())); }
    var buttons = el("div", { class: "answers" }, [
      el("button", { class: "btn", type: "button", text: "שמירת התכנית", onclick: function () {
        var d = doc();
        if (reds.length && !root.confirm("יש " + reds.length + " התראות בטיחות אדומות. לשמור בכל זאת?")) return;
        // A record opened from the clinic server (records.js): the plan goes to that record, encrypted.
        if (root.TCMRecords && root.TCMRecords.active()) {
          status.textContent = "שומר בתיק…";
          // the editor's own plan goes with it, so opening the record brings the plan back for editing
          d.editor = {}; Object.keys(plan).forEach(function (k) { if (k !== "sugg") d.editor[k] = plan[k]; });
          d.editor.dirty = false;
          root.TCMRecords.savePlan(d).then(function (msg) { status.textContent = msg; }, function (e) { status.textContent = "השמירה בתיק נכשלה: " + e.message; });
          return;
        }
        var saved = loadSaved();
        plan.dirty = false;
        saved.unshift({ doc: d, resume: root.TCMInterviewUI ? root.TCMInterviewUI.resumable() : null });
        try {
          writeSaved(saved);
          if (root.TCMInterviewUI) root.TCMInterviewUI.clearDraft();
          draw();
          var st = document.querySelector("#tx-save-status");
          if (st) st.textContent = "נשמר בדפדפן הזה בביקור " + (d.visit_id || "") + ". אפשר לפתוח אותו שוב מהרשימה 'תכניות שמורות'.";
        }
        catch (e) { status.textContent = "הדפדפן לא מאפשר שמירה מקומית. הורידו את התכנית כ-JSON."; }
      } }),
      el("button", { class: "btn ghost", type: "button", text: "הורדת JSON", onclick: function () { download(doc()); } }),
      el("button", { class: "btn ghost", type: "button", text: "העתקת סיכום", onclick: function () {
        var text = planText(doc());
        out.hidden = false; out.textContent = text;
        try { root.navigator.clipboard.writeText(text).then(function () { status.textContent = "הסיכום הועתק."; }, function () { status.textContent = "סמנו והעתיקו מהתיבה."; }); }
        catch (e) { status.textContent = "סמנו והעתיקו מהתיבה."; }
      } })
    ]);
    p.appendChild(buttons);
    p.appendChild(status);
    p.appendChild(out);
    var sl = savedList();
    if (sl.n) p.appendChild(el("details", { open: "" }, [el("summary", { text: "תכניות שמורות בדפדפן הזה (" + sl.n + ")" }), sl.ul]));
    var decided = Object.keys(plan.decisions).length;
    if (decided) p.appendChild(el("p", { class: "hint", text: decided + " החלטות על קישורים (אישור או דחייה) נכללות בקובץ ה-JSON, כדי שאפשר יהיה להכניס אותן למאגר." }));
    return p;
  }

  root.TCMTreatmentUI = { render: render, getPlan: function () { return plan; }, reset: function () { plan = null; userPicked = false; },
    // a plan kept in a draft or a saved entry; its suggestions are recomputed on the next render
    restore: function (p) { plan = p; plan.restored = true; plan.sugg = T.suggest(p.patterns, []); userPicked = true; } };
})(typeof window !== "undefined" ? window : this);
