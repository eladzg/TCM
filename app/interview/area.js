// Two areas, one menu each (user request 2026-12-12): "תהליך טיפול" (the patient interview and the
// clinician summary with the treatment plan) and "ניהול הקליניקה" (today, calendar, patients and
// records, management, treatment patterns and clinical rules). The header holds the switch between
// the areas and only the actions of the current area; the tab bar shows only that area's screens.
// The tabs are added by several scripts (records.js, practice.js, approvals.js) once the server
// answers, so each tab is sorted into its area when it appears.
(function () {
  "use strict";
  var nav = document.querySelector("nav.tabs");
  var header = document.querySelector("header.top");
  if (!nav || !header || window.TCM_MODE === "patient") return;
  var body = document.body;
  var ADMIN = { "tab-pm-today": 1, "tab-pm-cal": 2, "tab-records": 3, "tab-pm-admin": 4, "tab-approvals": 5 };
  var CARE = { "tab-patient": 1, "tab-clin": 2 };
  var last = { care: "tab-patient", admin: "tab-pm-today" };
  var area = "care";

  function areaOf(id) { return ADMIN[id] ? "admin" : CARE[id] ? "care" : null; }

  var sw = document.createElement("div");
  sw.className = "area-switch";
  sw.setAttribute("role", "tablist");
  sw.setAttribute("aria-label", "אזור במערכת");
  var btns = {};
  [["care", "תהליך טיפול"], ["admin", "ניהול הקליניקה"]].forEach(function (x) {
    var b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "tab");
    b.id = "area-" + x[0];
    b.textContent = x[1];
    b.addEventListener("click", function () { go(x[0]); });
    btns[x[0]] = b;
    sw.appendChild(b);
  });
  var row = header.querySelector(".row");
  if (row) row.insertBefore(sw, row.firstChild); else header.appendChild(sw);

  var sub = header.querySelector(".sub");
  var subCare = sub ? sub.innerHTML : "";
  var SUB_ADMIN = "ניהול הקליניקה: היום בקליניקה, יומן ושעות פעילות, מטופלים ותיקים, תשלומים, הודעות והגדרות, ותבניות הטיפול והכללים הקליניים של המאגר.";

  function set(a) {
    area = a;
    body.classList.toggle("area-admin", a === "admin");
    body.classList.toggle("area-care", a === "care");
    Object.keys(btns).forEach(function (k) { btns[k].setAttribute("aria-selected", String(k === a)); });
    if (sub) { if (a === "admin") sub.textContent = SUB_ADMIN; else sub.innerHTML = subCare; }
  }
  // The switch opens the area at its last screen.
  function go(a) {
    var t = document.getElementById(last[a]) || nav.querySelector(a === "admin" ? ".tab-admin" : ".tab-care");
    set(a);
    if (t) t.click();
  }

  function sort() {
    var any = false;
    Array.prototype.forEach.call(nav.querySelectorAll("button[role=tab]"), function (b) {
      var a = areaOf(b.id);
      if (!a) return;
      if (a === "admin") any = true;
      b.classList.toggle("tab-admin", a === "admin");
      b.classList.toggle("tab-care", a === "care");
      b.style.order = String(a === "admin" ? ADMIN[b.id] : CARE[b.id]);
      if (!b.dataset.area) {
        b.dataset.area = a;
        b.addEventListener("click", function () {
          // several scripts own tabs and each clears only its own, so the clicked tab clears the rest
          Array.prototype.forEach.call(nav.querySelectorAll("button[role=tab]"), function (o) { if (o !== b && o.getAttribute("aria-selected") === "true") o.setAttribute("aria-selected", "false"); });
          last[a] = b.id; set(a);
        });
      }
    });
    sw.hidden = !any;                 // without the clinic server there is only the treatment area
    if (!any) set("care");
    // whichever tab is selected decides the area (e.g. after a link from the opening screen)
    var sel = nav.querySelectorAll("button[aria-selected=true]");
    if (sel.length === 1 && areaOf(sel[0].id)) set(areaOf(sel[0].id));
  }
  new MutationObserver(sort).observe(nav, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-selected"] });
  set("care");
  sort();

  var css = document.createElement("style");
  css.textContent = [
    ".area-switch{display:inline-flex;gap:2px;padding:3px;border-radius:999px;border:1px solid var(--edge);background:var(--glass)}",
    ".area-switch[hidden],body.locked .area-switch{display:none}",
    ".area-switch button{font:inherit;font-size:.92rem;border:0;background:none;color:var(--muted);padding:6px 16px;border-radius:999px;cursor:pointer}",
    ".area-switch button[aria-selected=true]{background:var(--jade);color:var(--jade-ink)}",
    // one menu per area: the other area's tabs and actions are hidden
    "body.area-admin nav.tabs .tab-care,body.area-care nav.tabs .tab-admin{display:none}",
    "body.area-admin #handoff,body.area-admin #demo-case,body.area-admin #demo,body.area-admin #voice-start,body.area-admin #record-bar,body.area-admin nav.rail{display:none!important}",
    // the operational screens share one look: thin titles with a ring, glass panels, the same gaps
    "#view-records,#view-approvals{display:grid;gap:16px}#view-records[hidden],#view-approvals[hidden]{display:none}",
    "#view-records .panel>h2:first-child,#view-records .panel>.row:first-child>h2,#view-approvals .panel>h2:first-child,#view-approvals .panel>.row:first-child>h2{font-weight:300;font-size:clamp(1.3rem,2vw,1.6rem);letter-spacing:-.01em;margin:0}",
    "#view-records .panel>h2:first-child::before,#view-records .panel>.row:first-child>h2::before,#view-approvals .panel>h2:first-child::before,#view-approvals .panel>.row:first-child>h2::before{content:'';display:inline-block;width:9px;height:9px;margin-inline-end:10px;vertical-align:.12em;border-radius:50%;border:1.5px solid var(--jade);box-shadow:0 0 10px color-mix(in srgb,var(--jade) 50%,transparent)}",
    "#view-records .panel h3,#view-approvals .panel h3{font-weight:400;font-size:1.02rem;color:var(--muted);letter-spacing:.01em}"
  ].join("");
  document.head.appendChild(css);
  window.DOTSArea = { set: set, go: go, current: function () { return area; } };
})();
