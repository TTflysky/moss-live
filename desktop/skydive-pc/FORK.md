# dsh-skydive-pc fork

Fork source: `dsh-skydive@0.2.0` installed in the DSH desktop profile (`C:\Users\Administrator\.dsh\profiles\desktop\node_modules\dsh-skydive`).  
Purpose: keep MOSS-Live's phone-side access to a generic, fast Windows flow engine without depending on the DSH Windows CUA native tree reader, which crashes on `observe` in this environment.

## What changed in the fork

- Added `src/win-flow.mjs`, a generic Windows flow engine that reuses the upstream closed command grammar in `src/commands.js` (`command`, `isEnd`).
- Replaced the transport with a caller-provided fast helper (`runAction`, `getScreenInfo`, `toScreenCoords`); in MOSS-Live this is the persistent `desktop/ui-daemon.ps1` and `moss-pc-agent.mjs`.
- Added fork extensions to the plan language:
  - `window <title-substring>` — select the target window (the helper resolves by foreground title, Win32 EnumWindows, then UIA).
  - `open <target> [| args]` — open an executable/file/URL with optional arguments.
  - `focus [<title>]` — focus the target window before keyboard input.
- Supported upstream commands: `find`, `invoke`, `click` (element id/index or 0..999 full-desktop coordinates with optional `double`/`right`), `type`, `paste`, `key` (ctrl/alt/shift + key), `wait`, `expect`, `scroll up|down N`, `activate`, `show`, `done`, `refresh`.
- Unsupported upstream commands (for example `replace-lines`, `drag`, `hold`, `set`, `select`) return `UNSUPPORTED_IN_WIN_FLOW:<op>` and stop the flow; this is explicit rather than silent.

## Generic configuration

- No application names, window titles, file names or machine paths are built into the engine. Every target is supplied per call through `window`, `open`, `focus`, element labels or coordinates.
- Helper location: `moss-pc-agent.mjs` starts `ui-daemon.ps1` relative to its own directory. The carrier agent config remains in `desktop/config.json` (`host`, `port`, `token`, `workspace`, `allowShell`, `ffmpegPath`).
- The fork is imported by `moss-pc-agent.mjs` and exposed to MOSS as the `pc_flow` tool. It is not loaded into the installed DSH profile; the original plugin stays untouched.

## MCP usage

Tool name: `pc_flow`

```json
{
  "plan": "window 任意窗口标题片段\nfind 控件名称\ntype 文字\nkey ctrl+s\nexpect 预期界面文字\ndone",
  "window": "可选初始窗口标题片段"
}
```

Coordinates for the upstream `click X Y` command are full-desktop thousandths (0..999). MOSS-Live's visual mouse tools (`pc_mouse_move` / `pc_mouse_click`) continue to use the desktop video pixel space.

## Verification (2026-12-17, Windows 11, MOSS-Live desktop agent)

- Direct MCP `pc_flow` on a temporary Notepad file:
  `open notepad.exe | TEMP\\skydive-pc-test.txt`, `window skydive-pc-test`, `type hello moss pc flow`, `key ctrl+s`, `expect hello moss pc flow`, `done`
  → `ok:true`, `status:"done"`, 8/8 steps ok in 3.29s, file content read back, final UI snapshot included the text, Notepad closed by a second `pc_flow` plan.
- Phone MOSS → `moss-pc-agent` → `pc_flow` uses the same path; see the main `README.md` for the integration notes.
