# User Guide

This guide covers cohort's desktop workflow, including Instant chats, Project
discussions, Agent Teams, the integrated Workbench, Git branches and worktrees,
approvals, and application settings.

For provider setup see [Providers](./providers.md). For Skills, MCP servers,
tools, permissions, and storage paths see
[Plugins, Tools, and Permissions](./plugins-and-tools.md).

## Modes: Instant and Project

The sidebar's top bar switches between two separate modes:

- **Instant** — a lightweight, single-assistant chat with no project folder
  open. New installations start here.
- **Project** — a dedicated workspace for a local folder or Git repository with
  a Multi-Agent Team, project discussions, Git worktrees, and the full Workbench.

Use Left/Right or Home/End to move keyboard focus between **Instant** and
**Project**, then Enter/Space to activate. Moving focus never starts a fresh
Instant chat.

### Instant chats without a workspace

Every explicit click on **Instant** opens a blank conversation (unsent scratch
text, images, and Context files are not carried into the new chat). Empty chats
do not accumulate in the sidebar; select an existing history row to resume it,
or reload cohort to restore the active conversation, draft, and model.

- **Single assistant:** Instant does not use a Multi-Agent Team, project
  knowledge, or Git tools.
- **Attachments:** Use **+ > Images** (or paste/drag-and-drop) for images, and
  **+ > Context files > Choose files from computer** to attach text files copied
  into that chat. Use **+ > Link** to attach an HTTPS URL as a clickable
  reference without fetching it.
- **Capabilities:** Like Project Agents, Instant starts with no Skills or MCP
  services selected. Use the model popover's **Skills** and **Tools** tabs to
  enable items from **Global > Skills & MCP**; choices persist across restarts.
  Instant includes managed non-Git built-in tools (such as Fetch and Shell under
  normal approvals) and an isolated per-session scratch directory
  (`COHORT_SESSION_DIR`).
- **Manual Terminal:** The **Tools** picker offers **Terminal** in Instant,
  starting in your Home directory. It is a manual shell, separate from the
  assistant. Files and Git Diffs are project-only.

### Project home and switching folders

Activating **Project** opens the project home (or returns to the active project
when coming from Instant; click the top-left folder name or press **Cmd+O /
Ctrl+O** to open another folder directly).

- Recent folders and worktrees appear newest first (up to 20 entries), with
  search by name or path, a **Local**, **Worktree**, or **Folder** badge, the
  last known Git branch when available, and individual
  removal (**x**) that only removes the shortcut without deleting files or
  history.
- Selecting a recent entry goes straight to chat in that exact directory. It
  restores the selected discussion or creates the first one if there is no
  history. If you switched branches outside cohort, the current branch is used;
  cohort does not switch back to the displayed branch. If the Workbench would
  cover chat, it returns to split view or hides on narrow windows without closing tabs.
- If a recent folder has become part of a parent Git repository, cohort stops
  instead of opening the larger directory. Use **Open folder** to choose the
  workspace explicitly.
- Browsing the project home does not discard drafts, create chats, mark
  background messages read, or stop running Terminals.

### Project startup

When you use **Open folder** for a project with no discussions, cohort displays a
**Project startup** page before entering chat:

- **Git repository:** Shows the current branch/worktree and working-tree status,
  recommends the safest starting action (**Create a new worktree** on a dirty
  default branch, **Create a new branch** on a clean default branch, or
  **Start here** when already on a feature branch/worktree or unborn HEAD), and
  expands branch/worktree setup forms inline.
- **Plain folder:** Offers **Initialize Git repository** (`git init` without
  creating commits) or **Start in local folder**, preserving project settings
  across initialization.
- Projects with existing discussions restore their active discussion directly.

## Working with Agent Teams

Each project has a **Project Team** shared across its **Discussions**. Only the
**Coordinator** is predefined and cannot be removed. A Team can have up to 20
members: the Coordinator and up to 19 teammates. Templates in the Agent Library
only count toward this limit when added to the Team.

Describe your goal in a discussion to the **Coordinator**:

- Questions and planning requests remain advisory and do not imply code edits.
- For implementation or review, the Coordinator can work directly or organize
  focused teammates using built-in orchestration tools:
  - `list_agent_capabilities` — searches current members, Agent Library template
    names and descriptions, connected Provider/model catalogues and safe Plugin
    metadata. Template search does not include instructions or credentials.
  - `add_agent_from_library` — adds independent copies of existing templates
    by ID and revision. It cannot create or edit templates.
  - `create_agent` — creates project teammates when there is no suitable
    member or template. They remain available in future discussions in this
    project. Neither addition tool writes to the global library. Both support
    batches and ask once for other Providers or additional capabilities.
    New teammates use the model's default context window even when the
    Coordinator uses long context. Ask for long context when a task needs it;
    the Coordinator can select it only on models that offer it.
  - `propose_agent_template` — offers a review button when you ask to save a
    teammate. Only **Save template** in the editor adds it to the library.
  - `update_agent` — updates an idle teammate while preserving omitted fields.
    Changing the model or Provider resets the context window unless the
    Coordinator explicitly selects a supported override.
  - `remove_agent` — removes one or more idle teammates after confirmation
    (unless **Allow all** is enabled), never removing the Coordinator or busy
    members.
  - `team_meeting` — gathers focused perspectives without editing files.
  - `call_agent` — delegates concrete implementation, investigation, or
    cross-model review.
- A member responding directly or working on a delegation can use `ask_peer`
  for one read-only consultation per invocation. The tool lists other non-Coordinator
  members and their availability at the start of the run. It checks again on each
  request: a teammate busy anywhere in the project returns `busy` immediately,
  without interruption or queuing. Only after a first `busy` response may the
  requester try one different qualified teammate. There is no automatic rerouting.
  If nobody suitable is available, the requester should flag missing evidence,
  continue independent work and report blockers to the Coordinator. Helpers and
  meeting participants cannot start further consultations.
- Members edit the selected workspace directly; there is no hidden Task
  pipeline or mandatory patch-apply gate. Same-directory writable invocations
  are serialized, while separate directories can run independently.
- No workflow automatically commits, pushes, publishes, or deploys.

### Creating and switching Agents

- Open **Project Team** in the discussion header and click **+** (Add team member),
  or use **New Agent** in **Settings > Repository > Agent Team**, to add an Agent
  with its own name, instructions, runtime, and Skills/MCP selections.
- In **Skills and MCP**, search by name and filter by type. **Select all**
  skips disabled and unassignable items. With filters active, **Select all
  matching** and **Clear matching** affect only the results, keeping hidden
  selections intact. Use **Selected only** to review choices or remove all
  filters and choose **Clear all** to start over. The same controls are
  available when editing Team members and Agent Library templates.
- Initial runtime values are copied once; each Agent's runtime and capability
  selections are saved independently rather than dynamically inherited from Team
  defaults.
- The sidebar tracks discussions, unread updates and work in progress. Direct
  replies from different members share one timeline. Open a delegation card
  to inspect that call, or select **All member history** for the member's entire
  history in this discussion. **Back to discussion** or clicking the current
  discussion in the sidebar restores the main timeline and reading position.
  If a member fails and the Coordinator provides automatic recovery advice,
  the answer appears in the main timeline. Internal consultations stay separate.
  Unread activity in another view stays unread.
  **View running discussion** opens the discussion without addressing the running
  Agent. In the current discussion, your recipient, draft and reply quote stay unchanged.
- A dot on a **Project Team** initial marks a pending approval or question.
  Open **Project Team** to see who is working, or click a message author to
  inspect that member.
  The side panel shows the Provider, derived Harness, model, instructions and
  assignments. Use **Skills & MCP · Add from library** and **Save Agent** to
  update the member across the project. Running members are read-only. **@ Ask**
  and Escape keep unsaved edits in memory; **Cancel** discards them. Use the
  roster menu to remove members and **Team settings** for shared configuration.
  Creating or duplicating a member does not redirect the current draft. Choose
  **Ask** in the creation notice to address the new member.
- Messages go to the Coordinator by default. In a multi-Agent Team, type `@`
  and part of a member name or instruction. Use ↑ or ↓ and Enter or Tab to
  complete a name without sending, or Esc to dismiss the suggestions.
  A non-default recipient appears as an `@Name` tag, not part of the message
  text. Select another member to replace it, or click **×** or press Backspace
  at the start of the message to return to the Coordinator.
  **Reply** quotes the selected text response. When addressing another member,
  **Quote last reply** optionally includes the previous answer. Expand the preview
  or remove it before sending. Only quoted text is copied, not original attachments.
  Selection preserves the discussion draft and attachments. After an accepted
  message the recipient returns to the Coordinator. This does not merge Agents'
  private model sessions or grant new tool permissions.
- Right-click an Agent (or discussion) or use its hover **...** menu to
  configure, rename, duplicate, archive, or delete it. Deleting a discussion
  permanently removes its saved session folder (history, attachments, tool
  outputs, approvals, and scratch files).

### Reusing Agents across projects

- In new project Teams, the Coordinator plans the work and checks the result.
  It handles simple requests directly and chooses teammates based on the task
  and their capabilities. The starter templates are examples, not required roles.
  You can rename, replace or delete them. Existing Team instructions are unchanged.
- Ask the Coordinator to use a saved template by name, for example “Add the
  Release Reviewer from my Agent Library.” It looks for current teammates
  first. If a template changes during setup or a dependency is missing, refresh
  the selection or repair the template.
- To reuse a successful teammate elsewhere, ask “Save the Release Reviewer to
  my Agent Library” and click **Review and save to Agent Library** in chat,
  or right-click the teammate and choose **Save to Agent Library**. Both open
  an editable copy of the member's current settings, not the original draft.
  Review the name, instructions and selected Skills/MCP references. Remove
  project-specific text and secrets, and describe **When to use** the template.
- In another project, click **+** inside the **Project Team** menu or use
  **New Agent** in Team settings. Search the library or choose **Create blank
  agent**. With an empty library, the blank editor opens directly.
- **Use template** opens an editable copy, not a live link. Missing, disabled,
  conflicting or failed capabilities are listed before continuing without them.
  Review the selections and runtime before clicking **Create Agent**. Templates
  do not install plugins, copy credentials, grant permissions or transfer chat
  history. Runtime and tool defaults come from the destination project.
- **Settings > Global > Agent Library** lets you create, edit, duplicate and
  delete templates. Changes do not update existing teammates.
  When cohort first creates global settings, it adds editable templates from
  the [bundled Agent definitions](../resources/agents/builtin/).
  Choose one when adding a teammate or select **Create blank agent**. Templates
  can reference Skills and MCP servers but do not install them or choose a model.
  Upgrades leave your library alone,
  even if you edited or deleted every template or never had any.

### Optional frontend demo

In **Settings > Global > Agent Library**, open **Frontend demo**. Review the
sources and choose either or both capabilities. Select a template for each or
choose **Library only**, then click **Add selected**. Matching library entries
are reused. If setup stops partway through, saved items remain available on retry.

- **frontend-design** downloads [Anthropic’s Skill](https://github.com/anthropics/skills/tree/41bbe19d1a1a7eaab5e7bb9050a417e5c6cffc8f/skills/frontend-design)
  for UI design guidance. Import requires access to public GitHub.
- **Playwright MCP** saves a local server definition. Install Node.js 20+ with
  `npx` and Chrome, then use **Start and check** in **Skills & MCP**. Starting
  the server can download and run `@playwright/mcp@0.0.88` with your OS permissions.
  The browser uses an isolated profile, not a security sandbox. Use test data.

Create new teammates from the updated templates. Existing teammates and tool
permissions do not change. Try asking the Team to improve a local web form and
verify keyboard navigation and validation messages in Chrome.

### Message composer and slash commands

- The message box starts taller when the conversation has enough space and
  stays compact in narrow or short windows. It grows as you type or paste text,
  including when lines wrap.
  Longer drafts scroll inside the box. Shortening or clearing the draft shrinks it.
- Press **Enter** or click **Send** to submit. While the Agent is busy, new
  instructions queue until the next conversation boundary (**Sending…** →
  **Queued**).
- In Instant discussions and single-Agent Teams, **Stop response** stops the
  response immediately. In a multi-Agent Team, open **Stop** beside **Send**
  and choose a responding Agent, even if only one is replying. The `@Name` tag
  affects the next message, not which response stops. Stopping a response cancels its
  child runs without rolling back completed edits.
- Click the model indicator in the composer to open the anchored Agent popover
  (**Model**, **Skills**, and **Tools** tabs). Model, Skill, and Tool
  selections in this popover save immediately for the active Agent.
  For GitHub Copilot, Claude Code and Codex built-in accounts, **Context window** appears
  alongside **Reasoning effort** when the model offers a choice. Select
  **Long context** for a larger window or **Model default** to let the Harness
  decide. Switching to an incompatible model or changing Provider clears the
  override. Custom connections never show this selector.
- Type `/` at the start of a message to open cohort's slash command menu
  (paths such as `/src/main.ts` and mid-message `/` characters are sent as plain
  text; unknown single-token `/commands` prompt before sending):

  | Command                            | Scope              | Behavior                                                                                  |
  | ---------------------------------- | ------------------ | ----------------------------------------------------------------------------------------- |
  | `/compact [focus]`                 | Project + Instant  | Summarizes prior turns into a compaction checkpoint card without invoking tools           |
  | `/review [focus]`                  | Project (Git repo) | Requests a structured, read-only code review of uncommitted changes                       |
  | `/new [title]`                     | Project + Instant  | Starts a new discussion or Instant chat                                                   |
  | `/model`                           | Project + Instant  | Opens the active Agent's live Provider/model selector                                     |
  | `/permissions [manual\|allow-all]` | Project + Instant  | Switches discussion permission mode or opens tool permission controls                     |
  | `/diff`                            | Project (Git repo) | Opens or focuses the Workbench **Git Diffs** tab                                          |
  | `/stop`                            | Project + Instant  | Stops the active user-owned response                                                      |
  | `/<skill-slug> [instructions]`     | Project + Instant  | Explicitly invokes an assigned Skill (uses `/skill:<slug>` when disambiguation is needed) |

### Web links in chat

Full HTTPS addresses and Markdown web links are underlined and use a distinct
text color. Select a link, then confirm **Open link** to open it in your default
browser. Agents are prompted to link GitHub PR references when their full HTTPS
addresses are already available.

### Image links in chat

- Local PNG, JPEG, and WebP image links use centered thumbnails that fit within 65%
  of the message column width and 35% of the visible chat history height, up to
  480 by 270 pixels. The filename appears below each thumbnail. Hover over a
  shortened name to see it in full. Link a local file
  with Markdown or put its path on a line of its own. Relative paths start at the
  selected project workspace or the Instant discussion's scratch folder. Images
  in the selected workspace or the current discussion's scratch folder show
  thumbnails automatically. For other local images, click **Open local image**
  to preview the file without moving, importing, or confirming it again.
- Click a local thumbnail, filename, or image card to open the Workbench preview.
  Use the mouse wheel or pinch on a trackpad to zoom around the pointer. Drag the
  image to pan, or choose **Fit**, **Fit width**, or **100%**. When multiple local
  images appear in the conversation, use the left and right arrows to browse them
  in order. Each image opens in **Fit**. Local images above 20 megapixels or 20 MiB
  cannot be previewed. Previewing an image does not grant Agents access to the file.
- Remote HTTPS images embedded with `![alt](url)` render inline as Markdown.
  A regular link to a remote image behaves like any other web link.

### Mermaid diagrams in chat

Fenced `mermaid` blocks in Instant and Project show their source while the
reply streams, then display a static diagram rendered locally. Use **Source**
to see the original text, **Diagram** to switch back, or **Copy Mermaid source**
to copy it from either view. If the diagram cannot render or exceeds preview
limits, cohort shows the reason and keeps the source visible. Diagram previews
do not load external assets or activate links, and Workbench file previews
still show source text.

## Workbench: Files, Terminal, and Git Diffs

Open **Tools** in the workspace header to launch **Files**, **Terminal**, or
**Git Diffs** alongside the conversation (usable even before creating a
discussion or connecting a Provider):

- Files and Git Diffs maintain one reusable tab per working directory; Terminal
  creates independent sessions (numbered **Terminal 1**, **Terminal 2**, etc.
  when multiple exist, up to 4 running shells per window).
- Each working directory retains up to 32 tabs. Drag the split divider to resize
  the workbench, or expand/restore/hide it. Narrow windows switch cleanly with
  **Back to conversation**.

### Files

- Displays folders from the selected worktree's file index (Git-tracked and
  non-ignored untracked files) with path filtering, keyboard navigation, and
  read-only syntax-highlighted previews.
- Previews accept UTF-8 text up to 1 MiB (files over 256 KiB or 5,000 lines
  render as complete plain text). Use **Refresh files** to update the index.

### Terminal

- A real interactive shell completely separate from Agent Shell tools,
  approvals, and chat history. cohort never injects decrypted Provider or MCP
  credentials into user terminals.
- Windows prefers PowerShell 7 from an absolute `PATH` entry and falls back to
  Windows PowerShell. macOS uses the login shell.
- Configure a custom monospace or Nerd Font in \*\*Settings > Global > Appearance
  > Terminal font\*\* (no shell restart required).
- Shortcuts: `Ctrl+C` interrupts the foreground process; `Ctrl+Shift+C/V`
  (Windows) or `Cmd+C/V` (macOS) copies/pastes; `Ctrl/Cmd+Shift+M` toggles `Tab`
  between shell completion and keyboard focus navigation.
- Running shells persist across hide, Settings, discussion switches, tray
  minimize, and same-directory branch/HEAD operations. Closing a running tab
  confirms stopping its shell and descendants; typing `exit` closes the tab
  automatically.

### Git Diffs

- Groups changes into **Changes** (working tree) and **Staged Changes** (index)
  with unified line-numbered diffs. Right-click a file to stage or unstage it
  without switching the current preview, or right-click a group heading to
  stage or unstage the entire group. Use `Ctrl/Cmd+click` to toggle files or
  `Shift+click` to select a range within one group. Right-click a selected file
  to act on the selection. Right-clicking another file targets only that file.
  The `+` and `−` row buttons still act on individual files.
- In **Changes**, choose **Discard Changes…** and review the file list before
  confirming. Tracked files return to their staged version, including restoring
  deleted files. Unstaged edits are lost; staged changes are preserved. Untracked
  files go to the system trash or Recycle Bin, never directly to permanent deletion.
- Write a commit message and choose **Commit staged changes** (`Ctrl/Cmd+Enter`)
  to commit only staged contents. There is no automatic stage-all, amend, or push.
- Click the branch selector to choose a branch or worktree. Use **Refresh Git Diffs**
  to reload the local view without contacting a remote. **Pull** and **Push** stay
  clickable. Their counts reflect the last known upstream, and each reports when
  there is nothing to transfer.
- **Pull** fetches the configured upstream and only fast-forwards the current
  worktree. It stops if the histories have diverged or local files would be
  overwritten. It never creates a merge commit, rebases, auto-stashes, or pushes.
- **Push** sends immediately when Git determines the destination. Git uses the
  branch's push remote, the push default, the branch's remote, a sole remote, or
  `origin`, in that order. The remote picker opens when Git has no default.
- Before a branch has an upstream, **Pull** explains how to set one. The first
  **Push** sets it after Git confirms the remote update. Pushing to a separate
  push remote keeps the existing upstream and shows no upstream-based push count.
  Only committed changes are sent; **Push** never pulls, force-pushes, or creates a PR.
- Git Diffs shows why an action stopped and what to do next. Wait for a running
  operation to finish before clicking again. If Git reports a locked index,
  choose **Retry** after the lock clears. If a change succeeded but the view
  could not refresh, choose **Refresh** to update the view without repeating
  the change. If Git did not confirm a push,
  **Check remote** verifies its result before offering a retry.
  Use Terminal to resolve divergent history, authenticate, or use remotes that
  need custom push mappings, mirroring, transport, repository hooks (including
  Git LFS), or signing.
  Git Diffs does not run local hooks or sign commits or pushes.
- Staging, unstaging, and committing work while an Agent is running without
  interrupting the run or closing Terminals. Pull is blocked while active work
  is using the source. Local status refreshes every 3 seconds while visible
  and on window focus; it does not fetch automatically.
- Text diffs are bounded to 512 KiB / 5,000 lines and 5,000 files per group;
  oversized diffs direct you to Terminal.

## Branches and worktrees

For any project inside a Git repository (including nested folders and linked
worktrees), the **Choose source workspace** selector stays visible at the
top-left of the workspace header across conversations, collapsed navigation, and
Workbench views. Instant discussions never show this selector.

In the dialog, **Choose workspace**, **New branch**, and **New worktree** switch
the form in place. All three actions stay available while you fill in the form.

- **Local folder:** Checks out an existing local branch in the project's
  original directory, preserving uncommitted edits when safe and protecting
  ignored files. If tracked changes conflict, cohort leaves the working tree
  untouched and lets you cancel or explicitly **Force checkout**.
- **Existing worktrees:** Enters the linked worktree's directory directly
  without changing its branch.
- **New branch / New worktree:** Starts from a selected branch or worktree's
  committed HEAD (uncommitted and ignored files are not copied into new
  worktrees). New worktree destinations must not already exist and must sit
  outside source worktrees and cohort data.
- Project identity, Team configuration, and discussions stay shared across the
  main checkout and all linked worktrees of the same repository. Each directory
  remembers its last selected discussion, even after restarting cohort. Switching
  branches in the same directory does not change that selection. On the first
  visit to a worktree, the project's current discussion stays selected.
- Branch checkout in cohort waits for active work using that directory to finish
  or stop. External or Agent-initiated branch/HEAD changes do not interrupt
  running Agents or split discussion history.

## Conversation activity, approvals, and background operation

### Activity cards and approvals

- Tool calls appear as compact activity rows. Known tools show the action and
  its target when available, such as `Edit file` with a file path or `Preview edit`
  for a dry run. Shell rows show up to two lines of the Agent's purpose (or
  `Run command` if omitted), followed inline by a short command preview. A single
  successful step shows its own row without an extra completion summary.
  Adjacent successful reads from the same Agent run can share a summary.
  When the same Agent starts its next reply in a run, consecutive completed
  tool calls and reasoning summaries fold into a row showing counts and elapsed
  time. Expand it to review the original entries. Running, failed and denied
  calls and approvals stay separate. MCP rows show the service name when available.
- Expand a summary or activity row by mouse or keyboard to see individual calls
  or their tool names, executing Agent, argument previews, and results. Tool
  summaries omit the Agent name because the chat is already filtered by Agent.
  The arrow follows the summary or status, but the whole row remains clickable.
  Reasoning still collapses on completion and can be expanded independently.
- Pending tool permission requests and explicit user questions appear in a
  queue above the composer, one card at a time (use previous/next controls or
  arrow keys to navigate). Pending requests from other projects remain
  accessible and identify their exact origin.
- Every approval decision (allowed, denied, answered, or cancelled) leaves an
  expandable record in the originating discussion across restarts.

### Menu bar / system tray and quitting

- Closing or minimizing the window hides cohort to the macOS menu bar or Windows
  system tray while keeping running Agents, connections, drafts, and Terminals
  alive. `Cmd+Q` / `Ctrl+Q` also minimizes to tray/menu bar.
- To exit completely, right-click the cohort tray/menu bar icon and choose
  **Quit cohort**. If Agents are actively running, cohort restores the window
  and asks for confirmation before stopping work, cleaning up terminal process
  trees, and saving state.

## Settings and appearance

Open **Settings** via the sidebar gear button or **Cmd+, / Ctrl+,** (press
**Esc** or the back arrow to return without losing drafts or reading position).

- **Global > Appearance:** Select **System**, **Light**, or **Dark** monochrome
  themes and configure **Terminal font**. Drag **Transparency** under **Floating
  surfaces** to see the effect on a sample chat in **Live preview**. Turn on
  **Accessibility > Reduce transparency** for solid backgrounds (OS accessibility
  preferences always take precedence).
- **Global > Providers:** Manage Built-in accounts and Saved custom Provider
  connections.
- **Global > Skills & MCP:** Choose **Skills** to add or review Skills, or
  **MCP Servers** to add tools, configure credentials and check connections.
  **Manage library** in chat opens the tab matching the Agent's Skills or Tools
  menu. On a library card, open **More actions** (⋯) to update, disable, enable
  or remove that item. For MCP servers, the same menu offers **Connect and check**
  (HTTP) or **Start and check** (local command). **Import from tools** and
  **Update all** cover the whole library. Use
  the name search and source or status filters to narrow results, then choose
  **View selected** to review selections across filters before importing.
  From **Add Skill** or **Add tools**, imports are limited to that type.
  Library imports preselect new, enabled items that need no configuration.
  When adding to an Agent, select the items explicitly.
- **Global > About:** View cohort version and runtime environment details, copy
  diagnostics, toggle silent update checks on startup, manually check GitHub
  Releases for newer versions with release notes and platform-matched download
  links, and open repository links.
- **Repository > Agent Team:** Edit Team members, instructions,
  runtimes, capabilities, and tool permissions (visual editor or **Edit JSON**).
  Apply changes with **Save Team** or revert with **Discard Team changes**.
- All settings live under cohort's application user-data directory
  (`settings.yaml` and `repositories/<repoKey>/team.yaml`), never inside your
  project repository.
