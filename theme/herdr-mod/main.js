// Theme: switches this computer between light and dark mode, then closes.
// Opened by a key (mod.open:theme-toggle). It runs the dotfiles' theme script, which saves
// the mode and sets Herdr's appearance, so the shell's `theme toggle` and this do the same thing.
//
// When switching fails, it finds out why and opens a setup dialog (this mod again, with
// props.setup) that says how to fix it. A switch that works behaves exactly as before.

import { View, div } from "gpui-kit";
import { exec, home, notify, props, closeOverlay, openOverlay, checking, window, theme } from "herdr";
import * as fs from "fs/promises";

const DIR = () => `${home()}/.dotfiles/theme`;
const isWindows = () => window().platform === "windows";
const scriptPath = () => `${DIR()}/${isWindows() ? "theme.ps1" : "theme.sh"}`;

/** The theme script for this platform, in the dotfiles repo. */
function themeCommand() {
  const dir = DIR();
  return isWindows()
    ? ["pwsh", ["-NoProfile", "-File", `${dir}/theme.ps1`, "toggle"]]
    : ["sh", [`${dir}/theme.sh`, "toggle"]];
}

/** @param {unknown} e */
const message = (e) => String(/** @type {any} */ (e)?.message ?? e);

/**
 * Runs the theme script. On Windows without PowerShell 7 (pwsh), it tries Windows PowerShell,
 * which every Windows has.
 */
async function runToggle() {
  const [command, args] = themeCommand();
  try {
    return { command, result: await exec(command, args) };
  } catch (e) {
    if (isWindows() && /not found/i.test(message(e))) {
      try { return { command: "powershell", result: await exec("powershell", args) }; } catch { /* report pwsh below */ }
    }
    return { command, result: { code: 1, stdout: "", stderr: message(e) }, failedToStart: true };
  }
}

/**
 * Works out why switching failed and what to do about it.
 * @param {{ command: string, result: { code: number, stdout: string, stderr: string }, failedToStart?: boolean }} run
 * @returns {Promise<{ problem: string, steps: string[], detail: string }>}
 */
async function diagnose(run) {
  const script = scriptPath();
  const detail = (run.result.stderr || run.result.stdout || "").trim();
  if (!(await fs.exists(script).catch(() => false))) {
    return {
      problem: `The theme script is missing: ${script}`,
      steps: [
        "This mod runs the theme script from your dotfiles repo.",
        "Clone your dotfiles to ~/.dotfiles, or check that the theme folder is in it.",
        "Then press the key again.",
      ],
      detail: "",
    };
  }
  if (run.failedToStart) {
    return {
      problem: `Could not start ${run.command}.`,
      steps: isWindows()
        ? ["Install PowerShell 7: winget install Microsoft.PowerShell", "Restart Herdr so it sees the new program, then press the key again."]
        : [`Check that ${run.command} is installed and on your PATH, then press the key again.`],
      detail,
    };
  }
  if (run.result.code !== 0) {
    return {
      problem: `The theme script failed (exit code ${run.result.code}).`,
      steps: [`Run it in a terminal to see the full error: ${isWindows() ? `pwsh -File "${script}" toggle` : `sh "${script}" toggle`}`],
      detail,
    };
  }
  return {
    problem: "The theme script ran but didn't print light or dark.",
    steps: ["Check that the script ends by printing the new mode, then press the key again."],
    detail,
  };
}

export default class ThemeToggle extends View {
  init(_props, cx) {
    this.text = "Switching theme…";
    /** @type {{ problem: string, steps: string[], detail: string } | null} */
    this.setup = props()?.setup ?? null;
    if (this.setup) return; // the setup dialog only shows what to fix
    if (checking()) return; // herdr-app check runs init for real: don't switch the theme then
    cx.spawn(async cx => {
      const run = await runToggle();
      const result = run.result;
      const mode = result.stdout.trim();
      const overlay = props()?.overlay;
      if (result.code === 0 && (mode === "light" || mode === "dark")) {
        notify({ title: mode === "light" ? "Light mode" : "Dark mode", level: "success", timeout: 2000 });
      } else {
        const setup = await diagnose(run);
        notify({ title: "Could not switch the theme", body: setup.problem, level: "error" });
        if (overlay) closeOverlay(overlay);
        openOverlay({ mod: "theme-toggle", kind: "dialog", width: 520, height: 300, props: { setup } });
        cx.notify();
        return;
      }
      if (overlay) closeOverlay(overlay);
      cx.notify();
    });
  }

  render() {
    const t = theme();
    if (this.setup) return this.renderSetup(t, this.setup);
    return div().size_full().flex().items_center().justify_center().p(12).text_size(12)
      .text_color(t.muted ?? t.foreground).child(this.text);
  }

  /** @param {any} t @param {{ problem: string, steps: string[], detail: string }} s */
  renderSetup(t, s) {
    const close = () => { const o = props()?.overlay; if (o) closeOverlay(o); };
    const button = (/** @type {string} */ id, /** @type {string} */ label, /** @type {() => void} */ act) =>
      div().id(id).px(12).h(28).flex().items_center().rounded(8).border_1().border_color(t.border)
        .text_size(12).text_color(t.foreground).cursor_pointer().on_click(() => act()).child(label);
    return div().size_full().flex().flex_col().gap(10).p(20).text_size(13).text_color(t.foreground)
      .child(div().text_size(15).child("Theme toggle needs setup"))
      .child(div().text_color(t.accent ?? t.foreground).child(s.problem))
      .child(div().flex().flex_col().gap(4).children(s.steps.map((step, i) =>
        div().text_color(t.muted ?? t.foreground).child(`${i + 1}. ${step}`))))
      .when(Boolean(s.detail), (el) => el.child(div().p(8).rounded(6).bg(t.raised ?? t.background)
        .text_size(11).text_color(t.muted ?? t.foreground).child(s.detail.slice(0, 600))))
      .child(div().flex_1())
      .child(div().flex().gap(8).justify_end()
        .child(button("setup-close", "Close", close))
        .child(button("setup-retry", "Try again", () => { close(); openOverlay({ mod: "theme-toggle", kind: "popup", width: 220, height: 60 }); })));
  }
}
