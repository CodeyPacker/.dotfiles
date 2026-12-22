// The Run popup inside the webview. The extension sends what to draw ("render"); this file
// draws it, owns the selection and the typed letters, and sends back the keys that act.
// @ts-check
(function () {
  // @ts-ignore acquireVsCodeApi is provided by VS Code's webview.
  const vscode = acquireVsCodeApi();
  const app = /** @type {HTMLElement} */ (document.getElementById("app"));

  /** @type {any} the last "render" message */
  let data = null;
  /** @type {number | null} the selected row. Null until there is a process row to land on. */
  let at = null;
  /** The hint letters typed so far, for two-letter hints. */
  let typed = "";

  const GEAR = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>';

  window.addEventListener("message", (e) => {
    const m = e.data;
    if (m.type === "render") { data = m; draw(); }
    else if (m.type === "reset") { at = null; typed = ""; }
    else if (m.type === "move") { moveBy(m.step); draw(); }
  });

  /** @param {string} type */
  function send(type) {
    vscode.postMessage({ type, at });
  }

  /** @param {number} step */
  function moveBy(step) {
    if (!data) return;
    at = Math.max(0, Math.min(data.rows.length - 1, (at ?? 0) + step));
    typed = "";
  }

  /** Clicking or typing a folder's letter selects its first process, when it has one. @param {number} i */
  function landUnder(i) {
    const next = data.rows[i + 1];
    return data.rows[i].kind === "space" && next?.kind === "proc" ? i + 1 : i;
  }

  /**
   * A key press written the way the settings write keys: "s", "shift-x", "ctrl-n", "enter".
   * @param {KeyboardEvent} e
   */
  function keystroke(e) {
    /** @type {Record<string, string>} */
    const named = { Enter: "enter", Escape: "escape", ArrowDown: "down", ArrowUp: "up", " ": "space", Tab: "tab", Backspace: "backspace" };
    let k = named[e.key] ?? e.key;
    if (k.length === 1) k = k.toLowerCase();
    const mods = [];
    if (e.ctrlKey) mods.push("ctrl");
    if (e.altKey) mods.push("alt");
    if (e.metaKey) mods.push("cmd");
    // Shift only counts on a letter. On other keys it is part of the character (shift-1 is "!").
    if (e.shiftKey && /^[a-z]$/.test(k)) mods.push("shift");
    return [...mods, k].join("-");
  }

  window.addEventListener("keydown", (e) => {
    if (!data) return;
    const k = keystroke(e);
    const rows = data.rows;
    // A shortcut's key comes first, so a key the person gave a shortcut wins over moving around.
    const id = Object.keys(data.shortcuts).find((s) => data.shortcuts[s] && data.shortcuts[s] === k);
    let used = true;
    if (id) { typed = ""; send(id); }
    else if (k === ",") send("settings");
    else if (k === "escape") {
      if (typed) typed = "";
      else send("close");
    }
    else if (k === "q") send("close");
    else if (k === "down" || k === "j" || k === "ctrl-n") moveBy(1);
    else if (k === "up" || k === "k" || k === "ctrl-p") moveBy(-1);
    else if (k === "enter") send("peek");
    else if (data.letters && /^[a-z]$/.test(k)) {
      // Hint letters. Two-letter hints wait for the second letter.
      const next = typed + k;
      const exact = rows.findIndex((/** @type {any} */ r) => r.hint === next);
      if (exact >= 0) { at = landUnder(exact); typed = ""; }
      else if (rows.some((/** @type {any} */ r) => r.hint.startsWith(next))) typed = next;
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

  /** The letter badge at a row's start. Typed letters and chosen letters draw in the accent color. @param {any} r @param {boolean} on */
  function badge(r, on) {
    const b = el("span", "badge" + (on || r.pinned ? " strong" : ""));
    const lit = typed && r.hint.startsWith(typed) ? typed.length : 0;
    [...r.hint].forEach((c, i) => b.append(el("span", i < lit || on || r.pinned ? "lit" : "", c)));
    return b;
  }

  /** @param {string} state running | exited | stopped | working */
  function dot(state) {
    const d = el("span", "dot " + state);
    if (state !== "working") d.textContent = "●";
    return d;
  }

  function draw() {
    const rows = data.rows;
    // Start on the first process, not a folder header.
    if (at === null) {
      const i = rows.findIndex((/** @type {any} */ r) => r.kind === "proc");
      if (i >= 0) at = i;
    }
    if (at !== null) at = Math.max(0, Math.min(at, rows.length - 1));

    const frame = el("div", "frame");

    const list = el("div", "list");
    /** @type {HTMLElement | null} */
    let section = null;
    /** @type {HTMLElement | null} */
    let selected = null;
    rows.forEach((/** @type {any} */ r, /** @type {number} */ i) => {
      const on = i === at;
      const row = el("div", "row" + (on ? " on" : ""));
      if (data.letters) row.append(badge(r, on));
      row.onclick = () => { at = r.kind === "space" ? landUnder(i) : i; typed = ""; draw(); };
      if (on) selected = row;
      if (r.kind === "space") {
        section = el("div", "section");
        list.append(section);
        const avatar = el("span", "avatar", [...r.name][0]?.toUpperCase() ?? "?");
        avatar.style.background = r.color;
        row.append(avatar, el("span", "space-name", r.name), el("span", "detail", r.note));
        if (r.empty) row.append(el("span", "empty" + (r.error ? " error" : ""), r.empty));
      } else {
        row.append(el("span", "indent"), dot(r.state), el("span", "proc-name", r.name), el("span", "detail", r.detail));
      }
      (section ?? list).append(row);
    });
    if (!rows.length) list.append(el("div", "dim", data.empty || "no spaces"));
    frame.append(list);

    if (data.note) frame.append(el("div", "note", data.note));
    // The key hints, when shown, on one small line at the bottom.
    if (data.legend.length) {
      const legend = el("div", "legend");
      for (const [key, what] of data.legend) {
        const h = el("span", "hint");
        h.append(el("span", "key", key), el("span", "what", what));
        legend.append(h);
      }
      frame.append(legend);
    }
    // The settings gear sits in the frame's top right corner, outside the layout.
    const gear = el("button", "gear");
    gear.title = "Settings (,)";
    gear.innerHTML = GEAR;
    gear.onclick = () => send("settings");
    frame.append(gear);
    app.replaceChildren(frame);
    /** @type {HTMLElement | null} */ (selected)?.scrollIntoView({ block: "nearest" });
  }
})();
