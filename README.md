# pi-btw

[![CI](https://github.com/dbachelder/pi-btw/actions/workflows/ci.yml/badge.svg)](https://github.com/dbachelder/pi-btw/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/pi-btw.svg)](https://www.npmjs.com/package/pi-btw)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A small [pi](https://github.com/earendil-works/pi-mono) extension that adds a `/btw` side conversation channel.

`/btw` opens a real pi sub-session with coding-tool access, and it runs immediately even while the main agent is still busy.

![BTW overlay example](docs/btw-overlay.png)

## What it does

- opens a parallel side conversation without interrupting the main run
- runs that side conversation as a real pi sub-session with `read` / `bash` / `edit` / `write` tool access
- keeps a continuous BTW thread by default
- accepts `/side` as an alias for the `/btw` entry command
- supports `/btw:tangent` for a contextless side thread that does not inherit the current main-session conversation
- supports `/btw:ask` for a read-only side thread that inherits main-session context but exposes only `read` / `grep` / `find` / `ls`
- opens a focused BTW modal shell with its own composer and transcript
- keeps the BTW overlay open while you switch focus back to the main editor with `Alt+/` (remappable)
- keeps BTW thread entries out of the main agent's future context
- supports BTW-only model and thinking overrides without changing the main thread settings
- lets you inject the full thread, or a summary of it, back into the main agent
- optionally saves an individual BTW exchange as a visible session note with `--save`

## Install

pi-btw supports Pi 0.85.1 through 1.x.

Development dependencies target Pi 1.5.0. CI runs the tests and typecheck
against the locked dependencies, Pi 0.85.1, and the latest published Pi release
on each PR and weekly. Pi 1.5.0 requires Node.js 22.19.0 or newer.

### From npm

```bash
pi install npm:pi-btw
```

### From git

```bash
pi install git:github.com/dbachelder/pi-btw
```

Then reload pi:

```text
/reload
```

### From a local checkout

```bash
pi install /absolute/path/to/pi-btw
```

## Usage

```text
/btw what file defines this route?
/side what file defines this route?
/btw how would you refactor this parser?
/btw --save summarize the last error in one sentence
/btw:new let's start a fresh thread about auth
/btw:tangent brainstorm from first principles without using the current chat context
/btw:ask what does this module do?
/btw:ask --save explain the latest test failure
/btw:model openai gpt-5-mini openai-responses
/btw:thinking low
/btw:inject implement the plan we just discussed
/btw:summarize turn that side thread into a short handoff
/btw:copy
/btw:copy --all
/btw:compact keep the decisions and open questions
/btw:clear
```

## Commands

### `/btw [--save] <question>`

- runs right away
- works while pi is busy
- creates or reuses a real BTW sub-session instead of a one-off completion call
- continues the current BTW thread
- opens or refreshes the focused BTW modal shell
- streams into the BTW modal transcript/status surface
- on RPC/SDK hosts, displays completed inline-question responses as visible session notes instead
- composer-only `/btw` requires the TUI; pass the question inline on RPC/SDK hosts
- persists the BTW exchange as hidden thread state
- with `--save`, also saves that single exchange as a visible session note

### `/side [--save] <question>`

- alias for `/btw`, matching the equivalent command in Codex
- shares the same thread, overlay, persistence, model, and thinking settings as `/btw`
- `/btw` stays canonical; lifecycle commands remain under the `/btw:*` namespace, so there is no `/side:new` or `/side:clear`

## Overlay controls

- the focused composer keeps the terminal cursor at the BTW input for IME candidate positioning, including during background main-session redraws
- mouse-wheel input over BTW scrolls its transcript without scrolling the main session, including at the top/bottom boundaries; recent Pi fullscreen versions route wheel input outside BTW to the main session (on Pi 0.85.x, switch focus to the main editor first)
- `Up` / `Down` and `PageUp` / `PageDown` scroll the focused BTW transcript (Up/Down navigate suggestions while slash completion is open)
- thinking blocks and tool results fold. The fold state lives in the overlay only: it is never written to settings, and `/btw:new`, `/btw:clear`, a mode switch, or a restored thread resets it
  - thinking blocks: a folded block is one `Thinking ...` row. Blocks follow the main thread's `hideThinkingBlock` (visible unless the main session hides thinking) on Pi 0.99.0 or newer, and stay visible on older Pi, which cannot read that setting. In Pi fullscreen mode a click anywhere inside a block folds just that block; `ctrl+t` (follows a remapped `app.thinking.toggle`) toggles every block
  - tool results: each result sits directly under the call that produced it, even when parallel calls finish out of order. In Pi fullscreen mode a click inside a block folds that tool once its result has arrived; `ctrl+o` (follows a remapped `app.tools.expand`) toggles every tool. A folded result shows a 5-row preview ending in `... (ctrl+o to expand)`, the only sign of a fold since the badge row carries no arrow. An expanded result shows the whole output, capped like the main session at 2000 lines or 50KB, whichever hits first. A plain result carries no header row; a failure is labelled `↳ error` in the failure's colour, a capped result `↳ truncated` (`↳ error · truncated` when both apply), and a tool still working keeps `↳ running…` above the output it has streamed so far
- `Alt+w` switches the overlay between its framed window layout (inset from the terminal edges) and a full-width layout; `Alt+h` switches the dialog between the window height and the full height. `Alt+h` re-lays out in place, so your draft, cursor, transcript position, and slash completion survive the switch
- full-width mode makes terminal Shift+drag selection capture only the dialog's own text, which is handy for copying without pulling in surrounding main-screen content
- window mode keeps the full box frame; full-width mode drops the side borders and corner glyphs (keeping only horizontal rules) so those border columns never land inside a drag selection
- `Alt+/` toggles focus between BTW and the main editor without closing the overlay; `Super+/` and `Ctrl+Alt+w` work as fallbacks
- set `PI_BTW_FOCUS_KEYS`, `PI_BTW_WIDTH_KEYS`, or `PI_BTW_HEIGHT_KEYS` to remap a toggle that conflicts with your window manager or terminal; each value is a comma-separated list of key identifiers such as `PI_BTW_FOCUS_KEYS="ctrl+/,ctrl+alt+b"` and replaces that toggle's defaults entirely
- identifiers combine `ctrl`, `shift`, `alt`, and `super` with one base key (letter, digit, symbol, or named key like `enter`/`f5`); the base key needs `ctrl`, `alt`, or `super` unless it is an F-key, and `escape` cannot be bound at all (bare `escape` dismisses the overlay, and pi-tui refuses any modifier on it). Unset uses the defaults; any other value is taken literally, so bad entries warn and are skipped, and a list left with nothing bindable disables that toggle
- a key bound by more than one list stays with focus first, then width, then height; the later list drops it with a warning
- the hint line shows each toggle's first key with its toggle name (`Alt+w width · Alt+h height`)
- while BTW is streaming, the first `Esc` aborts the request and keeps its partial transcript visible; press `Esc` again to dismiss
- while BTW is idle, `Esc` dismisses the overlay immediately
- BTW now opens top-centered so the main session remains visible underneath it

### `/btw:new [question]`

- clears the current BTW thread
- starts a fresh thread that still inherits the current main-session context
- optionally asks the first question in the new thread immediately
- if no question is provided, opens a fresh BTW modal ready for the next prompt

### `/btw:tangent [--save] <question>`

- starts or continues a contextless tangent thread
- does not inherit the current main-session conversation
- if you switch from `/btw` to `/btw:tangent` (or back), the previous side thread is cleared so the modes do not mix
- opens or refreshes the same focused BTW modal shell
- with `--save`, also saves that single exchange as a visible session note

### `/btw:ask [--save] <question>`

- starts or continues an enforced read-only side thread
- inherits the current main-session conversation, exactly like `/btw`
- exposes only pi's built-in read-only tools (`read`, `grep`, `find`, `ls`); `bash`, `edit`, and `write` are never available to it
- follows up read-only for the lifetime of the thread
- identifies the thread as read-only in the overlay title
- if you switch between `/btw`, `/btw:tangent`, and `/btw:ask`, the previous side thread is cleared and the child session is recreated so the capability boundary stays unambiguous
- opens or refreshes the same focused BTW modal shell
- with `--save`, also saves that single exchange as a visible session note

### `/btw:clear`

- dismisses the BTW modal/widget
- clears the current BTW thread

### `/btw:copy [--all]`

- copies the last BTW answer to the system clipboard
- with `--all`, copies the whole hidden thread as `User:`/`Assistant:` blocks separated by `---`
- waits for an in-flight turn first, so it copies the answer you just saw
- never clears or disposes the thread; clipboard failures are reported without losing it

### `/btw:compact [instructions]`

- compacts the BTW sub-session context with the current effective BTW model, keeping the hidden thread
- optional `instructions` are passed to the summarizer, like pi's own `/compact`
- waits for the current BTW turn to finish before compacting
- after compaction the hidden thread becomes the handoff source, because the child's rewritten message list no longer lines up with the seeded offset; `/btw:inject` and `/btw:summarize` still send every exchange
- pi keeps roughly the last 20k tokens when compacting, so a short BTW thread reports that it is too small to compact, and re-running right after a compaction reports that the thread is already compacted; both leave the thread untouched
- a failed compaction is reported and leaves the thread untouched

### `/btw:inject [instructions]`

- sends the full BTW thread back to the main agent as a user message
- if pi is busy, queues it as a follow-up
- clears the BTW thread after sending

### `/btw:summarize [instructions]`

- summarizes the BTW thread with the current effective BTW model
- always runs summarize with thinking off, even if BTW chat is using a thinking override
- injects the summary into the main agent
- if pi is busy, queues it as a follow-up
- clears the BTW thread after sending

### `/btw:model [<provider> <model> <api> | clear]`

- with no args, shows the current effective BTW model and where it comes from: this session's override, the [default in `btw.json`](#default-btw-model), or the main thread
- with values, sets a BTW-only model override for this session
- `clear` removes the override, so BTW uses the `btw.json` default if there is one, otherwise the main thread model
- BTW picks the first usable model in that order: override, `btw.json` default, main thread model. A model that has no credentials, or a default that isn't a known model, is skipped with a warning naming the model BTW falls back to

### `/btw:thinking [<level> | clear]`

- with no args, shows the current effective BTW thinking level and whether it is inherited or overridden
- with a value, sets a BTW-only thinking override for normal BTW chat
- `clear` removes the override and returns BTW to inheriting the main thread thinking level
- changing `/btw:model` or `/btw:thinking` disposes the current BTW sub-session and applies the new settings on the next BTW prompt while preserving the hidden thread

## Behavior

### Real sub-session model

BTW is implemented as an actual pi sub-session with its own in-memory session state, transcript events, and tool surface.

- contextual `/btw` threads seed that sub-session from the current main-session branch while filtering out BTW-visible notes from the parent context
- `/btw:tangent` starts the same BTW UI in a contextless mode with no inherited main-session conversation
- `/btw:ask` seeds the same main-session context as `/btw` but restricts the child session's tool surface to pi's read-only tools, so the boundary is structural rather than prompt-based
- BTW can inherit the main thread model/thinking settings, use a default model from `btw.json`, or use BTW-only overrides via `/btw:model` and `/btw:thinking`
- `/btw:summarize` uses the current effective BTW model but keeps thinking off
- the overlay transcript/status line is driven from sub-session events, so tool activity, streaming deltas, failures, and recovery are all visible without scraping rendered output
- child prompts preserve the main session's instructions and append an authoritative list of their own tools; inherited tool/skill instructions and historical tool calls do not grant additional capabilities
- handoff commands (`/btw:inject` and `/btw:summarize`) read from the BTW sub-session thread rather than maintaining a separate manual transcript model, except after `/btw:compact`, where the child's rewritten messages no longer map onto the hidden thread and handoff falls back to the recorded exchanges

### Default BTW model

To give BTW its own model in every session, new or resumed, without changing
the main thread's model, set `model` in `~/.pi/agent/btw.json` (or `btw.json`
in your `PI_CODING_AGENT_DIR`):

```json
{
  "model": { "provider": "anthropic", "id": "claude-haiku-4-5" }
}
```

`provider` and `id` are the first two values you would pass to `/btw:model`;
BTW looks the model up in Pi's model registry, which supplies its API. A
trusted project's `.pi/btw.json` can set its own `model`, which replaces the
global one.

A session's `/btw:model` override still wins, and `/btw:model clear` returns
to this default. If the default isn't a known model, has no credentials, or
`btw.json` can't be read, BTW warns and uses the main thread model. The file is
read each time BTW starts a child session, so an edit applies from the next
BTW prompt after `/btw:clear`, or in any new session.

### Opt-in extension tools

BTW loads no extensions by default. To enable tools such as `web_search` and
`fetch_content` in `/btw`, `/side`, and `/btw:tangent`, create
`~/.pi/agent/btw.json` (or `btw.json` in your `PI_CODING_AGENT_DIR`):

```json
{
  "extensions": ["npm:pi-web-access"]
}
```

A trusted project's `.pi/btw.json` can override this list. Lists replace rather
than merge; `{"extensions": []}` disables global BTW extensions for that
project. An omitted `extensions` key inherits the global list. Untrusted
projects do not contribute configuration. Config is read when a child session
is created; use `/btw:clear` to apply changes to an existing thread.

Sources can be Pi `npm:` or `git:` packages, or local extension files/package
directories. Local paths are relative to the config file's directory. Remote
packages are resolved into a separate BTW cache under the agent directory's
`btw/` folder and can be installed on first use. Pin a source version when you
need reproducible behavior.

Only listed sources are loaded. BTW runs their lifecycle handlers headlessly
(`ctx.hasUI === false`) and exposes their tools alongside `read`, `bash`,
`edit`, and `write`, including tools registered at startup. The capability
note follows the child's active tools. Load/startup errors stop child creation
and are reported with the failing source; clear, mode/model changes, and parent
shutdown run extension cleanup before disposal.

Choose extensions that support headless sessions. Tools requiring interactive
dialogs (such as `ask_user`) need additional UI integration. BTW does not import
extension skills, prompt templates, themes, widgets, or shortcuts into its UI.
Extensions are trusted code, not sandboxed: separate package installs avoid
sharing the parent's cached extension factory, but extensions may still use
shared files or external services. A local source already registered by the
parent is rejected; use an `npm:` or `git:` source for a separate install.

`/btw:ask` ignores the `extensions` setting and never loads extension tools.
It reads only the workspace selection and retains its read-only tool set. `/btw:summarize` remains tool-free. Extension
configuration is machine/project configuration, not persisted in hidden
conversation-history entries.

### Provider extensions

Some providers serve only sessions where their own extension is loaded and
bound. [pi-cursor-sdk](https://github.com/fitchmultz/pi-cursor-sdk) is one:
without it, a Cursor model that works in the main session fails in BTW with
`no native session request receipt`. List those packages under
`providerExtensions`:

```json
{
  "providerExtensions": ["npm:pi-cursor-sdk"]
}
```

BTW installs and loads each provider extension in every child session,
including `/btw:ask` and `/btw:summarize`, so the child gets its own provider
registration. Provider extensions contribute their model provider and lifecycle
only: tools they register are discarded, so every mode keeps its usual Pi tool
set. The list follows the same rules as `extensions`: a trusted project's list
replaces the global one, sources use the same formats, and a local source the
parent already loaded is rejected. Run `/btw:clear` to apply changes to an
existing thread.

Pi's tool list does not limit what a provider runs itself. Cursor runs its own
native tools even when Pi offers none, so `/btw:ask` and `/btw:summarize` are
read-only and tool-free only for Pi tools. See pi-cursor-sdk's
`PI_CURSOR_NATIVE_TOOLS` setting to restrict Cursor.

### SSH workspaces

BTW uses local tools by default, even when the parent uses an SSH workspace.
The overlay identifies its workspace, and the capability note tells the child
where its tools operate. To use the active parent SSH workspace, set this in
`~/.pi/agent/btw.json` or a trusted project's `.pi/btw.json`:

```json
{
  "workspace": "ssh"
}
```

This requires `@99percentpeople/pi-ssh-remote` 0.6.2 or newer in the parent.
Do not add that package to BTW's `extensions` list. BTW uses its public transport
and remote adapter APIs directly, creates a separate connection to the parent's
selected target/port/directory, and never runs its extension factory or lifecycle
handlers. Authentication uses SSH keys, your SSH agent, and the parent's SSH
config file; BTW does not copy passwords or open password dialogs.

`/btw`, `/side`, and `/btw:tangent` expose remote `read`, `bash`, `edit`, and
`write`. `/btw:ask` exposes only remote `read`, `grep`, `find`, and `ls` and
still loads no arbitrary extensions. Connection and tool failures are reported;
there is no fallback to local operations. Local instructions and session files
remain local, and remote shells use the remote environment.

Use `/btw:clear` after changing the parent host/directory, running `/ssh-exit`,
or changing workspace configuration. An existing remote thread blocks further
operations after parent workspace changes or disconnects, and saved threads
cannot resume against a different workspace. A new SSH thread requires an active
parent SSH workspace. Set `"workspace": "local"` to select local tools explicitly.
The project setting overrides the global setting independently of `extensions`;
untrusted project settings are ignored.

### In-modal slash behavior

Type `/` at the start of the composer to see BTW-owned commands. Keep typing to
filter, use Up/Down to select, and Tab or Enter to complete a partial command.
Completion inserts the command and a trailing space without submitting. Enter on
an exact command or with arguments submits normally. Escape closes the list
first; a subsequent Escape keeps the existing abort/dismiss behavior. The menu
shares space with the transcript rather than growing the modal.

Inside the BTW modal composer, slash handling is split at the BTW/session boundary:

- `/btw`, `/side`, `/btw:new`, `/btw:tangent`, `/btw:ask`, `/btw:clear`, `/btw:copy`, `/btw:compact`, `/btw:model`, `/btw:thinking`, `/btw:inject`, and `/btw:summarize` stay owned by BTW because they control BTW lifecycle, configuration, or handoff behavior
- any other slash-prefixed input is routed through the BTW sub-session's normal `prompt()` path
- this means ordinary pi slash commands like `/help` are handled by the sub-session instead of being rejected by a modal-only fallback
- if the sub-session cannot handle a slash command, BTW surfaces the real sub-session failure through the transcript/status state instead of inventing an "unsupported slash input" warning

This keeps BTW-owned lifecycle commands explicit while giving the side conversation the same slash-command surface as the underlying sub-session.

## Behavior

### Hidden BTW thread state

BTW exchanges are persisted in the session as hidden custom entries so they:

- survive reloads and restarts
- rehydrate the BTW modal shell for the current branch
- preserve whether the current side thread is a normal `/btw` thread, a contextless `/btw:tangent`, or a read-only `/btw:ask` thread
- preserve the current BTW-only model and thinking overrides for that session history
- stay out of the main agent's LLM context

### Visible saved notes

If you use `--save`, that one BTW exchange is also written as a visible custom message in the session transcript.

## Why

Sometimes you want to:

- ask a clarifying question while the main agent keeps working
- think through next steps without derailing the current turn
- explore an idea, then inject it back once it's ready

## Included skill

This package also ships a small `btw` skill so pi can better recognize when a side-conversation workflow is appropriate.

It helps with discoverability and guidance, but it is not required for the extension itself to work.

## Development

The extension entrypoint is:

- `extensions/btw.ts`

The included skill is:

- `skills/btw/SKILL.md`

To use it without installing:

```bash
pi -e /path/to/pi-btw
```

## DeepSeek Harness

pi-btw also runs unmodified on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) through the [pi2dsh](https://github.com/weijiafu14/pi2dsh) compatibility bridge.

For DSH Web, install the **dsh-work-x** suite, which includes pi-btw, pi2dsh, a browser side-chat window, and other extensions:

```bash
dsh plugin --profile web add dsh-work-x
```

To install just the bridge and this extension instead:

```bash
dsh plugin --profile web add pi2dsh
dsh plugin --profile web add pi-btw
```

Restart DSH after installation, then use `/btw <question>` to start a side conversation. The suite presents it in a browser side-chat window backed by a native DSH child session. DSH uses hyphens for the command family: for example, `/btw:inject` becomes `/btw-inject`.

See the [DSH side-conversation guide](https://github.com/weijiafu14/pi2dsh/tree/main/examples/side-conversation) for CLI-only installation, usage, and screenshots, and the [versioned validation results](https://github.com/weijiafu14/pi2dsh/tree/main/community/release-0.25.1) for the tested releases. Report DSH integration problems to [pi2dsh](https://github.com/weijiafu14/pi2dsh/issues).

## License

MIT
