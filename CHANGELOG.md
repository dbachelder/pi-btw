# Changelog

All notable changes to this project are documented here.

## [0.12.0] - 2027-01-02

Supports Pi 0.85.1 through 1.x. Tested with Pi 0.85.1, 1.5.0, and 1.12.0.

Thanks @jeffdecoste for the suggestion!

### Added
- A default BTW model for every session, new or resumed, set with `"model": {"provider", "id"}`
  in `~/.pi/agent/btw.json` or a trusted project's `.pi/btw.json`. BTW uses this session's
  `/btw:model` override first, then this default, then the main thread's model. `/btw:model`
  says which one is in effect, and a model that is unknown or has no credentials is skipped
  with a warning naming the fallback. (#94, fixes #93)

## [0.11.1] - 2026-12-21

Supports Pi 0.85.1 through 1.x. Tested with Pi 0.85.1, 1.5.0, and 1.10.0, and with Pi-Bolt 1.5.0.

Thanks @WhiCCX0 for the report and the measurements!

### Added
- `package.json` declares `"messages": "read-only"`, so Pi-Bolt hands pi-btw the conversation's
  own messages instead of deep-copying the whole conversation before every request. Upstream
  Pi ignores the key. (#90, fixes #89)

### Fixed
- Extensions loaded into BTW child sessions (`extensions` and `providerExtensions` in `btw.json`)
  get copies of the main session's messages, so one that edits the messages it is handed, for
  example in `session_before_compact` during `/btw:compact`, no longer changes the main
  conversation. Children without extensions still share the messages, uncopied. (#90)

## [0.11.0] - 2026-12-17

Supports Pi 0.85.1 through 1.x. Tested with Pi 0.85.1, 1.5.0, and 1.10.0.

Thanks @zghong for the reports and the fixes in this release!

### Fixed
- Shortcuts that would shadow the keys they control are refused: a base key needs `ctrl`, `alt`,
  or `super` unless it is an F-key, so `PI_BTW_WIDTH_KEYS=escape` no longer binds `Esc`. (#84)
- Modified `escape` bindings (e.g. `alt+escape`) are rejected instead of registering a key that
  can never fire. (#84)
- The overlay's hint line was too long for ordinary terminals and got cut with no sign, hiding
  the width toggle and `Esc`; it now fits. (#84, fixes #82)
- An open slash-completion menu now shares the dialog's rows instead of always taking five, so
  the bottom border stays on screen on short terminals. (#86)
- Shrinking the terminal while the dialog is open no longer slices its bottom rows on terminals
  tall enough to hold the frame (11+ rows); shorter terminals still clip it, as before. (#86)

### Added
- `Alt+h` switches the dialog between window height and full height. Unlike `Alt+w` it re-lays
  out in place, so the draft, cursor, transcript position, and slash completion survive the
  switch, and the chosen layout stays for the session. (#86, fixes #85)
- `PI_BTW_WIDTH_KEYS` remaps the width toggle and `PI_BTW_HEIGHT_KEYS` remaps the height toggle,
  with the same comma-separated key lists as `PI_BTW_FOCUS_KEYS`. (#84, fixes #83; #86)

### Changed
- The hint line leads with `Esc` and shows each toggle's first configured key. (#84)
- A configured key list is taken literally: bad entries warn and are skipped, and a list left
  with nothing bindable disables that toggle instead of falling back to the defaults. (#84)
- A key bound by more than one toggle stays with focus, then width, then height; the later
  toggle drops it with a warning. (#84, #86)

## [0.10.1] - 2026-12-14

Supports Pi 0.85.1 through 1.x. Tested with Pi 0.85.1, 1.5.0, and 1.10.0.

### Fixed
- A tool call row no longer doubles a backslash in the model's arguments (except right before a
  quote or control character). A real line break still reads as a literal `\n`.
  Thanks @zghong for the report and the fix! (#80, fixes #79)

### Changed
- The overlay no longer rebuilds a hidden copy of its transcript widgets on every streamed
  event; it paints only what is shown. Thanks @zghong! (#81)

## [0.10.0] - 2026-12-12

Supports Pi 0.85.1 through 1.x. Tested with Pi 0.85.1, 1.5.0, and 1.10.0.

### Added
- Thinking blocks in the BTW overlay fold to a single `Thinking ...` row: click a
  block (Pi fullscreen mode) to fold it, or press `ctrl+t` to toggle every block.
  Thinking follows the main thread's `hideThinkingBlock` on Pi 0.99.0+ and stays
  visible on older Pi; the overlay never writes that setting.
- Tool results fold the same way. `ctrl+o` toggles every tool, and a click folds one
  tool once its result has arrived. A folded result shows a 5-row preview ending in
  `... (ctrl+o to expand)`.
- An expanded tool result is capped like the main session at 2000 lines or 50KB,
  whichever hits first. A result now carries a header row only where it has something
  to say: `↳ error`, `↳ truncated`, or `↳ running…` while the call is still working.
  Thanks @zghong for the report and the fix! (#77, fixes #76)

## [0.9.1] - 2026-12-10

Supports Pi 0.85.1 through 1.x. Tested with Pi 0.85.1, 1.5.0, and 1.9.0.

### Fixed
- When the BTW model runs tools in parallel, the overlay transcript now shows each
  result under the call that produced it, and a call that is still running shows
  `↳ running…` in its own block. Before, results were listed in the order they
  finished, so each one landed under the last call. Thanks @zghong for the
  detailed report! (#74, fixes #73)

## [0.9.0] - 2026-12-03

Supports Pi 0.85.1 through 1.x. Tested with Pi 0.85.1, 1.5.0, and 1.8.0.

### Added
- `providerExtensions` in `btw.json` loads a provider's extension into every BTW
  child session, so providers that serve only sessions where their extension is
  bound, such as pi-cursor-sdk, work in `/btw`, `/btw:ask`, and `/btw:summarize`.
  Their tools are discarded. Without the setting, the provider's ownership error
  now says which setting to add. Thanks @marcosdsanchez for the detailed report!
  (#71, fixes #70)
- `/btw:copy` copies the last BTW answer to the clipboard, and `/btw:copy --all`
  copies the whole hidden thread. `/btw:compact [instructions]` compacts the BTW
  sub-session context while keeping the hidden thread, so the transcript and
  handoff still work afterwards. Turns submitted during a compaction queue behind
  it. Thanks @zghong! (#67, fixes #66)

### Fixed
- `/btw` no longer fails on pi-claude-bridge models with `prompt-capture: no
  capture for this ... system prompt` (elidickinson/pi-claude-bridge#158). The
  child now inherits the parent prompt verbatim, as the main model last saw it,
  including sections extensions add each turn. BTW previously dropped those
  sections on every provider. The child prompt states the working directory
  twice again: stripping the parent's copy (#63) broke the bridge's match.
  Thanks @redreceipt! (#65)
- The focused BTW composer preserves Pi’s cursor-position marker, so IME
  candidate windows follow the side input instead of the main transcript.
  Background redraws keep the terminal cursor at the composer, and framed
  and full-width layouts retain their alignment. Thanks @chengweiv5! (#69)
- Mouse-wheel input over the BTW overlay now scrolls its own transcript in Pi
  fullscreen mode instead of the main session underneath it. Scroll boundaries
  do not leak wheel input, and scrolling does not steal keyboard focus. Legacy
  raw mouse input and keyboard scrolling remain supported. (#69)

## [0.8.1] - 2026-11-03

Supports Pi 0.85.1 through 1.x. Tested with Pi 0.85.1 and 1.5.0.

### Fixed
- `/btw`, `/btw:tangent`, `/btw:ask`, and `/btw:new` with a question no longer
  hold the main editor while the main agent is idle. In the TUI the command
  returns as soon as the BTW turn starts, so messages typed in the main editor
  run right away instead of waiting for the BTW answer. Non-TUI modes still wait,
  because the answer is delivered as a session note. Thanks @StefVdHaute for the
  detailed report! (#63, fixes #62)
- The BTW child prompt no longer states the working directory twice. BTW now
  strips the parent's `<cwd>` section (Pi 0.99+) and the parent's
  `Current working directory:` footer when it ends with a newline, as custom
  system prompts do on older Pi. (#63)

### Maintenance
- Development dependencies now target Pi 1.5.0. SDK test fixtures use plain JSON
  Schema tool parameters, because Pi 1.5's `@earendil-works/pi-ai` no longer
  re-exports TypeBox's `Type`. (#63)

## [0.8.0] - 2026-10-10

Supports Pi 0.85.1 through 1.x. Tested with Pi 0.85.1, 0.99.2, and 1.1.0.

### Added
- Slash-command completion in the BTW composer: type `/`, filter command names,
  navigate with Up/Down, and accept with Tab or Enter. Includes `/btw` and `/side`.
- Opt-in SSH workspaces for BTW via `workspace: "ssh"`, using the active parent
  pi-ssh-remote target and directory through an independent connection. Remote
  ask mode retains only read-only tools; workspace changes require a fresh thread.
- Local/remote workspace labels in the overlay and child capability prompt.

### Fixed
- Contextual `/btw` no longer fails with Anthropic `400 tool_addition/tool_removal
  references unknown tool` on Pi 1.1+. Seeded parent system messages are stripped
  of their `toolsAdded`/`toolsRemoved` declarations, so the child session declares
  only its own tools instead of emitting removals for the parent's tools.

## [0.7.1] - 2026-10-01

Supports Pi 0.85.1 through 1.x. Tested with Pi 0.99.2 and 1.0.0.

### Maintenance
- Widened Pi peer dependency ranges to support Pi 1.x. All 144 tests and the
  typecheck pass with Pi 1.0.0; the minimum supported Pi remains 0.85.1. (#54)

## [0.7.0] - 2026-09-30

Requires Pi 0.85.1 or newer. Tested with Pi 0.99.2.

### Maintenance
- Updated Pi development dependencies to 0.99.2 and Vitest to 4.1.11, with a
  refreshed dependency lockfile. The minimum supported Pi remains 0.85.1.
- CI now checks locked, minimum, and latest Pi versions, including weekly
  compatibility checks. Real SDK tests cover BTW commands, context inheritance,
  follow-ups, extension tool execution, read-only tools, and summarization.

### Added
- Opt-in headless extension tools for `/btw`, `/side`, and `/btw:tangent`, via
  global/project `btw.json` extension allowlists. Sources are selected before
  initialization, remote packages use a separate BTW cache, and extension
  startup/shutdown are handled with the child lifecycle. `/btw:ask` remains
  restricted to its built-in read-only tools; summarize remains tool-free. (#50)

### Fixed
- BTW child prompts now state their actual tool capabilities, overriding tool
  claims inherited from the main session. This includes the restricted
  `/btw:ask` tool set and the tool-free `/btw:summarize` session. (#50)

## [0.6.1] - 2026-09-23

Requires Pi 0.85.1 or newer.

### Fixed
- **Contextual BTW threads on Pi 0.87+**: `/btw`, `/btw:new`, and `/btw:ask`
  inherit the main-session context again. Child sessions now seed Pi's
  `SessionManager` before creation instead of assigning
  `session.agent.state.messages` afterward, which Pi 0.87.0 stopped honoring as
  the source of provider context. `/btw:tangent` stays intentionally
  contextless. (@evanqhuang, #48, #49)

## [0.6.0] - 2026-09-22

Requires Pi 0.85.1 or newer.

### Added
- **Read-only side questions**: `/btw:ask` opens an enforced read-only side
  thread. It inherits the current main-session context like `/btw`, but its
  child session exposes only pi's built-in read-only tools (`read`, `grep`,
  `find`, `ls`) — `bash`, `edit`, and `write` are never available, so the
  boundary is structural rather than prompt-based. The overlay labels the
  thread as read-only, the mode persists with the hidden BTW thread state, and
  switching between `/btw`, `/btw:tangent`, and `/btw:ask` recreates the child
  session so the tool surface always matches the active mode. Supports
  `--save` and continuous follow-ups. (@RooTooRD, #45; implemented in #47)
- **`/side` alias**: `/side` is registered as an alias for the `/btw` entry
  command, matching the equivalent command in Codex. It shares the same thread,
  overlay, persistence, model, and thinking settings as `/btw`; the `/btw:*`
  lifecycle namespace stays canonical. (@RooTooRD, #44; implemented in #46)

### Documentation
- Added a **DeepSeek Harness** section covering the `pi2dsh` bridge on DSH Web,
  including the `dsh-work-x` suite and the minimal `pi2dsh` + `pi-btw` install.
  (@weijiafu14, #35; #43)

## [0.5.0] - 2026-09-15

Requires Pi 0.85.1 or newer.

### Added
- **Full-width overlay toggle**: `Alt+w` switches the BTW overlay between the
  framed "window" layout and an edge-to-edge full-width layout. Full-width mode
  drops the side borders and corner glyphs so a terminal Shift+drag selection
  captures only the dialog's own text — handy for copying without pulling in
  surrounding main-screen content. The width preference is in-memory for the
  session. (@dbachelder, building on the report and prototype from @kunrenzhilu in #39)
- **Abort-first Escape while streaming**: the first `Esc` during a streaming
  response aborts the request and keeps its partial transcript visible; a
  second `Esc` dismisses the overlay. (@kunrenzhilu, #38)
- **Configurable focus shortcuts**: set `PI_BTW_FOCUS_KEYS` to remap the
  BTW focus-toggle keys when the defaults conflict with your window manager or
  terminal. (@dbachelder)

### Fixed
- **Markdown rendering** in the overlay transcript, thinking blocks, and saved
  notes, with regression coverage for tables in narrow overlays.
  (@AndrewJacop with test coverage by Dinesh Jinjala, #31)
- **Custom provider support in sub-sessions**: BTW child sessions now preserve
  extension-registered providers and legacy Pi sub-session runtimes, and keep
  the model registry method receiver intact. (@leon-zym, #30)
- **Subscription / keyless auth**: BTW sub-sessions accept subscription-based
  and configured keyless model auth without requiring an API key.
  (@juicetin, #25; follow-up by @dbachelder)
- **Mouse scrolling preserved** across TUI modes so the main session keeps its
  wheel scrolling after BTW opens and closes. (@tschuehly, #32)
- **Overlay dismissal** no longer double-closes stacked overlays or prematurely
  tears down mouse reporting. (@kurihada, #34)
- **RPC hosts**: completed BTW responses are surfaced as visible session notes
  on RPC/SDK hosts that can't open the composer overlay. (@dbachelder, #42)
- **npm package** now includes the bundled `btw` skill. (@dbachelder)

### Changed
- Upgraded to Pi 0.85.1 and added a typecheck step to CI. (@dbachelder)

## [0.4.1] and earlier

See the Git history and GitHub releases for changes prior to 0.5.0.
