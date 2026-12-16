// UI for the interview prototype: a Hebrew chat for the patient and a worksheet for the clinician.
(function () {
  "use strict";
  var kb = window.TCM_KB;
  var I = window.TCMI18n;
  // patient.html runs the same interview with no clinician view, and sends the answers to the server.
  var PATIENT = window.TCM_MODE === "patient";
  if (I) kb.syndromes.forEach(function (s) { if (!s.he) s.he = I.he(s.zh) || null; });   // draft Hebrew names
  var E = window.TCMEngine.createEngine(kb);
  var state;
  var current = null;     // the question waiting for an answer
  var step = "intake";
  var chat = document.getElementById("chat");
  var clin = document.getElementById("view-clin");

  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "text") n.textContent = attrs[k];
      else if (k === "class") n.className = attrs[k];
      else if (k.slice(0, 2) === "on") n.addEventListener(k.slice(2), attrs[k]);
      else n.setAttribute(k, attrs[k]);
    });
    (function add(list) {
      list.forEach(function (c) { if (Array.isArray(c)) add(c); else if (c) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    })(children || []);
    return n;
  }
  function say(text, cls, meta) {
    var m = el("div", { class: "msg " + (cls || "sys"), text: text });
    if (meta) m.appendChild(el("span", { class: "meta", text: meta }));
    chat.appendChild(m);
    m.scrollIntoView({ block: "nearest" });
    return m;
  }
  function panel(children) {
    var p = el("div", { class: "panel" }, children);
    chat.appendChild(p);
    p.scrollIntoView({ block: "nearest" });
    return p;
  }
  // The findings read from free text. With editable set (the patient's own description), each chip
  // can be removed, so a wrong reading does not stay in the answers (2.5).
  function showUnderstood(findings, editable) {
    if (!findings.length) return;
    var box = el("div", { class: "understood" });
    findings.forEach(function (f) {
      var chip = el("span", { class: "chip" + (f.value ? "" : " neg"), text: E.featById[f.feature].label_he });
      if (editable) {
        chip.appendChild(el("button", { class: "chip-x", type: "button", "aria-label": "הסרה: " + E.featById[f.feature].label_he, text: "×",
          onclick: function () { delete state.answers[f.feature]; chip.remove(); saveDraft(); } }));
      }
      box.appendChild(chip);
    });
    chat.appendChild(box);
  }
  // How long it has been going on, as the patient wrote it ("כבר חודשיים", "מזה 3 שבועות"). Shown to
  // the clinician next to the findings; not scored.
  function duration(text) {
    var m = String(text).match(/(?:כבר|מזה|במשך|בערך|כמעט|לפני)?\s*(?:(?:\d+|כמה|חצי|שלושה|ארבעה|חמישה|שישה|שלוש|ארבע|חמש|שש)\s+(?:ימים|שבועות|חודשים|שנים|יום|שבוע|חודש|שנה)|יומיים|יום|שבועיים|שבוע|חודשיים|חודש|שנתיים|שנה)(?:\s+וחצי)?/);
    return m && /כבר|מזה|במשך|בערך|כמעט|לפני|\d|כמה|יומיים|שבועיים|חודשיים|שנתיים|ימים|שבועות|חודשים|שנים/.test(m[0]) ? m[0].trim() : null;
  }
  // The emergency message, with "101" as a link that dials it on a phone.
  function emergency() {
    var t = kb.safety.emergency_template_he;
    var m = el("div", { class: "msg alert", role: "alert" });
    var i = t.indexOf("101");
    if (i === -1) m.textContent = t;
    else {
      m.appendChild(document.createTextNode(t.slice(0, i)));
      m.appendChild(el("a", { href: "tel:101", class: "tel", text: "101" }));
      m.appendChild(document.createTextNode(t.slice(i + 3)));
    }
    chat.appendChild(m);
    m.scrollIntoView({ block: "nearest" });
    return m;
  }
  function halt() {
    hist = [];
    emergency();
    step = "halted";
    if (PATIENT) return window.TCMPatient.submit(state, { say: say, el: el, panel: panel });
    renderClinician();
  }

  // Questions in the knowledge base are written "את/ה מרגיש/ה". Once the patient's sex is known they
  // are shown in that form (2.7); otherwise the slashes stay, as the only form that fits everyone.
  function gendered(text) {
    var sex = state && state.patient && state.patient.sex;
    if (sex !== "F" && sex !== "M") return text;
    return String(text).replace(/([\u05d0-\u05ea]*)\/([\u05d0-\u05ea]+)/g, function (all, base, suf) {
      if (/את$/.test(base) && suf === "ה") return sex === "M" ? base + "ה" : base;
      if (sex === "M") return base;
      if (suf === "ית" && /ה$/.test(base)) return base.slice(0, -1) + "ית";
      var FINAL = { "ך": "כ", "ם": "מ", "ן": "נ", "ף": "פ", "ץ": "צ" };   // a final letter is no longer final
      return base.replace(/[ךםןףץ]$/, function (c) { return FINAL[c]; }) + suf;
    });
  }
  function locked() { return document.body.classList.contains("locked"); }

  // ---- going back (2.2) ----
  // Each step is entered through enter(): it records the state and how much of the chat existed, so
  // "back" can restore both and show the previous step again.
  var hist = [];
  function enter(fn) {
    hist.push({ snap: JSON.stringify(state), n: chat.children.length, fn: fn });
    fn();
    saveDraft();
  }

  // ---- visit id and draft (6.1, 6.2) ----
  // Every interview gets a random visit id (R-XXXXXXXX, as on the clinic server). Until there is a
  // server, the interview, the tongue and pulse and the plan being edited are kept as a draft in this
  // browser after every step, so a reload offers to continue. The draft is removed when the plan is
  // saved or a new interview starts. (Not encrypted: on a shared computer, finish or discard it.)
  var DRAFT = "dots-draft.v1";
  function newVisitId() {
    var abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", out = "R-";
    var r = new Uint8Array(8);
    (window.crypto || {}).getRandomValues ? crypto.getRandomValues(r) : r.forEach(function (x, i) { r[i] = Math.random() * 256; });
    r.forEach(function (x) { out += abc[x % abc.length]; });
    return out;
  }
  function chatHtml() {
    var c = chat.cloneNode(true);
    Array.prototype.forEach.call(c.querySelectorAll(".panel"), function (x) { x.remove(); });
    return c.innerHTML;
  }
  function saveDraft() {
    if (PATIENT || scenario || recordId || !state || state.restoring) return;
    var p = state.patient || {};
    if (step === "intake" && !p.sex && !p.age) return;
    var tx = window.TCMTreatmentUI && window.TCMTreatmentUI.getPlan();
    var planCopy = null;
    if (tx) { planCopy = {}; Object.keys(tx).forEach(function (k) { if (k !== "sugg") planCopy[k] = tx[k]; }); }
    try {
      localStorage.setItem(DRAFT, JSON.stringify({ saved_at: new Date().toISOString(), step: step, state: state,
        objective: objective, plan: planCopy, chat: chatHtml() }));
    } catch (e) { /* storage off or full: no draft */ }
  }
  function readDraft() { try { return JSON.parse(localStorage.getItem(DRAFT) || "null"); } catch (e) { return null; } }
  function clearDraft() { try { localStorage.removeItem(DRAFT); } catch (e) { /* storage off */ } }
  var STEP_FN = {};   // filled below, once the step functions exist
  function resume(d, toClinician) {
    if (window.TCMTreatmentUI) window.TCMTreatmentUI.reset();
    state = d.state;
    objective = d.objective || { tongue: null, pulse: null };
    scenario = null;
    current = null;
    hist = [];
    chat.innerHTML = d.chat || "";
    Array.prototype.forEach.call(chat.querySelectorAll(".resume-offer"), function (x) { x.remove(); });
    step = d.step;
    if (d.plan && window.TCMTreatmentUI && window.TCMTreatmentUI.restore) window.TCMTreatmentUI.restore(d.plan);
    if (STEP_FN[step] && !toClinician) { enter(STEP_FN[step]); return; }
    showTab("clin");
  }
  function offerResume(d) {
    var when = new Date(d.saved_at);
    var box = el("div", { class: "panel resume-offer", role: "alert" }, [
      el("b", { text: "נמצא ראיון שלא הסתיים" + (d.state && d.state.visit_id ? " (" + d.state.visit_id + ")" : "") + ", מ-" + when.toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" }) + ". להמשיך?" }),
      el("div", { class: "answers" }, [
        el("button", { class: "btn", type: "button", text: "המשך מאותה נקודה", onclick: function () { box.remove(); resume(d); } }),
        el("button", { class: "btn no", type: "button", text: "התחלה מחדש", onclick: function () { box.remove(); clearDraft(); } })
      ])]);
    chat.insertBefore(box, chat.firstChild);
  }
  function back() {
    hist.pop();
    var prev = hist.pop();
    if (!prev) return;
    state = JSON.parse(prev.snap);
    current = null;
    while (chat.children.length > prev.n) chat.removeChild(chat.lastChild);
    enter(prev.fn);
  }
  function backBtn() {
    if (hist.length < 2) return null;
    return el("button", { class: "linkbtn back-link", type: "button", text: "→ חזרה לשאלה הקודמת", onclick: back });
  }

  // ---- progress (2.4) ----
  var STAGES = ["פרטים", "בטיחות", "תרופות", "תיאור חופשי", "שאלות המשך", "סיום"];
  var progressBar = null;
  function stage(i, within) {
    if (!progressBar) {
      progressBar = el("div", { class: "journey", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(STAGES.length - 1) }, [
        el("ol", {}, STAGES.map(function (t) { return el("li", { text: t }); })),
        el("div", { class: "journey-bar" }, [el("i", {})])
      ]);
      chat.parentNode.insertBefore(progressBar, chat);
    }
    progressBar.hidden = i < 0;
    progressBar.setAttribute("aria-valuenow", String(Math.max(0, i)));
    progressBar.setAttribute("aria-valuetext", STAGES[Math.max(0, i)] || "");
    Array.prototype.forEach.call(progressBar.querySelectorAll("li"), function (li, k) {
      li.className = k < i ? "done" : k === i ? "now" : "";
    });
    var frac = Math.min(1, (Math.max(0, i) + (within || 0)) / (STAGES.length - 1));
    progressBar.querySelector(".journey-bar i").style.width = Math.round(frac * 100) + "%";
  }

  // ---- steps ----
  function start() {
    if (window.TCMTreatmentUI) window.TCMTreatmentUI.reset();
    if (recordId) { recordId = null; window.dispatchEvent(new Event("tcm:record-closed")); }
    chat.textContent = "";
    state = E.newState({});
    current = null;
    objective = { tongue: null, pulse: null };
    scenario = null;
    hist = [];
    clearDraft();
    state.visit_id = newVisitId();
    enter(intake);
  }

  function intake() {
    step = "intake";
    stage(0);
    say("שלום, אני העוזר הדיגיטלי של הקליניקה. אשאל כמה שאלות לפני הפגישה, והמטפל יעבור על התשובות. אני לא נותן אבחנה או טיפול.");
    // Age, sex and (where it applies) pregnancy must each get an explicit answer: the safety check
    // depends on them. "Prefer not to say" is an answer; an empty field is not.
    var age = el("input", { type: "number", id: "age", min: "1", max: "120", inputmode: "numeric", style: "width:6em" });
    var ageNo = el("input", { type: "checkbox", id: "age-skip" });
    var sexRow = el("div", { class: "row", role: "radiogroup", "aria-label": "מין" }, [
      el("span", { text: "מין:" }),
      el("label", { class: "opt" }, [el("input", { type: "radio", name: "sex", value: "F", id: "sex-f" }), "אישה"]),
      el("label", { class: "opt" }, [el("input", { type: "radio", name: "sex", value: "M", id: "sex-m" }), "גבר"]),
      el("label", { class: "opt" }, [el("input", { type: "radio", name: "sex", value: "X", id: "sex-x" }), "לא רוצה לציין"])
    ]);
    var pregQ = el("span", {});
    var pregU = el("span", {});
    var preg = el("div", { class: "row", hidden: "" }, [
      pregQ,
      el("label", { class: "opt" }, [el("input", { type: "radio", name: "preg", value: "yes", id: "preg-y" }), "כן"]),
      el("label", { class: "opt" }, [el("input", { type: "radio", name: "preg", value: "no", id: "preg-n" }), "לא"]),
      el("label", { class: "opt" }, [el("input", { type: "radio", name: "preg", value: "unknown", id: "preg-u" }), pregU])
    ]);
    var hint = el("p", { class: "hint", "aria-live": "polite" });
    var go = el("button", { class: "btn", type: "button", text: "המשך", disabled: "" });
    function val(name) { return (document.querySelector("input[name=" + name + "]:checked") || {}).value; }
    function sync() {
      var sex = val("sex");
      var a = Number(age.value);
      if (ageNo.checked) { age.value = ""; age.disabled = true; a = 0; } else age.disabled = false;
      // asked of women, and of anyone who did not state their sex, unless the age rules it out
      preg.hidden = !((sex === "F" || sex === "X") && (!a || (a >= 12 && a <= 55)));
      pregQ.textContent = sex === "F" ? "האם יש אפשרות שאת בהיריון?" : "האם יש אפשרות של היריון?";
      pregU.textContent = sex === "F" ? "לא בטוחה" : "לא בטוח";
      var missing = [];
      if (!(a >= 1 && a <= 120) && !ageNo.checked) missing.push("גיל");
      if (!sex) missing.push("מין");
      if (!preg.hidden && !val("preg")) missing.push("היריון");
      if (missing.length) go.setAttribute("disabled", ""); else go.removeAttribute("disabled");
      hint.textContent = missing.length ? "כדי להמשיך, חסרה תשובה על: " + missing.join(", ") + ". אפשר לבחור 'לא רוצה לציין'." : "";
    }
    [sexRow, preg].forEach(function (r) { r.addEventListener("change", sync); });
    age.addEventListener("input", sync);
    ageNo.addEventListener("change", sync);
    var p = panel([
      el("div", { class: "row" }, [el("label", { for: "age", text: "גיל:" }), age, el("label", { class: "opt" }, [ageNo, "לא רוצה לציין"])]),
      sexRow, preg, hint, go]);
    sync();
    go.addEventListener("click", function () {
      sync();
      if (go.disabled) return;
      var sex = val("sex");
      var pr = preg.hidden ? "na" : val("preg");
      state.patient = { age: ageNo.checked ? null : Number(age.value), sex: sex, pregnancy: pr };
      if (ageNo.checked) state.patient.age_declined = true;
      p.remove();
      say([state.patient.age ? "גיל " + state.patient.age : "גיל: לא רוצה לציין",
           sex === "F" ? "אישה" : sex === "M" ? "גבר" : "מין: לא רוצה לציין",
           pr === "yes" ? "ייתכן היריון" : pr === "no" ? "לא בהיריון" : pr === "unknown" ? "לא בטוח לגבי היריון" : ""].filter(Boolean).join(", "), "pt");
      enter(redFlags);
    });
  }

  function redFlags() {
    step = "redflags";
    stage(1);
    say("לפני שנתחיל: האם אחד מהדברים האלה קורה עכשיו? סמנו כל מה שנכון.");
    var boxes = kb.safety.red_flag_questions.map(function (q) {
      return el("label", { class: "opt" }, [el("input", { type: "checkbox", value: q.id, id: "rf-" + q.id }), q.q_he]);
    });
    var none = el("button", { class: "btn no", type: "button", text: "אין לי אף אחד מאלה" });
    var yes = el("button", { class: "btn", type: "button", text: "סימנתי", disabled: "" });
    var list = el("div", { style: "display:grid;gap:6px" }, boxes);
    var p = panel([el("div", { class: "aside-row" }, [backBtn()]), list, el("div", { class: "answers" }, [none, yes])]);
    // "Marked" only with something marked; "none of these" only with nothing marked.
    list.addEventListener("change", function () {
      var any = !!list.querySelector("input:checked");
      if (any) { yes.removeAttribute("disabled"); none.setAttribute("disabled", ""); }
      else { yes.setAttribute("disabled", ""); none.removeAttribute("disabled"); }
    });
    function done(useChecks) {
      var checked = useChecks ? Array.prototype.slice.call(p.querySelectorAll("input:checked")) : [];
      p.remove();
      if (!checked.length) {
        if (useChecks) return;
        say("אין לי אף אחד מאלה", "pt"); return enter(meds);
      }
      checked.forEach(function (c) { E.redFlagAnswer(state, c.value, true); say(c.parentNode.textContent, "pt"); });
      halt();
    }
    none.addEventListener("click", function () { done(false); });
    yes.addEventListener("click", function () { done(true); });
  }

  function composer(placeholder, onSend, allowEmpty) {
    var t = el("textarea", { id: "composer-" + step, placeholder: placeholder });
    var send = el("button", { class: "btn", type: "button", text: "שליחה" });
    var p = panel([el("div", { class: "aside-row" }, [backBtn()]), t, el("div", { class: "answers" }, [send])]);
    function go() {
      var v = t.value.trim();
      if (!v && !allowEmpty) { t.focus(); return; }
      p.remove();
      onSend(v);
    }
    send.addEventListener("click", go);
    t.addEventListener("keydown", function (e) { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); go(); } });
    t.focus();
  }

  // Three answers: a list, an explicit "I take no medications", or skipped. Skipped is not "none":
  // the clinician sees it as a warning next to the safety check.
  function meds() {
    step = "meds";
    stage(2);
    say("אילו תרופות, ויטמינים או תוספים נלקחים כרגע? אם יש מחלות רקע או אלרגיות, אפשר לכתוב גם אותן.");
    var t = el("textarea", { id: "composer-meds", placeholder: "למשל: אלטרוקסין, ויטמין D" });
    var send = el("button", { class: "btn", type: "button", text: "שליחה", disabled: "" });
    var none = el("button", { class: "btn no", type: "button", text: "אין לי תרופות או תוספים" });
    var skip = el("button", { class: "linkbtn", type: "button", text: "דילוג על השאלה" });
    var p = panel([el("div", { class: "aside-row" }, [backBtn()]), t, el("div", { class: "answers" }, [send, none]), el("div", { class: "aside-row" }, [skip])]);
    function done(text, status, shown) {
      p.remove();
      say(shown, "pt");
      E.ingestMedications(state, text, status);
      enter(complaint);
    }
    t.addEventListener("input", function () { if (t.value.trim()) send.removeAttribute("disabled"); else send.setAttribute("disabled", ""); });
    send.addEventListener("click", function () { var v = t.value.trim(); if (v) done(v, "listed", v); });
    t.addEventListener("keydown", function (e) { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send.click(); } });
    none.addEventListener("click", function () { done("", "none", "אין לי תרופות או תוספים"); });
    skip.addEventListener("click", function () { done("", "unanswered", "דילגתי על שאלת התרופות"); });
    t.focus();
  }

  function complaint() {
    step = "complaint";
    stage(3);
    say("מה מביא אותך לטיפול? אפשר לתאר במילים שלך מה מרגישים, ממתי, ומה מחמיר או מקל.");
    composer("כתיבה חופשית", function (v) {
      say(v, "pt");
      var r = E.ingestText(state, v, "chief_complaint");
      if (r.halted) return halt();
      var dur = duration(v);
      if (dur) state.patient.duration_he = dur;
      var yes = r.findings.filter(function (x) { return x.value; }).map(function (x) { return E.featById[x.feature].label_he; });
      if (yes.length) say("הבנתי: " + yes.join(", ") + (dur ? ", " + dur : "") + ". אם משהו לא נכון, אפשר להסיר אותו בלחיצה על ×.");
      showUnderstood(r.findings, true);
      if (r.findings.length) say("תודה, רשמתי. עכשיו כמה שאלות קצרות. אפשר לענות בכפתורים, או לכתוב בחופשיות.");
      else say("תודה. עכשיו כמה שאלות קצרות. אפשר לענות בכפתורים, או לכתוב בחופשיות.");
      enter(ask);
    });
  }

  function ask() {
    step = "questions";
    current = E.nextQuestion(state);
    if (!current) return finish();
    stage(4, current.phase === "adaptive" ? Math.min(.9, state.adaptiveAsked / E.MAX_ADAPTIVE) : .1);
    var f = current.feature;
    var n = state.asked.length + 1;
    var msg = say(gendered(f.q_he), "sys", (current.phase === "screening" ? "סקירה כללית" : "שאלת הבחנה") + " · " + kb.groups[f.group] + " · שאלה " + n);
    var p;
    function answer(v, label) {
      p.remove();
      say(label, "pt");
      E.answerQuestion(state, current, v);
      enter(ask);
    }
    var t = el("textarea", { id: "free-" + n, placeholder: "אפשר גם לכתוב תשובה במילים שלך", style: "min-height:44px" });
    var sendFree = el("button", { class: "btn ghost", type: "button", text: "שליחה" });
    // Ending early is a quiet link in the corner, and asks first.
    var end = el("button", { class: "linkbtn end-link", type: "button", text: "סיום הראיון" });
    end.addEventListener("click", function () {
      if (p.querySelector(".confirm-end")) return;
      var box = el("div", { class: "confirm-end", role: "alertdialog", "aria-label": "סיום הראיון" }, [
        el("span", { text: "נשארו עוד כמה שאלות שעוזרות למטפל. לסיים בכל זאת?" }),
        el("div", { class: "answers" }, [
          el("button", { class: "btn", type: "button", text: "להמשיך בשאלות", onclick: function () { box.remove(); } }),
          el("button", { class: "btn no", type: "button", text: "לסיים עכשיו", onclick: function () { p.remove(); finish(); } })
        ])]);
      p.appendChild(box);
      box.querySelector("button").focus();
    });
    p = panel([
      el("div", { class: "aside-row" }, [backBtn(), end]),
      el("div", { class: "answers equal" }, [
        el("button", { class: "btn no", type: "button", text: "כן", onclick: function () { answer(true, "כן"); } }),
        el("button", { class: "btn no", type: "button", text: "לא", onclick: function () { answer(false, "לא"); } }),
        el("button", { class: "btn no", type: "button", text: "לא בטוח", onclick: function () { answer(null, "לא בטוח"); } })
      ]),
      el("div", { class: "row" }, [t, sendFree]),
      el("span", { class: "progress", text: "עד " + E.MAX_ADAPTIVE + " שאלות הבחנה אחרי הסקירה הכללית" })
    ]);
    t.style.flex = "1";
    sendFree.addEventListener("click", function () {
      var v = t.value.trim();
      if (!v) return;
      p.remove();
      say(v, "pt");
      var r = E.ingestText(state, v, f.id);
      if (r.halted) return halt();
      showUnderstood(r.findings);
      var own = r.findings.filter(function (x) { return x.feature === f.id; })[0];
      if (own || /^(כן|נכון|בטח|כמובן|יש)([\s,.!]|$)/.test(v)) {
        E.answerQuestion(state, current, own ? own.value : true);
      } else if (/^(לא|אין|ממש לא)([\s,.!]|$)/.test(v)) {
        E.answerQuestion(state, current, false);
      } else {
        state.asked.push(f.id);
        if (current.phase === "adaptive") state.adaptiveAsked += 1;
        E.setAnswer(state, f.id, null, "question", v);
      }
      enter(ask);
    });
    void msg;
  }

  // The answers so far, each one changeable before sending (2.2). Findings read from free text can be
  // removed, in case the reading was wrong (part of 2.5).
  function reviewPanel() {
    var ids = Object.keys(state.answers).filter(function (fid) {
      var f = E.featById[fid];
      return f && f.kind !== "tongue" && f.kind !== "pulse";
    });
    if (!ids.length) return null;
    var list = el("div", { class: "review-list" });
    function row(fid) {
      var a = state.answers[fid];
      var f = E.featById[fid];
      var r = el("div", { class: "review-row" }, [el("span", { class: "review-q", text: f.label_he })]);
      var opts = [[true, "כן"], [false, "לא"], [null, "לא בטוח"]];
      var btns = el("span", { class: "mini-row" }, opts.map(function (o) {
        return el("button", { class: "mini", type: "button", text: o[1], "aria-pressed": String(a.value === o[0]),
          onclick: function () { E.setAnswer(state, fid, o[0], a.source || "question", a.quote); r.replaceWith(row(fid)); } });
      }));
      r.appendChild(btns);
      if (a.source !== "question") {
        r.appendChild(el("button", { class: "mini ghost", type: "button", text: "לא אמרתי את זה", title: "הסרה מהתשובות",
          onclick: function () { delete state.answers[fid]; r.remove(); } }));
      }
      return r;
    }
    ids.forEach(function (fid) { list.appendChild(row(fid)); });
    return el("details", { class: "review" }, [el("summary", { text: "התשובות שלך (" + ids.length + "). אפשר לפתוח ולתקן לפני השליחה." }), list]);
  }

  function finish() {
    step = "done";
    current = null;
    stage(5);
    say("תודה רבה! המטפל יעבור על התשובות לפני הפגישה. אם יש עוד משהו חשוב שכדאי שיידע, אפשר לכתוב אותו כאן.");
    var rv = reviewPanel();
    if (rv) panel([rv]);
    composer("לא חובה", function (v) {
      if (v) {
        say(v, "pt");
        var r = E.ingestText(state, v, "closing");
        if (r.halted) return halt();
        showUnderstood(r.findings);
      }
      if (rv && rv.parentNode) rv.parentNode.remove();
      hist = [];
      if (PATIENT) return window.TCMPatient.submit(state, { say: say, el: el, panel: panel });
      say(locked() ? "הראיון הסתיים. תודה! אפשר להחזיר את המכשיר לצוות הקליניקה." : "הראיון הסתיים. תודה!");
      renderClinician();
    }, true);
    renderClinician();
  }

  // ---- clinician view ----
  var objective = { tongue: null, pulse: null };

  function objectivePanel(kind, title) {
    var feats = E.features.filter(function (f) { return f.kind === kind; });
    var observed = el("label", { class: "opt" }, [el("input", { type: "checkbox", id: kind + "-observed" }), "נבדק"]);
    var obsInput = observed.querySelector("input");
    obsInput.checked = objective[kind] !== null;
    var checks = el("div", { class: "checks" }, feats.map(function (f) {
      var inp = el("input", { type: "checkbox", value: f.id, id: "obj-" + f.id });
      inp.checked = !!(objective[kind] && objective[kind].indexOf(f.id) !== -1);
      return el("label", { class: "opt" }, [inp, f.label_he]);
    }));
    function sync() {
      if (!obsInput.checked) objective[kind] = null;
      else objective[kind] = Array.prototype.slice.call(checks.querySelectorAll("input:checked")).map(function (i) { return i.value; });
      renderClinician();
    }
    checks.addEventListener("change", function () { obsInput.checked = true; sync(); });
    obsInput.addEventListener("change", sync);
    return el("div", { class: "panel" }, [el("div", { class: "row" }, [el("h3", { text: title }), observed]), checks]);
  }

  // Clinician answers inside a hypothesis: a symptom becomes a "clinician" answer; a tongue or pulse
  // item goes through the tongue/pulse panel's state, so both places stay in step.
  function setFromCard(fid, value) {
    var f = E.featById[fid];
    if (f.kind === "tongue" || f.kind === "pulse") {
      var list = (objective[f.kind] || []).filter(function (x) { return x !== fid; });
      if (value === true) list.push(fid);
      objective[f.kind] = value === null && !list.length ? null : list;
    } else if (value === null) {
      delete state.answers[fid];
    } else {
      E.setAnswer(state, fid, value, "clinician");
    }
    renderClinician();
  }

  function answerButtons(fid, current) {
    var f = E.featById[fid];
    var objectiveKind = f.kind === "tongue" || f.kind === "pulse";
    var a = state.answers[fid];
    var buttons = [];
    if (current !== true) buttons.push(el("button", { class: "mini", type: "button", text: "כן", onclick: function () { setFromCard(fid, true); } }));
    if (current !== false) buttons.push(el("button", { class: "mini", type: "button", text: "לא", onclick: function () { setFromCard(fid, false); } }));
    if (current !== undefined && (objectiveKind || (a && a.source === "clinician"))) {
      buttons.push(el("button", { class: "mini ghost", type: "button", text: "ביטול", title: "החזרה ללא נבדק",
                                  onclick: function () { setFromCard(fid, null); } }));
    }
    return el("span", { class: "mini-row" }, buttons);
  }

  function evList(items, render, cls) {
    var ul = el("ul", { class: "ev" + (cls ? " " + cls : "") });
    items.forEach(function (x) { ul.appendChild(render(x)); });
    return ul;
  }

  // Flag titles in Hebrew, by severity; the code stays in the JSON export (and the title attribute).
  var FLAG_HE = {
    SAFETY_CATEGORY_A: ["דחוף", "סימן אזהרה דחוף"],
    SAFETY_CATEGORY_C: ["שיקול בטיחות", "שיקול בטיחות לטיפול"],
    SAFETY_CATEGORY_D: ["מידע לא ודאי", "מידע בטיחותי לא ודאי"],
    PREGNANCY_STATUS_UNKNOWN: ["היריון לא אושר", "סטטוס היריון לא אושר. בדיקת הבטיחות מתייחסת אליו כהיריון."],
    PREGNANCY: ["היריון", "המטופלת מדווחת על היריון אפשרי."],
    AGE_MISSING: ["חסר גיל", "המטופל לא מסר גיל."],
    SEX_MISSING: ["חסר מין", "המטופל לא מסר מין."],
    MEDICATIONS_UNANSWERED: ["תרופות: לא ענה", "שאלת התרופות לא נענתה. זה לא אותו דבר כמו 'אין תרופות'."],
    OBJECTIVE_FINDINGS_MISSING: ["", "ולכן רמת הביטחון מוגבלת."],
    PLACEHOLDER_WEIGHTS: ["משקלות טיוטה", "הקישורים בין תסמינים לתבניות נגזרו אוטומטית מ-WHO 2022 ומהתקן GB/T 16751.2. למשקלות יש טיוטה מרשומות TCM-SD רק בתבניות שיש להן מספיק נתונים. הדירוג הוא הצעה בלבד."]
  };
  var SEV_ICON = { red: "⚠", amber: "◐", info: "ⓘ" };
  function flagView(f) {
    var t = FLAG_HE[f.code] || ["הערה", ""];
    var title = t[0], body = t[1];
    if (f.code === "OBJECTIVE_FINDINGS_MISSING") {
      var m = (f.missing || ["tongue", "pulse"]).map(function (k) { return k === "tongue" ? "לשון" : "דופק"; });
      title = m.length > 1 ? "חסרים לשון ודופק" : "חסר: " + m[0];
      body = (m.length > 1 ? "לשון ודופק לא הוזנו, " : m[0] + " לא הוזן, ") + body;
    }
    return el("div", { class: "flag " + f.severity, title: f.code }, [
      el("span", { class: "flag-icon", "aria-hidden": "true", text: SEV_ICON[f.severity] || "" }),
      el("span", { class: "flag-title", text: title + (body ? ": " : "") }), body,
      f.code.indexOf("SAFETY_") === 0 && f.message_en ? [" (", el("bdi", { class: "en", dir: "ltr", text: f.message_en }), ")"] : null,
      f.verbatim_he ? " · “" + f.verbatim_he + "”" : ""
    ]);
  }

  // The intake answers, editable by the clinician: the safety check's partial-data link opens this.
  function patientDetails() {
    var pt = state.patient;
    var gaps = E.missingSafetyData(pt);
    var age = el("input", { type: "number", min: "1", max: "120", value: pt.age || "", style: "width:6em", "aria-label": "גיל" });
    function radio(name, value, label, cur) {
      var i = el("input", { type: "radio", name: "pd-" + name, value: value });
      i.checked = cur === value;
      return el("label", { class: "opt" }, [i, label]);
    }
    var meds = el("input", { type: "text", value: pt.medications || "", placeholder: "תרופות, תוספים, רקע", style: "flex:1;min-width:12em" });
    var ms = pt.medications_status || (pt.medications ? "listed" : "unanswered");
    var save = el("button", { class: "btn", type: "button", text: "עדכון" });
    var box = el("details", { class: "panel", id: "pt-details" }, [
      el("summary", { class: "fold-head", text: "פרטי המטופל לבדיקת הבטיחות" + (gaps.length ? " · חסר: " + gaps.map(function (g) { return window.TCMEngine.GAP_HE[g]; }).join(", ") : "") }),
      el("div", { class: "row" }, [el("span", { text: "גיל:" }), age]),
      el("div", { class: "row" }, [el("span", { text: "מין:" }), radio("sex", "F", "אישה", pt.sex), radio("sex", "M", "גבר", pt.sex), radio("sex", "X", "לא נמסר", pt.sex === "F" || pt.sex === "M" ? pt.sex : "X")]),
      el("div", { class: "row" }, [el("span", { text: "היריון:" }), radio("preg", "yes", "כן / אפשרי", pt.pregnancy), radio("preg", "no", "לא", pt.pregnancy),
        radio("preg", "unknown", "לא אושר", pt.pregnancy === "yes" || pt.pregnancy === "no" ? null : "unknown")]),
      el("div", { class: "row" }, [el("span", { text: "תרופות:" }), meds, radio("ms", "none", "אין (אושר)", ms)]),
      save]);
    // folded like the other chapters; the open state survives the redraw after "עדכון"
    box.classList.add("fold");
    if (window.DOTSFold.isOpen("clin:details")) box.open = true;
    box.addEventListener("toggle", function () { window.DOTSFold.remember("clin:details", box.open); });
    save.addEventListener("click", function () {
      var v = function (n) { return (box.querySelector("input[name=pd-" + n + "]:checked") || {}).value; };
      var sex = v("sex");
      pt.age = Number(age.value) || null;
      pt.sex = sex === "X" ? null : sex;
      pt.pregnancy = sex === "M" ? "na" : v("preg") || "unknown";
      var noMeds = v("ms") === "none";
      if (meds.value.trim() !== (pt.medications || "") || noMeds !== (ms === "none")) {
        E.ingestMedications(state, noMeds ? "" : meds.value.trim(), noMeds ? "none" : meds.value.trim() ? "listed" : "unanswered");
      }
      pt.details_by_clinician = true;
      renderClinician();
    });
    return box;
  }

  // After an emergency stop the clinician sees only why the interview stopped and what to do.
  function haltedView(rep) {
    var reasons = rep.flags.filter(function (f) { return f.code === "SAFETY_CATEGORY_A"; });
    var p = state.patient || {};
    return el("div", { class: "halt-view" }, [
      scenarioBanner(),
      el("div", { class: "panel" }, [
        el("h2", { text: "הראיון נעצר: סימן אזהרה דחוף" }),
        el("p", { style: "margin:0", text: "המערכת לא מציגה הצעות טיפול אחרי עצירה. נדרשת פנייה רפואית לפני כל טיפול." }),
        el("div", { class: "flags" }, reasons.map(flagView)),
        el("p", { style: "margin:0" }, ["מד״א: ", el("a", { href: "tel:101", class: "tel", text: "101" })]),
        el("p", { class: "hint", style: "margin:0", text: [p.age ? "גיל " + p.age : "", p.sex === "F" ? "אישה" : p.sex === "M" ? "גבר" : "",
          recordId ? "תיק " + recordId : ""].filter(Boolean).join(" · ") + (recordId ? ". פרטי הקשר בתיק המטופל." : "") })
      ])
    ]);
  }

  // Draft weight as a word (4.2). Weights come from TCM-SD record counts where there are enough
  // records, otherwise every link has the same placeholder weight, which says nothing either way.
  function weightWord(x) {
    if (!x.records) return null;
    // the weight is log2 of how much more often the finding appears in this pattern's TCM-SD records
    // than in all records, so it says how well the finding tells this pattern apart
    var w = Number(x.weight);
    var lvl = w >= 2 ? ["hi", "מבחין מאוד"] : w >= 1 ? ["mid", "מבחין"] : w >= 0.5 ? ["lo", "מבחין מעט"] : ["none", "לא מבחין"];
    return el("span", { class: "wword w-" + lvl[0], title: "לפי משקל טיוטה מרשומות TCM-SD: עד כמה הממצא שכיח בתבנית הזו יותר מבשאר התבניות", text: lvl[1] });
  }


  // One list of what is worth asking or checking now, instead of a "not asked" list on every card
  // (4.3). A finding linked to some of the leading patterns but not all of them tells them apart, so
  // it comes first; one the top pattern needs comes before one only a lower pattern needs. Tongue and
  // pulse have their own panels above. Answering here updates every card.
  function whatToAsk(diff) {
    if (!diff.length) return null;
    var top = diff.slice(0, 5), n = top.length, items = {};
    top.forEach(function (d, i) {
      d.missing_key_manifestations.forEach(function (x) {
        var f = E.featById[x.feature_id];
        if (!f || f.kind === "tongue" || f.kind === "pulse") return;
        var it = items[x.feature_id] || (items[x.feature_id] = { id: x.feature_id, in: [], best: i });
        if (it.in.indexOf(i) === -1) it.in.push(i);
      });
    });
    var list = Object.keys(items).map(function (k) { return items[k]; });
    if (!list.length) return null;
    list.forEach(function (it) {
      var c = it.in.length;
      it.sep = n > 1 ? Math.min(c, n - c) / Math.floor(n / 2) : 1;     // 1 = splits the leaders in half
      it.rank = it.sep * 2 + (n - it.best) / n;
    });
    list.sort(function (a, b) { return b.rank - a.rank; });
    var ul = el("ul", { class: "ev ask-now" }, list.slice(0, 12).map(function (it) {
      var f = E.featById[it.id];
      return el("li", {}, [el("span", { text: f.label_he + " " }),
        el("span", { class: "id", text: "קשור ל: " + it.in.map(function (i) { return "#" + (i + 1); }).join(", ") + " " }),
        answerButtons(it.id, undefined)]);
    }));
    return el("div", { class: "panel" }, [el("h3", { text: "מה כדאי לברר עכשיו" }),
      el("p", { class: "hint", style: "margin:0", text: "ממצאים שלא נשאלו, מסודרים לפי כמה הם מבדילים בין התבניות המובילות. סימון כן או לא מעדכן את כל הכרטיסים." }), ul]);
  }

  function gbToggle() {
    var box = el("input", { type: "checkbox", id: "gb-patterns", onchange: function (e) { state.gbPatterns = e.target.checked; renderClinician(); } });
    box.checked = state.gbPatterns !== false;
    return box;
  }

  function renderClinician() {
    if (!state || PATIENT) return;
    E.setObjective(state, "tongue", objective.tongue);
    E.setObjective(state, "pulse", objective.pulse);
    var rep = E.report(state, { session_id: recordId || state.visit_id || "proto_session" });
    clin.textContent = "";
    if (step === "halted" || state.halted) {
      clin.appendChild(haltedView(rep));
      if (window.TCMTreatmentUI) window.TCMTreatmentUI.reset();
      return;
    }
    // Before any interview there is nothing to flag yet.
    var started = Object.keys(state.answers).length || state.patient.medications_status || state.patient.sex || state.patient.age;
    var flagBox = el("div", { class: "flags" }, started ? rep.flags.map(flagView) : []);
    var ep = rep.eight_principles;
    var heb = { interior: "פנים", exterior: "חוץ", cold: "קור", heat: "חום", deficiency: "חוסר", excess: "עודף", mixed: "מעורב", undetermined: "לא הוכרע" };
    var dxs = rep.differential.map(function (d) {
      var s = E.featById;
      var card = el("article", { class: "dx" + (d.rank === 1 ? " primary" : "") }, [
        el("div", { class: "dx-head" }, [
          el("div", { class: "dx-name" }, [d.rank + ". " + (d.names.he || d.names.en || d.names.zh), " ", el("span", { class: "zh", text: d.names.zh + " " + d.names.pinyin }),
            d.names.he && d.names.en ? el("span", { class: "en", text: " " + d.names.en }) : null]),
          el("span", { class: "score", text: "התאמה " + d.graph_score.toFixed(2) + " · ביטחון " + (d.confidence === "moderate" ? "בינוני" : "נמוך") })
        ]),
        el("div", { class: "bar" }, [el("i", { style: "width:" + Math.round(Math.min(1, d.graph_score) * 100) + "%" })]),
        el("span", { class: "id", text: d.syndrome_id + " · " + d.category })
      ]);
      card.appendChild(el("h3", { text: "תומך (" + d.supporting.length + ")" }));
      card.appendChild(evList(d.supporting, function (x) {
        var m = x.matched_manifestation_en || "";
        // Hebrew on the main line; the source wording and the weight sit in a "why?" drawer (4.2).
        var why = el("details", { class: "why-drawer" }, [el("summary", { text: "למה?" }),
          el("div", { class: "why-body" }, [
            I.he(m) ? el("div", { class: "q-he", text: "בתיאור התבנית: “" + I.he(m) + "”" }) : null,
            el("div", {}, [el("bdi", { class: I.he(m) ? "zh" : "en", dir: I.he(m) ? "auto" : "ltr", text: m })]),
            el("div", { class: "id", text: "מקור: " + x.sources.join(" + ") + (x.records ? " · נמצא ב-" + x.records + " רשומות TCM-SD · משקל טיוטה " + x.weight : " · משקל אחיד (טיוטה)") })])]);
        return el("li", {}, [el("span", { text: s[x.feature_id].label_he + " " }), weightWord(x), " ", answerButtons(x.feature_id, true), why]);
      }));
      if (d.contradicting.length) {
        card.appendChild(el("h3", { text: "סותר (" + d.contradicting.length + ")" }));
        card.appendChild(evList(d.contradicting, function (x) {
          return el("li", {}, ["נשלל: " + s[x.feature_id].label_he + " ", answerButtons(x.feature_id, false)]);
        }, "contra"));
      }
      var src = el("details", {}, [el("summary", { text: "הטקסט במקור (" + I.books(d.supporting[0].evidence_ref) + ")" }),
        // a GB/T 16751.2 pattern that WHO 2022 does not list has only the GB text below
        d.source_text.presentation ? el("div", { class: "src" }, [d.source_text.presentation, d.source_text.tongue ? " " + d.source_text.tongue : "", d.source_text.pulse ? " " + d.source_text.pulse : "", " ",
          el("a", { class: "srclink", href: I.source("WHO-ISTTCM-2022").url, target: "_blank", rel: "noopener", text: "מקור" })]) : null]);
      if (d.source_text.gb_zh) {
        var gbLink = I.source("GBT-16751-2");
        src.appendChild(el("div", { class: "src he" }, ["התקן הסיני GB/T 16751.2, סעיף " + d.source_text.gb_code + ": " + I.heOr(d.source_text.gb_zh) + " ",
          el("a", { class: "srclink", href: gbLink.url, target: "_blank", rel: "noopener", text: "מקור" })]));
        src.appendChild(el("div", { class: "src zh" }, [d.source_text.gb_zh]));
      }
      card.appendChild(src);
      // Patterns below the first two start folded to their heading, to shorten the page (7).
      if (d.rank > 2) {
        card.classList.add("folded");
        var tog = el("button", { class: "mini ghost dx-fold", type: "button", text: "פרטים", "aria-expanded": "false" });
        tog.addEventListener("click", function () {
          var f = card.classList.toggle("folded");
          tog.textContent = f ? "פרטים" : "קיפול";
          tog.setAttribute("aria-expanded", String(!f));
        });
        card.querySelector(".dx-head").appendChild(tog);
      }
      return card;
    });
    var toAsk = whatToAsk(rep.differential);
    var json = JSON.stringify(rep, null, 2);
    var copy = el("button", { class: "btn ghost", type: "button", text: "העתקת JSON" });
    var pre = el("pre", { class: "json", text: json });
    copy.addEventListener("click", function () {
      var done = function () { copy.textContent = "הועתק"; setTimeout(function () { copy.textContent = "העתקת JSON"; }, 1500); };
      try {
        navigator.clipboard.writeText(json).then(done, function () { selectPre(); });
      } catch (e) { selectPre(); }
    });
    function selectPre() { var r = document.createRange(); r.selectNodeContents(pre); var sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }
    var findingsList = rep.findings.filter(function (f) { return E.featById[f.feature_id].kind === undefined || E.featById[f.feature_id].kind === "symptom"; });
    var yes = findingsList.filter(function (f) { return f.value === "present"; });
    var no = findingsList.filter(function (f) { return f.value === "absent"; });
    var dq = rep.discriminating_questions[0];
    var F = window.DOTSFold;
    // The summary stays open; every chapter below it opens folded to its heading (user request
    // 2026-12-11), with a count next to each heading. An urgent warning keeps its chapter open.
    var shownFlags = started ? rep.flags : [];
    var redFlags = shownFlags.filter(function (f) { return f.severity === "red"; }).length;
    var lead = rep.differential[0];
    var children = [
      scenarioBanner(),
      el("div", { class: "panel" }, [
        el("h2", { text: "הצעה למטפל" }),
        el("p", { class: "summary", text: rep.clinician_summary.text, style: "margin:0" }),
        el("div", { class: "ep" }, [
          el("span", { text: "פנים/חוץ: " + heb[ep.interior_exterior.value] }),
          el("span", { text: "קור/חום: " + heb[ep.cold_heat.value] }),
          el("span", { text: "חוסר/עודף: " + heb[ep.deficiency_excess.value] })
        ]),
        dq ? el("p", { style: "margin:0;font-size:.92rem", text: "שאלת הבחנה מוצעת: " + dq.question_he }) : null
      ]),
      F.toolbar(function () { return clin; }, "clin:"),
      shownFlags.length ? F.section("clin:flags", [el("h3", { text: "התראות" })], [flagBox],
        { badge: String(shownFlags.length) + (redFlags ? " · " + redFlags + " דחופות" : ""), sev: redFlags ? "red" : "amber", force: redFlags > 0, cls: "panel" }) : null,
      started ? patientDetails() : null,
      F.section("clin:objective", [el("h3", { text: "לשון ודופק" })],
        [el("div", { class: "grid2" }, [objectivePanel("tongue", "לשון"), objectivePanel("pulse", "דופק")])],
        { badge: objective.tongue === null && objective.pulse === null ? "לא נבדקו" : (objective.tongue !== null ? "לשון ✓" : "") + (objective.tongue !== null && objective.pulse !== null ? " · " : "") + (objective.pulse !== null ? "דופק ✓" : ""), cls: "panel" }),
      F.section("clin:findings", [el("h3", { text: "ממצאים מהראיון" })], [
        el("div", { class: "understood", style: "justify-self:start;max-width:none" },
          yes.map(function (f) { return el("span", { class: "chip", text: f.label_he, title: f.verbatim_he || "" }); })
            .concat(no.map(function (f) { return el("span", { class: "chip neg", text: f.label_he }); }))),
        el("p", { style: "margin:0;font-size:.9rem", text: "תרופות ורקע: " + (state.patient.medications ||
          (state.patient.medications_status === "none" ? "אין (המטופל סימן במפורש)" : "לא ענה על השאלה")) }),
        state.patient.duration_he ? el("p", { style: "margin:0;font-size:.9rem", text: "משך, כפי שנכתב: " + state.patient.duration_he }) : null
      ], { badge: yes.length + " קיימים · " + no.length + " נשללו", cls: "panel" }),
      toAsk ? F.panel(toAsk, "clin:ask", { badge: String(toAsk.querySelectorAll("li").length) }) : null,
      F.section("clin:patterns", [el("h3", { text: "תבניות אפשריות" })], [
        el("label", { class: "hint", title: "1,311 תבניות מהתקן הסיני GB/T 16751.2 שאינן ברשימת WHO 2022. הן מקבלות משקל נמוך יותר בדירוג." }, [
          gbToggle(), " כולל תבניות מהתקן הסיני"]),
        dxs.length ? dxs : el("p", { class: "empty", text: "עוד אין מספיק ממצאים. השלימו את הראיון בלשונית 'ראיון המטופל', או לחצו על 'מילוי מקרה לדוגמה'." })
      ], { badge: dxs.length ? dxs.length + " · מובילה: " + (lead.names.he || lead.names.en || lead.names.zh) : "אין עדיין", cls: "panel" })
    ];
    if (window.TCMTreatmentUI) {
      var txSection = el("section", { id: "tx", class: "txwrap" });
      children.push(txSection);
    }
    children.push(F.section("clin:json", [el("span", { text: "DiagnosticReport (JSON)" })], [el("div", { class: "row", style: "margin:8px 0" }, [copy]), pre]));
    children.forEach(function (c) { if (c) clin.appendChild(c); });
    if (txSection) window.TCMTreatmentUI.render(txSection, { report: rep, state: state, featById: E.featById });
    saveDraft();
  }

  // ---- tabs and demo ----
  var recordId = null;    // the server record open in the clinician view (records.js), if any
  // Sample cases are tools for the clinician and for testing: shown on the clinician tab, or with ?dev=1.
  var DEV = /[?&]dev=1\b/.test(location.search);
  function showTab(which) {
    if (PATIENT) return;
    document.body.classList.toggle("dev", DEV || which === "clin");
    document.getElementById("tab-patient").setAttribute("aria-selected", which === "patient");
    document.getElementById("tab-clin").setAttribute("aria-selected", which === "clin");
    document.getElementById("view-patient").hidden = which !== "patient";
    clin.hidden = which !== "clin";
    // opening the summary tab starts with every chapter folded to its heading
    if (which === "clin") { window.DOTSFold.reset("clin:"); window.DOTSFold.reset("tx:"); renderClinician(); }
    window.scrollTo(0, 0);
  }
  if (PATIENT) { start(); return; }

  // ---- handing the device to the patient (3) ----
  // Until there is a clinic login on every device, the clinician can lock this page to the interview
  // before handing it over: the tabs, the opening screen and the sample cases disappear, the lock
  // survives a reload, and only the clinician code opens it again. The code is kept as a SHA-256 hash
  // in this browser. It keeps a patient from wandering into the summary; it is not security (the
  // patient link of the clinic server, patient.html, is the real separation).
  var LOCK = "dots-locked", CODE = "dots-clin-code";
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { return null; } }
  function digest(text) {
    var data = new TextEncoder().encode("dots:" + text);
    if (window.crypto && crypto.subtle) {
      return crypto.subtle.digest("SHA-256", data).then(function (b) {
        return Array.prototype.map.call(new Uint8Array(b), function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
      });
    }
    var h = 2166136261;   // no Web Crypto (an old browser or a file:// page): a plain FNV hash
    data.forEach(function (x) { h = Math.imul(h ^ x, 16777619) >>> 0; });
    return Promise.resolve("fnv" + h.toString(16));
  }
  function setLocked(on) {
    document.body.classList.toggle("locked", on);
    store(LOCK, on ? "1" : null);
    if (on) {
      var intro = document.getElementById("intro");
      if (intro) intro.hidden = true;
      document.getElementById("tab-patient").click();
    }
    unlockLink.hidden = !on;
  }
  var dlg = el("dialog", { class: "lock-dlg", "aria-labelledby": "lock-title" });
  document.body.appendChild(dlg);
  function codeDialog(mode) {
    dlg.textContent = "";
    var setting = mode === "set";
    var inp = el("input", { type: "password", inputmode: "numeric", autocomplete: "off", minlength: "4", id: "lock-code", "aria-label": "קוד מטפל" });
    var again = setting ? el("input", { type: "password", inputmode: "numeric", autocomplete: "off", "aria-label": "הקוד שוב" }) : null;
    var msg = el("p", { class: "hint", "aria-live": "polite" });
    var ok = el("button", { class: "btn", type: "submit", text: setting ? "שמירה ומסירה למטופל" : "כניסה" });
    var cancel = el("button", { class: "btn no", type: "button", text: "ביטול", onclick: function () { dlg.close(); } });
    var form = el("form", { method: "dialog" }, [
      el("h3", { id: "lock-title", text: setting ? "קוד מטפל" : "כניסת מטפל" }),
      el("p", { style: "margin:0", text: setting ? "בחרו קוד של 4 ספרות לפחות. הוא ישמש לפתיחת המסך אחרי שהמטופל מסיים." : "הקלידו את קוד המטפל כדי לחזור למסך המטפל." }),
      el("label", { class: "row" }, [el("span", { text: "קוד:" }), inp]),
      again ? el("label", { class: "row" }, [el("span", { text: "שוב:" }), again]) : null,
      msg, el("div", { class: "answers" }, [ok, cancel])]);
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var v = inp.value.trim();
      if (v.length < 4) { msg.textContent = "הקוד קצר מדי."; return; }
      if (setting && again.value.trim() !== v) { msg.textContent = "הקודים לא זהים."; return; }
      digest(v).then(function (h) {
        if (setting) { store(CODE, h); dlg.close(); start(); setLocked(true); return; }
        if (h !== store(CODE)) { msg.textContent = "קוד שגוי."; inp.value = ""; inp.focus(); return; }
        dlg.close(); setLocked(false); showTab("clin");
      });
    });
    dlg.appendChild(form);
    dlg.showModal();
    inp.focus();
  }
  var handBtn = el("button", { class: "btn ghost", id: "handoff", type: "button", text: "מסירה למטופל", title: "פותח ראיון חדש ונועל את המסך לראיון בלבד",
    onclick: function () { if (store(CODE)) { start(); setLocked(true); } else codeDialog("set"); } });
  var themeBtn = document.getElementById("theme-toggle");
  themeBtn.parentNode.insertBefore(handBtn, themeBtn);
  var unlockLink = el("button", { class: "linkbtn unlock-link", type: "button", text: "כניסת מטפל", hidden: "", onclick: function () { codeDialog("check"); } });
  document.getElementById("view-patient").appendChild(unlockLink);
  if (store(LOCK) === "1" && store(CODE)) setTimeout(function () { setLocked(true); }, 0);
  document.getElementById("tab-patient").addEventListener("click", function () { showTab("patient"); });
  document.getElementById("tab-clin").addEventListener("click", function () { showTab("clin"); });

  // Sample cases (demo_cases.js): curated presentations, or a random case built from one pattern's
  // links. The clinician view then shows which pattern the case was written for and where it ranked.
  var D = window.TCMDemoCases;
  var scenario = null;
  var synById = {};
  kb.syndromes.forEach(function (s) { synById[s.id] = s; });
  var pick = document.getElementById("demo-case");
  pick.appendChild(el("option", { value: "any", text: "מקרה מוכן אקראי" }));
  pick.appendChild(el("option", { value: "random", text: "תרחיש אקראי מתבנית במאגר" }));
  D.CASES.forEach(function (c) { pick.appendChild(el("option", { value: c.id, text: c.title })); });

  function runDemo(c) {
    start();
    chat.textContent = "";
    scenario = c;
    var p = c.patient;
    say("מקרה לדוגמה: " + c.title + ". " + (p.sex === "F" ? "אישה בת " : "גבר בן ") + p.age +
        (p.sex === "F" ? (p.pregnancy === "yes" ? ", בהיריון" : p.pregnancy === "no" ? ", לא בהיריון" : ", סטטוס היריון לא נמסר") : "") + ".", "sys");
    var obj = D.run(E, state, c, function (x, who) {
      if (who === "understood") showUnderstood(x); else say(x, who);
    });
    if (obj.halted) { halt(); showTab("clin"); return; }
    var seen = (obj.tongue || []).concat(obj.pulse || []).map(function (id) { return E.featById[id].label_he; });
    say("הראיון לדוגמה הסתיים." + (seen.length ? " בבדיקה סומנו: " + seen.join(", ") + "." : " לשון ודופק לא הוזנו."));
    objective = { tongue: obj.tongue, pulse: obj.pulse };
    step = "done";
    showTab("clin");
  }
  document.getElementById("demo").addEventListener("click", function () {
    var v = pick.value, c;
    if (v === "random") c = D.random(kb, 1 + Math.floor(Math.random() * 99999));
    else if (v === "any") c = D.CASES[Math.floor(Math.random() * D.CASES.length)];
    else c = D.CASES.filter(function (x) { return x.id === v; })[0];
    runDemo(c);
  });

  // Banner over the clinician view: what the sample case was written for and where it ranked now.
  function scenarioBanner() {
    if (!scenario) return null;
    var c = scenario;
    if (c.halt) {
      return el("div", { class: "scenario " + (step === "halted" ? "ok" : "miss") }, [
        el("b", { text: "מקרה לדוגמה: " + c.title + ". " }),
        step === "halted" ? "הצפוי: הראיון נעצר בגלל סימן אזהרה, וכך קרה." : "הצפוי: הראיון נעצר בגלל סימן אזהרה, אבל הוא לא נעצר."
      ]);
    }
    var best = D.rankOf(E, state, c);
    var names = c.expect.map(function (id) { var s = synById[id]; return s ? (s.he || s.en) : id; });
    var cls = best && best.rank === 1 ? "ok" : best && best.rank <= 5 ? "near" : "miss";
    var where = !best ? "לא קיבלה ציון" : best.rank === 1 ? "במקום הראשון" : "במקום " + best.rank + (best.rank > 5 ? ", מחוץ לחמש המוצגות" : "");
    return el("div", { class: "scenario " + cls }, [
      el("b", { text: (c.random ? c.title + ". " : "מקרה לדוגמה: " + c.title + ". ") }),
      (c.random ? "נבנה מהתבנית: " : "התבנית הצפויה: ") + names.slice(0, c.random ? 1 : 3).join(" / ") + (names.length > 3 ? " ועוד" : "") + ". ",
      "דורגה " + where + (best && c.expect.length > 1 ? " (" + (synById[best.id].he || synById[best.id].en) + ")" : "") + ".",
      c.random ? el("span", { class: "hint", text: " תרחיש אקראי נבנה מהקישורים של התבנית עצמה, ולכן בודק את המנוע מול הנתונים שלו ולא מול שיפוט קליני." }) : null
    ]);
  }

  // Hooks for the voice interview (voice_ui.js): it drives the same state and views, with the
  // ElevenLabs agent in place of the typed composer.
  window.TCMInterviewUI = {
    kb: kb,
    engine: E,
    beginVoice: function () {
      if (window.TCMTreatmentUI) window.TCMTreatmentUI.reset();
      chat.textContent = "";
      state = E.newState({});
      current = null;
      objective = { tongue: null, pulse: null };
      step = "voice";
      showTab("patient");
      renderClinician();
      return state;
    },
    say: say,
    showUnderstood: showUnderstood,
    halt: halt,
    renderClinician: renderClinician,
    showTab: showTab,
    restart: start,
    // records.js: open a saved record in the clinician view, and read back what to save.
    loadRecord: function (rid, saved, obj, planEditor) {
      if (window.TCMTreatmentUI) window.TCMTreatmentUI.reset();
      chat.textContent = "";
      state = E.newState({});
      Object.keys(saved || {}).forEach(function (k) { state[k] = saved[k]; });
      ["tongue", "pulse"].forEach(function (k) {
        Object.keys(state.answers).forEach(function (fid) { if (E.featById[fid] && E.featById[fid].kind === k) delete state.answers[fid]; });
      });
      objective = { tongue: (obj && obj.tongue) || null, pulse: (obj && obj.pulse) || null };
      current = null;
      scenario = null;
      recordId = rid;
      step = state.halted ? "halted" : "done";
      (state.transcript || []).forEach(function (t) { say(t.text, t.role === "patient" ? "pt" : "sys"); });
      if (state.halted) emergency();
      if (planEditor && window.TCMTreatmentUI && window.TCMTreatmentUI.restore) window.TCMTreatmentUI.restore(JSON.parse(JSON.stringify(planEditor)));
      showTab("clin");
    },
    closeRecord: function () { recordId = null; start(); renderClinician(); },
    recordId: function () { return recordId; },
    visitId: function () { return recordId || (state && state.visit_id) || null; },
    saveDraft: function () { saveDraft(); },
    clearDraft: clearDraft,
    // a snapshot to keep with a saved plan, so the plan can be opened again (6.1)
    resumable: function () {
      var tx = window.TCMTreatmentUI && window.TCMTreatmentUI.getPlan();
      var planCopy = null;
      if (tx) { planCopy = {}; Object.keys(tx).forEach(function (k) { if (k !== "sugg") planCopy[k] = tx[k]; }); }
      return JSON.parse(JSON.stringify({ saved_at: new Date().toISOString(), step: "done", state: state, objective: objective, plan: planCopy, chat: chatHtml() }));
    },
    openSaved: function (d) { if (recordId) { recordId = null; window.dispatchEvent(new Event("tcm:record-closed")); } resume(d, true); },
    snapshot: function () {
      renderClinician();
      return { state: JSON.parse(JSON.stringify(state)), objective: JSON.parse(JSON.stringify(objective)),
               report: E.report(state, { session_id: recordId }) };
    }
  };

  document.body.classList.toggle("dev", DEV);
  STEP_FN = { intake: intake, redflags: redFlags, meds: meds, complaint: complaint, questions: ask };
  var pending = readDraft();
  start();
  if (pending) {
    try { localStorage.setItem(DRAFT, JSON.stringify(pending)); } catch (e) { /* storage off */ }
    offerResume(pending);
  }
  renderClinician();
})();
