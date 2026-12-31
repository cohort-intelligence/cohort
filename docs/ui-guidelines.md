# UI guidelines

These conventions apply to cohort's renderer. Follow the
[UI feature workflow](../AGENTS.md#development-and-validation) before writing
code and [Desktop acceptance](../CONTRIBUTING.md#desktop-acceptance) after
changing the UI.

## Visual design

- **Visual character:** a compact, quiet, monochrome desktop workbench, with
  reading and task controls ahead of introductory prose or decorative cards.
  Reserve color for meaningful status, errors, diffs and syntax rather than
  unrelated brand accents.
- **Tokens first:** use [theme tokens](../src/renderer/tokens.css) and existing
  component styles for colors, borders, radii, spacing and elevation. Keep
  System/Light/Dark support; do not hardcode a dark-only surface or introduce a
  parallel theme system.
- **Materials:** navigation and floating surfaces can use existing acrylic
  tokens; conversations, code and evidence keep opaque reading surfaces. Tint
  backgrounds, not whole containers of active text. Respect reduced
  transparency, increased contrast and forced colors; solid fallbacks are part
  of the design.
- **Selection:** selected tabs and navigation items use whole-item highlights.
  Do not add a leading accent strip, left-side emphasis line or directional
  inset shadow. Keyboard focus remains separately visible.
- **Typography and icons:** reuse the UI/monospace stacks and control scale in
  [base styles](../src/renderer/styles/base.css), `lucide-react` icons and
  [shared branding assets](../resources/branding/). Expanded navigation
  normally uses the wordmark; collapsed and narrow macOS navigation use the
  symbol. Both use the same straight, parallel-sided cut (24 units on the
  512-unit grid). The [identity generator](../design/brand-options/cohort/identity.py)
  widens the cut to at least 1.5 px in small native icons. Do not invent
  another logo or icon family.

## Layout and navigation

- **Integrated chrome:** Windows/macOS have no separate system title bar.
  Preserve shared header sizing and native-control clearance tokens, including
  Windows DPI changes and macOS traffic lights. Keep interactive elements
  outside drag regions.
- **Core Git access:** Any open project discussion inside a Git repository,
  including nested folders and worktrees, keeps a visible branch/worktree
  selector at the top-left of the workspace header. Opening discussions,
  collapsing navigation or changing Workbench views must not hide it or require
  opening Git Diffs first. On the dedicated Project Startup page (before a
  discussion is open), the header omits the redundant repository name,
  branch/folder selector and `Workspace` breadcrumb because those workspace
  choices live directly on the Startup page. Instant discussions must not show
  this project-only selector, even when a manual terminal uses a Git directory.
  Do not remove, relocate or weaken this core feature as incidental UI cleanup;
  any necessary change needs an explicitly justified requirement, documentation
  and focused regression coverage.
- **Responsive layout:** use existing pane measurement, limits, resize handles
  and container breakpoints, not independent viewport guesses or duplicated
  constants. Compact/expanded presentation must not overwrite saved size
  preferences or remount conversations, forms and running terminal hosts.

## Dialogs and focus

Use [Import from tools](../src/renderer/plugins/ImportFromToolsDialog.tsx) as
the three-part layout reference for all cohort-owned dialogs, including
confirmation and result dialogs. Keep the same frame across steps and states,
with subtle dividers between the three regions using existing theme tokens.

- **Header:** left-align the title. Never add a top-right close (`×`) button when
  the footer provides Cancel, Close or Done.
- **Body:** place the main content, form or result here. Only the body scrolls
  when space is limited; the header and footer stay visible.
- **Footer:** put the primary action on the right, after any secondary actions.
  A Back action may sit on the left. Cancel and Escape close the dialog directly
  (when not busy with an in-flight request) without showing a discard-draft
  confirmation warning.

Reuse native dialogs/popovers and shared lifecycle hooks. Preserve labels,
keyboard navigation, focus return and IME behavior. Hidden surfaces must not
remain interactive, steal focus or mark unread content as read. Dialog-specific
busy, dirty and cancellation policies remain with their owner.

## Conversation cards and feedback

- **Conversation cards:** every card in the chat timeline defaults to a compact,
  collapsed summary that the user can expand by mouse or keyboard. Keep streaming
  content and pending choices expanded by default; collapse that card when
  streaming ends or the choice is saved. Each card opens independently: updates
  to other cards must not close one the user opened. Keep spacing between cards
  and adjacent replies consistent whether the card is collapsed or expanded.
  Compact-row icons align with the first text line when targets wrap. The
  [timeline architecture](architecture.md#conversation-timeline) covers event
  identity, grouping and disclosure.
- **Feedback:** keep concise loading, disabled, empty, error and retry states.
  Failed operations retain drafts and selections; prevent duplicate submissions
  without disabling unrelated passive reads or silently replacing user choices.
  Preserve save contracts: per-Agent runtime selections save immediately, while
  Team forms and Provider/endpoint definitions retain their explicit save controls.
  Do not repeat what the interaction already communicates in UI copy. For example,
  omit reminders that selections save immediately when the controls make this clear.

### Tool titles in chat history

Every non-MCP tool must have a short, verb-first title in the conversation
summary, including tools that change the Team. Show `Update Agent`, not
`app/update_agent` or `update_agent`. The action must make sense even when
arguments are missing or truncated. A bounded, redacted target may add context;
never use raw arguments as the title. Keep the original tool identity in the
expanded details for troubleshooting.

Register cohort-owned names in the [shared tool catalog](../src/shared/host-tool-names.ts)
and add a matching action and icon to the [summary rules](../src/renderer/conversation/tool-activity.ts)
in the same change. Cover both the bare name and the `app/` or `builtin/` ID in
[conversation tests](../test/renderer/conversation/activity-groups.test.ts).
For native tools, cover the names emitted by the Harness, including prefixes.
Keep dedicated Agent call and Team meeting cards where available. MCP tools,
including bundled MCP servers, retain their own presentation rules.

## CSS organization

[styles.css](../src/renderer/styles.css) imports ordered
[domain modules](../src/renderer/styles/). Preserve import and rule order during
splits without adding cascade layers or changing selectors. Workbench overrides
stay after its layout, files, terminal and syntax rules. Vite resolves these
local imports at build time; they are not extra browser request chains.
