// The Jump popup inside the webview. The extension sends what to draw ("render"); this file
// draws it, owns the selection, the typed letters and the filter, and sends back the row to jump to.
// @ts-check
(function () {
  // @ts-ignore acquireVsCodeApi is provided by VS Code's webview.
  const vscode = acquireVsCodeApi();
  const app = /** @type {HTMLElement} */ (document.getElementById("app"));

  /** @type {any} the last "render" message */
  let data = null;
  /** @type {number | null} the selected row, as a number in data.rows. Null until the first draw. */
  let at = null;
  /** The hint letters typed so far, for two-letter hints. */
  let typed = "";
  /** @type {string | null} the filter text. Null while the filter box is hidden. */
  let filter = null;

  window.addEventListener("message", (e) => {
    const m = e.data;
    if (m.type === "render") { data = m; draw(); }
    else if (m.type === "reset") { at = null; typed = ""; filter = null; }
    else if (m.type === "move") { moveBy(m.step); draw(); }
  });

  /** @param {number} i a number in data.rows */
  function go(i) {
    vscode.postMessage({ type: "go", at: i });
  }

  /** The rows the filter lets through, as numbers in data.rows. */
  function visible() {
    const rows = data.rows;
    const all = rows.map((/** @type {any} */ _r, /** @type {number} */ i) => i);
    if (!filter) return all;
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter((i) => {
      const text = (rows[i].name + " " + (rows[i].where ?? "")).toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }

  /** @param {number} step */
  function moveBy(step) {
    if (!data) return;
    const shown = visible();
    if (!shown.length) return;
    const now = at === null ? -1 : shown.indexOf(at);
    at = shown[Math.max(0, Math.min(shown.length - 1, now + step))];
    typed = "";
  }

  /**
   * A key press written as "s", "ctrl-n", "enter".
   * @param {KeyboardEvent} e
   */
  function keystroke(e) {
    /** @type {Record<string, string>} */
    const named = { Enter: "enter", Escape: "escape", ArrowDown: "down", ArrowUp: "up" };
    let k = named[e.key] ?? e.key;
    if (k.length === 1) k = k.toLowerCase();
    const mods = [];
    if (e.ctrlKey) mods.push("ctrl");
    if (e.altKey) mods.push("alt");
    if (e.metaKey) mods.push("cmd");
    return [...mods, k].join("-");
  }

  window.addEventListener("keydown", (e) => {
    if (!data) return;
    const k = keystroke(e);
    let used = true;
    if (filter !== null) {
      // The filter box has the keys, except the ones that move, pick or close it.
      if (k === "escape") filter = null;
      else if (k === "enter") { if (at !== null && visible().includes(at)) go(at); }
      else if (k === "down" || k === "ctrl-n") moveBy(1);
      else if (k === "up" || k === "ctrl-p") moveBy(-1);
      else used = false;
    } else if (k === "/") { filter = ""; typed = ""; }
    else if (k === "escape") {
      if (typed) typed = "";
      else vscode.postMessage({ type: "close" });
    }
    else if (k === "q") vscode.postMessage({ type: "close" });
    else if (k === "down" || k === "j" || k === "ctrl-n") moveBy(1);
    else if (k === "up" || k === "k" || k === "ctrl-p") moveBy(-1);
    else if (k === "enter") { if (at !== null) go(at); }
    else if (/^[a-z]$/.test(k)) {
      // A row's letter jumps straight there. Two-letter hints wait for the second letter.
      const next = typed + k;
      const exact = data.rows.findIndex((/** @type {any} */ r) => r.hint === next);
      if (exact >= 0) { typed = ""; go(exact); }
      else if (data.rows.some((/** @type {any} */ r) => r.hint.startsWith(next))) typed = next;
      else { typed = ""; used = false; }
    }
    else used = false;
    if (used) { e.preventDefault(); draw(); }
  });

  /** @param {string} tag @param {string} [cls] @param {string} [text] */
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  /** The letter badge at a row's start. Typed letters and chosen letters draw in the accent color. @param {any} r */
  function badge(r) {
    const b = el("span", "badge" + (r.pinned ? " strong" : ""));
    const lit = typed && r.hint.startsWith(typed) ? typed.length : 0;
    [...r.hint].forEach((c, i) => b.append(el("span", i < lit || r.pinned ? "lit" : "", c)));
    return b;
  }

  /** @param {any} r @param {number} i a number in data.rows */
  function rowFor(r, i) {
    const row = el("div", "row " + (r.open ? "open" : "other") + (r.current ? " current" : "") + (i === at ? " on" : ""));
    row.onclick = () => go(i);
    // The first letter or digit, so ".dotfiles" shows D, not a dot.
    const avatar = el("span", "avatar", (r.name.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase());
    // Open repos get a filled avatar, the others an outline in the same color.
    if (r.open) avatar.style.background = r.color;
    else avatar.style.color = r.color;
    row.append(badge(r), avatar, el("span", "name", r.name));
    if (r.current) row.append(el("span", "tag", "current"));
    const detail = r.open ? [r.tabs === 0 ? "no tabs" : r.tabs === 1 ? "1 tab" : `${r.tabs} tabs`, r.where].filter(Boolean).join(" · ") : r.where ?? "";
    row.append(el("span", "detail", detail));
    return row;
  }

  function draw() {
    const rows = data.rows;
    // Start on the first open repo you're not in, the likeliest place to go, like alt-tab.
    if (at === null) {
      const i = rows.findIndex((/** @type {any} */ r) => r.open && !r.current);
      at = i >= 0 ? i : rows.length ? 0 : null;
    }
    const shown = visible();
    // A filter that hides the selected row moves the selection to the first one shown.
    if (shown.length && (at === null || !shown.includes(at))) at = shown[0];

    const frame = el("div", "frame");
    if (filter !== null) {
      const input = /** @type {HTMLInputElement} */ (el("input", "filter"));
      input.placeholder = "filter repos";
      input.value = filter;
      input.oninput = () => { filter = input.value; at = null; draw(); };
      frame.append(input);
      // Drawing replaces the box, so put the focus and cursor back.
      queueMicrotask(() => { input.focus(); input.setSelectionRange(input.value.length, input.value.length); });
    }

    const list = el("div", "list");
    /** @type {HTMLElement | null} */
    let selected = null;
    /** @param {string} title @param {string} [where] @param {number[]} items */
    const section = (title, where, items) => {
      if (!items.length) return;
      const box = el("div", "section");
      const label = el("div", "label", title);
      if (where) label.append(el("span", "where", ` · in ${where}`));
      box.append(label);
      for (const i of items) {
        const row = rowFor(rows[i], i);
        if (i === at) selected = row;
        box.append(row);
      }
      list.append(box);
    };
    section("Open in this window", undefined, shown.filter((i) => rows[i].open));
    section("Other repos", data.sharedFolder, shown.filter((i) => !rows[i].open));
    if (!shown.length) list.append(el("div", "dim", rows.length ? "no repo matches" : "no repos found"));
    frame.append(list);

    const legend = el("div", "legend");
    const keys = filter !== null
      ? [["↑/↓", "move"], ["enter", "jump"], ["esc", "clear filter"]]
      : [["letter", "jump"], ["j/k", "move"], ["enter", "jump"], ["/", "filter"], ["esc", "close"]];
    for (const [key, what] of keys) {
      const h = el("span", "hint");
      h.append(el("span", "key", key), el("span", "what", what));
      legend.append(h);
    }
    frame.append(legend);
    app.replaceChildren(frame);
    /** @type {HTMLElement | null} */ (selected)?.scrollIntoView({ block: "nearest" });
  }
})();
