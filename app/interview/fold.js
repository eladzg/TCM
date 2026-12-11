// Folded chapters: a screen opens with only the chapter headings, and each chapter opens to its details.
// Used by the clinician summary (app.js), the treatment plan (treatment.js) and the management tab
// (practice.js). Those screens are drawn again after every change, so whether a chapter is open is kept
// here by key (and in sessionStorage), and a fresh visit to a tab starts folded again (reset).
(function (root) {
  "use strict";
  var KEY = "dots-fold";
  var open = {};
  try { open = JSON.parse(root.sessionStorage.getItem(KEY) || "{}") || {}; } catch (e) { open = {}; }
  function save() { try { root.sessionStorage.setItem(KEY, JSON.stringify(open)); } catch (e) { /* storage off */ } }

  function add(parent, c) {
    if (Array.isArray(c)) c.forEach(function (x) { add(parent, x); });
    else if (c !== null && c !== undefined && c !== false) parent.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
  }

  // head: the heading node(s); body: the chapter's content. opts.open = the default when the key was
  // never toggled; opts.force = open whatever was stored (e.g. an urgent warning); opts.badge = a short
  // count next to the heading; opts.sev = red/amber for that badge; opts.id / opts.cls on the element.
  function section(key, head, body, opts) {
    opts = opts || {};
    var d = document.createElement("details");
    d.className = "fold" + (opts.cls ? " " + opts.cls : "");
    d.dataset.fold = key;
    if (opts.id) d.id = opts.id;
    if (opts.force || (key in open ? open[key] : !!opts.open)) d.open = true;
    var s = document.createElement("summary");
    s.className = "fold-head";
    add(s, head);
    if (opts.badge) {
      var b = document.createElement("span");
      b.className = "fold-badge" + (opts.sev ? " " + opts.sev : "");
      b.textContent = opts.badge;
      s.appendChild(b);
    }
    d.appendChild(s);
    var inner = document.createElement("div");
    inner.className = "fold-body";
    add(inner, body);
    d.appendChild(inner);
    d.addEventListener("toggle", function () { open[key] = d.open; save(); });
    return d;
  }

  // An existing panel (div.panel whose first element is its h2/h3 heading, or a .row holding it)
  // turned into a folded chapter with the same content.
  function panel(p, key, opts) {
    if (!p) return p;
    opts = opts || {};
    var first = p.firstElementChild;
    var head = first;
    var rest = Array.prototype.slice.call(p.childNodes, 1);
    var d = section(key, [head], rest, opts);
    d.classList.add("panel");
    if (p.id && !opts.id) d.id = p.id;
    return d;
  }

  function reset(prefix) {
    Object.keys(open).forEach(function (k) { if (k.indexOf(prefix) === 0) delete open[k]; });
    save();
  }

  function setAll(container, prefix, value) {
    Array.prototype.forEach.call(container.querySelectorAll("details.fold"), function (d) {
      if (d.dataset.fold.indexOf(prefix) === 0) { d.open = value; open[d.dataset.fold] = value; }
    });
    save();
  }

  // "Open all / fold all" for a screen.
  function toolbar(getContainer, prefix) {
    var row = document.createElement("div");
    row.className = "fold-tools";
    [["פתיחת כל הפרקים", true], ["קיפול כל הפרקים", false]].forEach(function (x) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "mini ghost"; b.textContent = x[0];
      b.addEventListener("click", function () { setAll(getContainer(), prefix, x[1]); });
      row.appendChild(b);
    });
    return row;
  }

  // Opens every folded chapter around a node (before scrolling to it).
  function reveal(node) {
    for (var d = node; d; d = d.parentElement) if (d.tagName === "DETAILS" && !d.open) d.open = true;
  }

  root.DOTSFold = { section: section, panel: panel, reset: reset, setAll: setAll, toolbar: toolbar, reveal: reveal, isOpen: function (k) { return !!open[k]; },
    remember: function (k, v) { open[k] = !!v; save(); } };
})(typeof window !== "undefined" ? window : this);
