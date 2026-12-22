# Run

The herdr Run mod for VS Code: mprocs in a keyboard popup. It looks for what to
run in these files, in this order, walking up from the workspace folder:

1. `herdr.procs.json`, the herdr Run mod's file.
2. `mprocs.yaml`, mprocs' own config. `shell`, `cmd`, `cwd`, `env`, `add_path`,
   `autostart` and `$select: os` work. `autorestart`, `stop` and `log` are skipped.
3. `run.procs.json`, this extension's own, in the same format as herdr's:

```json
{
  "procs": [
    { "name": "web", "cmd": "npm run dev", "cwd": "apps/web" },
    { "name": "api", "cmd": "dotnet run --project services/api", "env": { "PORT": "5000" } }
  ]
}
```

Open it with `ctrl+shift+r` or `ctrl+a r`. Type a row's letter to select it.
The `run.showLetters` setting turns the letters off, leaving j/k and the arrows.

| Key | Action |
| --- | --- |
| `j`/`k`, arrows, `ctrl+n`/`ctrl+p` | move |
| `s` / `x` / `r` | start / stop / restart |
| `u` | start every `autostart` process in the selected folder |
| `shift+x` | stop everything in the folder (asks first) |
| `enter` | show the output in the terminal panel |
| `o` | open the terminal as an editor tab |
| `,` | settings (change or turn off each key) |
| `q`, `esc` | close |

Each process runs as a VS Code task, so it gets a real terminal, and its output
stays after it ends. A process that exits on its own shows an error toast.
Workspace folders stand in for herdr spaces. Folder hint letters come from
`~/.config/herdr-app/hints.json`, the same as herdr.

Build with `npm install`, `npm test`, then `npm run package`.
