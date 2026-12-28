# Changelog

All notable changes to Cetus Note are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.16] - 2026-12-28

### Added

- Dropped or opened files are copied into the workspace, and the app now says so: the original file is left unchanged. Opening the same file again goes to the page it was imported into instead of creating a duplicate; "Import as new page" in the notice still makes a new one. (EDIT-51)

### Changed

- Quitting now asks first. ⌘Q, the Dock and the app menu show "Quit Cetus Note?" instead of quitting at once, so a slip of the keys does not close the app. Quit from the tray menu while the window is hidden still quits directly. (SYS-17)
- Windows and Linux: Ctrl+Q quits the app, with the same confirmation. (SYS-17)

### Fixed

- Tabs for pages that no longer exist are removed when the app starts, and a tab whose page disappears turns into the home tab. Before, they stayed in the tab bar as "Untitled". (SHELL-11)
- Windows and Linux: opening a file with Cetus Note from the file manager ("Open with") now opens it in a new tab. Before, the app started but the file did not appear. (EDIT-50)
- Opening a new tab when 20 tabs are open now closes the oldest tab instead of leaving the tab bar out of step with the page shown. The closed tab can be reopened with ⌘⇧T. (SHELL-11)
- If the settings file cannot be read, the app no longer overwrites it, so the tabs and positions of other workspaces and the app settings are kept. (SYS-09)
- Shortcuts such as ⌘T, ⌘W, ⌘N, ⌘D and ⌘K now work while a Korean input method is active. (SET-05)
- Back and forward (mouse buttons, ⌘[ and ⌘]) no longer change the page behind an open dialog. (SHELL-21)
- Text typed while an update downloads is saved before the update installs. (SYS-07)
- Dropping files twice in quick succession no longer imports the same file twice. (EDIT-51)
- Windows and Linux: the setting reads "Keep in system tray" instead of "Keep in menu bar". (SYS-15)
- Markdown export: a trailing dot is removed from file names, so "Note." and "Note" no longer collide on Windows. (DATA-10)
- macOS: restarting after an update no longer shows a second Dock icon. The app reopens under the icon you already have. (SYS-07)
- Opening a file while Cetus Note is already running no longer starts another copy of the app. The running window comes to the front, also when it was hidden in the tray. (EDIT-50)

## [0.1.15] - 2026-12-17

### Added

- Tab menu: right-click a tab (or press Shift+F10 on it) to close it, close the other tabs, close the tabs to its right, close all tabs or reopen a closed tab. Tabs closed together come back one by one with ⌘⇧T, at their old positions. "Close other tabs" and "Close all tabs" are also in the command palette. (SHELL-20)
- Middle-click anywhere on a tab, including the × button, to close it. (SHELL-20)
- Back and forward: each tab remembers where it has been. Go back and forward with the mouse back/forward buttons, ⌘[ and ⌘] (Ctrl+[ and Ctrl+]), or "Back" and "Forward" in the command palette. (SHELL-21)

## [0.1.14] - 2026-12-17

### Added

- Folder sync (SYNC-01–09): connect a folder you choose — for example one kept in iCloud Drive, Dropbox or on a network drive — in Settings › Sync, and every device that connects to it shares the same workspace. There is no server or account. Pages, attachments, workspace settings, reminders and quick notes sync.
  - The first connect uploads, downloads or merges the workspace without overwriting local pages. (SYNC-02)
  - Sync runs automatically when the app starts, when you pause typing, switch pages, return to the window and before quitting, and on demand with "Sync now" in the command palette. (SYNC-03, SYNC-04)
  - The sidebar shows the sync state; a page shows a hint when another device edited it recently. (SYNC-05)
  - Pages edited on two devices are merged automatically, block by block, character by character in text and line by line in code. (SYNC-06)
  - What cannot be merged opens a conflict screen where you pick this device, the remote, both, or edit it yourself, with a side-by-side compare. (SYNC-07)
  - Old versions and unused attachments are cleaned out of the sync folder after 30 days, and a device can be removed from the list. (SYNC-08)
  - The sync folder can be encrypted with a passphrase. The key is kept in the system keychain. A lost passphrase cannot be recovered. (SYNC-09)
- Reopen closed tab: ⌘⇧T (Ctrl+Shift+T) reopens the last closed tab at its old position, up to the last 20. The template gallery moves to the command palette and the sidebar. (SHELL-11)

### Fixed

- Opening a page no longer adds an empty paragraph at the end of it. (DATA-01)

## [0.1.13] - 2026-12-10

### Changed

- Every block in a note now carries a stable block id, in preparation for folder sync (SYNC-10). The page format moves to version 11. Existing notes are read as before and are rewritten in the new format only when you edit them. Notes saved by this version cannot be opened by Cetus Note 0.1.12 or older, so update every device that opens the same workspace.

## [0.1.12] - 2026-12-10

### Added

- Open files from Finder as new tabs (EDIT-50): files dragged from Finder, Windows Explorer or a Linux file manager onto the app outside a note body now open as new pages in new tabs (one per file, the last one active) instead of replacing the window with the file. A quiet "Drop to open in a new tab" hint shows while dragging. Dropping on the macOS Dock icon or choosing Open With › Cetus Note opens files the same way; Cetus Note registers as an alternate (not default) app for Markdown, text, CSV/TSV, JSON, notebooks, HTML and Word files. Dropping into a note body still opens the file in place (EDIT-49).
- Back up on quit (DATA-05): when automatic backup is on and something changed since the last backup, closing the app makes one more backup. Only the latest quit backup of each day is kept, and quitting never waits more than five seconds for it.
- Executable attachments ask first (EDIT-31): opening an attachment that can run as a program (.app, .pkg, .command, .sh, .exe and similar) shows a confirmation with "Show in Finder" as the main action.

### Fixed

- Collection record values no longer disappear: properties edited in the table, board or calendar of a record that was never opened are saved right away instead of only when the app quits, and the save status no longer says "Saved" while they wait. (SYS-10)
- Opening a record whose body has not been read yet no longer shows an empty body, and typing there no longer overwrites the saved body. (SYS-10)
- Reminders edited in the main window and the quick input window no longer overwrite each other. (QN-03)
- Permanently deleting a page no longer deletes it if it is restored while the delete is running, and no longer leaves orphan versions behind. (DATA-09)
- Version history no longer records the previous workspace's content after switching folders, and restoring a version keeps what you typed while it loaded. (DATA-09)
- Switching workspaces re-checks for unsaved edits right before switching; a failed switch no longer leaves the folder locked. (DATA-03)
- Workspace Markdown export stops with a list of pages it could not read instead of writing empty files; exported file names avoid Windows reserved names; CSV export no longer lets cell values run as spreadsheet formulas. (DATA-10)
- Hiding or deleting a pinned table column no longer pins the next column instead. (COLL-02)
- Search keeps a page's body text when the page is renamed during startup indexing; backlinks count a link split by formatting once; to-dos show the current title of mentioned pages. (SHELL-03, PAGE-09, SHELL-13)
- A quick-input shortcut that another app is using no longer stops the other app settings from applying, and you are told about it. (SET-05)
- Imports no longer leave an empty "Untitled" page when the app quits mid-import; block math inside quotes and lists pastes as math; quoted CSV fields after a space stay together. (SET-06, EDIT-49)
- Saving an AI provider key rolls back if the key list cannot be written. (SET-09)
- Template tabs no longer disappear when you switch to another tab. (SHELL-11)

## [0.1.11] - 2026-12-08

### Added

- Drag-and-drop open (EDIT-49): files dropped from Finder, Windows Explorer or a Linux file manager into a note open at the drop position instead of becoming attachment cards when the app can read them — documents as text, code and config files as language-tagged code blocks, CSV/TSV as tables, and Jupyter notebooks cell by cell. Images, PDFs and media keep their existing blocks. UTF-16 and Korean CP949 text files (Notepad, Excel CSV) are read too.
- AI provider API keys (SET-09): register Anthropic, OpenAI, or an OpenAI-compatible server (custom base URL, key optional, for local Ollama or LM Studio) in Settings › Agent / MCP. Keys are stored only in the OS keychain; the screen shows "Saved · ••••last 4". "Test connection" loads the model list. No AI feature uses the keys yet.

### Changed

- Agent access to notes over MCP (DATA-12) is now off by default. Turn on "Allow agent connections" in Settings › Agent / MCP; turning it on asks for confirmation. While it is off, AI tools can still connect, but their tool calls are refused.

## [0.1.10] - 2026-12-08

### Added

- Reader window for Jira and Confluence links: clicking a Jira or Confluence chip or card (or pressing Enter on it) opens the item in a window inside the app instead of the browser. Jira shows the description and the 20 most recent comments; Confluence shows the page body with its images. 「Import as note」 puts the content right below the link, and ⌘-click still opens the original page. (EDIT-47)
- Confluence search and import: the 「External link」 slash command has a Confluence tab that lists the pages you worked on and finds pages by title or text. A Confluence page can be imported as note blocks from that tab, from the paste menu (「Import content」), or from the reader window. Images are downloaded with your Atlassian connection and saved with the page, and one undo removes the whole import. Imported content is a copy and does not follow later changes to the page. (EDIT-48)

### Fixed

- Selecting several table cells no longer hides their text behind the selection colour. (EDIT-21)
- Collection record pages now offer the same external link search tabs (Jira, Confluence, GitHub), reader window and web embeds as normal pages. (COLL-05)
- Confluence pages on Data Center servers now load in link cards. Previously only Confluence Cloud pages loaded. (EDIT-40)

## [0.1.9] - 2026-12-07

### Added

- Web embeds: paste a YouTube, Vimeo, Figma, Google Docs or Maps, or Spotify link and choose 「Embed」 in the paste menu, or use the 「Embed」 slash command (EDIT-46). Pages load only after you click 「Load」; nothing is fetched before that. Any other `https` page can be embedded as a generic web frame, which may stay blank when the site refuses framing.
- Code preview: code blocks in `mermaid`, `sql` (CREATE TABLE), and `mindmap` languages get a view switch (code, split, preview) that draws the block from its text. Mermaid is loaded only when a preview is first shown, and the diagram is redrawn when the theme changes. A failed render keeps the last good drawing and shows one error line (ED-CodePreview, EDIT-42)
- Mermaid diagrams: the 「Mermaid diagram」 slash command inserts a flowchart example in split view. Rendering runs inside the app with strict security settings and makes no network requests (EDIT-42)
- ERD from SQL: `CREATE TABLE` statements in MySQL and PostgreSQL syntax are drawn as an entity-relationship diagram with keys and foreign-key lines. Statements that cannot be read are counted in a notice (the 「ERD」 slash command, EDIT-43)
- Mind map: an indented list in a `mindmap` block is drawn as a mind map. Indentation or `#` headings set the depth (the 「Mind map」 slash command, EDIT-44)
- Charts: a `chart` block turns comma, tab, or table-style rows into a bar, line, area, or pie chart, with a screen-reader table and a summary label. The 「Chart」 slash command adds an example, and the table menu 「Make chart」 builds a chart block from the current table (EDIT-45)

- External links: the 「External link」 slash command can now search instead of needing an address. The Jira tab finds issues by key, title, or JQL, and the GitHub tab finds issues and pull requests by title, `owner/repo#number`, or qualifiers such as `repo:`. An empty search lists your own items. The chosen item is inserted as a chip or card, already filled in. (EDIT-41)

- Collections: records whose page has a checklist show its count (for example `2/4`) next to the title in the table and on board cards. The count turns to the accent colour when every item is done. (COLL-05)

### Fixed

- In the desktop app, pressing Enter right after typing Korean in a checklist item now starts a new to-do. Previously it added an empty line inside the same item, and a second Enter was needed. (EDIT-10)
- The address box of the 「External link」 slash command (and the emoji picker) no longer opens at the bottom right when the editor sits inside a dialog or another transformed container. (EDIT-40)
- More Jira addresses are recognized as issues: issue navigator and service desk queue addresses, older board addresses, and lowercase keys. Previously these became plain web links that showed the sign-in page title. Confluence edit-page addresses are recognized too. (EDIT-39, EDIT-40)
- Large Confluence pages no longer fail to load: when the page body is too big, the card loads the title and update time without the excerpt. (EDIT-40)

## [0.1.8] - 2026-12-04

### Changed

- Command palette: choosing a search result that matched in the body now opens the page at that spot. The first match (including 초성 and in-progress syllables) is selected and scrolled to the middle of the view, also when the page is already open. Results that matched in the title still open at the top. (SRCH-01)
- Reminder entry separates content from time. In the quick input, the content row is saved as typed (no time is pulled out of it), and a separate time row below parses the time: it shows the resolved time on the right, offers quick-time chips and a date and time picker when focused, and Tab moves between the fields. If a time cannot be understood, the note is not saved and a hint appears. The page and quick-note reminder picker has the same split, with the content defaulting to the page title or note text. (QN-03, SYS-16)

### Added

- External link previews: Jira issues, Confluence pages, GitHub issues and pull requests, and web links can show as an inline chip or a block card with title, status, assignee and last update. Paste a URL and pick Link, Chip or Card from the small menu, use the slash command 「External link」, or convert from the link popover. Clicking a chip opens a preview; ⌘-click opens the source. Cards refresh on demand and when a page opens with data older than an hour, and keep showing the last snapshot when offline. (EDIT-39, EDIT-40)
- Settings › Connections: connect an Atlassian site (site address, email, API token) or GitHub (personal access token). Tokens are stored only in the operating system keychain, never in note files or backups, and are sent only to the connected site. 「Connect」 on a chip or card opens this tab with the site filled in, and saving a connection reloads the affected links. Without a GitHub connection, public repositories still work until GitHub's hourly limit is reached. (SET-08)
- Search, Markdown export and copy, and the table of contents include external link titles. (EDIT-39, EDIT-40)

- Quick input and reminders understand English times as well as Korean: 「remind me to call mom in 10 minutes」, 「tomorrow 9am」, 「every monday at 9」, 「in half an hour」, 「tonight」 and more. The parser now tries every language regardless of the UI language, so mixed input like 「내일 9시 standup」 also works.

- Reminder alerts: when CetusNote is in the background, a due reminder also opens the quick input window as an alert panel (without activating the app), and the menu bar lists up to three upcoming alarms under the timer line. (SYS-16)
- Collection tables can pin columns: the column header menu has 「Pin up to here」 and 「Unpin」, so the title and the first N property columns stay visible while scrolling sideways. (COLL-02)
- Reminders view: a 「Reminders」 sidebar item (badge = today's and overdue reminders) opens a list grouped into running timers, overdue, today, tomorrow, this week, later, repeating and recently done. Each row opens its page or quick note and can be snoozed (10 min, 1 hour, tomorrow 9:00), completed, stopped (timers) or deleted. Arrow keys move between rows. The command palette has 「Show reminders」. (SYS-16)
- Quick-note reminders: each quick note has a bell to set a reminder, and its next reminder time shows under the note. The page menu has a 「Reminder…」 item that opens the same picker as the top-bar bell. A reminder that fires while the window is in use opens the due dialog (snooze, done, open) instead of an OS notification. Opening a quick-note reminder from the dialog reveals and highlights that note. (SYS-16, QN-03)
- Fixed: saving the main window no longer overwrites quick notes added by the quick-input window, and notes deleted in the main window stay deleted. (QN-03)
- Page reminders: a bell button in the page top bar opens a picker to set an alarm (natural language, quick times, 25/50-minute timers, date and time with daily, weekday, weekly or monthly repeat) and lists and removes the page's reminders. A dot marks pages with active reminders. (SYS-16)
- Reminder foundation: alarms and timers are stored per workspace in `reminders.json`, with repeat rules (daily, weekdays, weekly, monthly), snooze, and a parser that reads time phrases in Korean and English from a quick-input sentence. The scheduler and the reminder UI are not connected yet. (SYS-16)
- Reminders are now scheduled: due reminders send an OS notification (or an in-app dialog when notifications are off), reminders missed while the app was closed are listed on the next start, and the due dialog offers 10 min, 1 hour, tomorrow 9:00, done, and open. Reminders are included in workspace backups. (SYS-16)
- Menu bar residency: closing the window keeps CetusNote in the menu bar (on by default; Settings can turn it off). The menu bar item offers Quick Input, Open CetusNote and Quit. Quit with ⌘Q as before. (SYS-15)
- Quick input window: a global shortcut (⌥⇧Space by default, changeable in Settings) opens a small floating window at the top of the screen. Enter saves a quick note, ⌘Enter saves a new page, and a time phrase (for example "30분 뒤", "내일 9시") shows as a removable chip that becomes a reminder. The alarm button offers quick times, timers and repeats; typing shows up to six matching pages (↑/↓ and Enter to open). Running timers and upcoming reminders show when the input is empty. (QN-03, SYS-16)
- Launch at login (off by default) in Settings. (SYS-15)
- Settings › General › 빠른 입력 · 메뉴 막대 gathers the menu bar, launch-at-login, a quick input shortcut recorder (⌘Space and ⌥Space are refused), and an optional double-tap of ⌃, ⇧ or ⌘ (macOS, needs Accessibility permission). (SYS-15, QN-03)
- A running timer's remaining time shows next to the menu bar icon and in the menu's top line (mm:ss, or h:mm:ss past an hour). (SYS-16)
- Quick input: ⌥Enter attaches the chip's reminder to the selected page from the keyboard, the same as the bell button. (QN-03)
- Opening a page from the quick input or a due reminder brings the hidden main window forward first. (QN-03, SYS-16)
- Calendar: drag a record bar to move its dates (Esc cancels), drag its left or right edge to change only the start or due date, drag across empty days to create a record for that range, Alt+←/→ and Alt+Shift+←/→ on a focused bar, and a Week view next to Month. (COLL-04)
- Collection start date: a built-in 시작/Start property next to Due. The calendar draws each record from its start to its due date as connected bars across weeks, with overlapping bars in separate rows and a "+N" overflow; a record with only one date shows as a single-day bar. Existing pages open unchanged. (COLL-01, COLL-04)
- English interface: Settings › General › Language (System, 한국어, English). Menus, dialogs, toasts, dates and native file dialogs follow the language; slash commands, the command palette and icon search match both Korean and English keywords. (SYS-14)
- Calculation lines: end a line with `=` to see its result, then press Tab to insert it. Name values (`rent = 650,000원`) and use them below; works with won/dollar amounts, percentages, durations, dates, and running totals.
- Calculation lines handle rates: `시급 10,000원 × 8시간`, `10,000원/시간 × 90분`, `월급 3,000,000원 × 6개월`. An option in Settings › Editor lines results up on the right like a receipt.
- Settings has a new Agent / MCP tab with a connection badge that shows whether an AI tool is connected to this workspace.
- Search matches Korean initials mixed with syllables (`회ㅇㄹ`, `ㅎ의록`), the last syllable still being typed (`회의로` finds 회의록), and page body text, in ⌘K, `@` mentions, the move dialog, tag pickers and the sidebar type-ahead. Exact title matches rank above initial-based ones.
- Table view: drag the right edge of any column header, including Title, to resize it. Widths are saved per collection; double-click resets a column, and ←/→ resize from the keyboard. Long values clip inside their cells, with the full value on hover. Existing pages open unchanged. (COLL-02)

### Changed

- The quick input bar now appears over whatever app is in front, without bringing CetusNote or its main window forward (macOS: a non-activating panel). It shows on the screen with the cursor, centered horizontally, with its input line a quarter of the screen height above the bottom edge of the usable area. It also shows over full-screen apps and on every Space. (QN-03)
- Board cards keep their property row on one line. Chips that do not fit collapse into a "+N" chip whose tooltip lists the hidden values, and the date always stays visible. (COLL-03)
- Startup loads about 500 kB less: the full emoji list is now fetched the first time emoji are needed (`:` menu, typed emoji, export) instead of at launch. Saved pages and emoji output are unchanged.
- MCP Markdown now also handles images, attachments, subpages, table of contents and emoji like the app. Workspace images and attachments come back as image and attachment blocks, and page links become subpages or mentions when the page exists.
- MCP Markdown now matches the app export for toggles, toggle headings, columns, callouts, tables, math, date chips and page links, both when reading pages and when writing them.
- The math renderer (KaTeX) loads only when a page with equations is shown, so the app starts with less code. Equations show their LaTeX source in a muted style for a moment until it loads.
- Property list: reorder properties by dragging the grip handle, or focus it and press Alt+Up or Alt+Down; the ▲/▼ buttons are gone.

- Sort and filter are now saved per view (table, board, calendar), and the toolbar shows the current view's settings. Existing settings are copied to all three views. (COLL-06)
- Page files now use schema 10. Versions of Cetus Note before this one cannot open pages saved by this version.

### Fixed

- Large collection tables: a table below the visible area no longer draws almost all of its rows, and deep scrolling lands on the right rows because row height is measured instead of assumed. (SYS-11)

- Quick input: a date and time picked with an empty time no longer saves the note before failing, so retries do not add duplicate notes; the time row shows that it could not be understood instead. (QN-03)
- Quick input: page results stay visible when a time is set, so ⌥Enter and the bell button attach the reminder to the chosen page as intended. (QN-03, SYS-16)
- Quick input: with the content row empty, the words left in the time row become the reminder content (「내일 9시 회의 준비」 → 회의 준비) instead of being dropped. (QN-03)
- Page reminder picker: 「Add by date and time」 is disabled while the time is empty, and the time field is only cleared when a reminder was actually created. (SYS-16)
- Relative reminders (「10분 뒤」, 「in 10 minutes」, the 10-minute and 1-hour presets) round up to the next whole minute instead of firing up to 59 seconds early. (SYS-16)
- Quick input (QN-03): the shortcut shows only the quick panel. CetusNote stays in the background, a hidden app stays hidden, and the main window no longer comes forward when the panel closes.
- Quick input (QN-03): pressing the shortcut no longer crashes the app (the panel plugin was not registered), and the quick window gets its permissions in development builds.
- Quick notes written from the quick input window are appended by the backend in one step, so they are no longer lost when the main window saves workspace settings at the same time. (QN-03)
- Switching workspaces saves pending reminders to the old workspace before the switch. (SYS-16)
- Board cards keep their properties (date, tags, owner) on one line. Long tags shrink and cut off, and an overdue date no longer adds a word that makes one card's row wrap differently from the next. Overdue dates keep their red icon, and the "overdue" word stays for screen readers. (COLL-03)
- Table view keeps the title column at a fixed width, so long titles no longer push the other columns. Long titles are cut with an ellipsis, and the full title shows on hover. (COLL-02)
- Long pages open faster: code blocks with abbreviated languages (`ts`, `py`) are saved with the list name when the page loads, so opening no longer runs a fix-up pass over every block.
- Slash commands such as Callout now work inside lists, quotes, toggles and other blocks.
- Updating always installs the newest release, even when a newer one came out after the app last checked.
- Markdown shortcuts: inside list items, task items, and other places where the first line can't change in place, block shortcuts (`#`, `-`, `1.`, `[ ]`, `>`, `>>`, `:::`, code fences, `$$$`) now turn the item into the block instead of leaving literal text or a broken structure.
- Typing Korean on a calculation line no longer risks interrupting the input method: results stay put while a syllable is being composed and update when it is done.
- Picking a block command such as Callout on an empty list item turns the item into that block instead of leaving an empty bullet. `---` inside a list item makes a divider below the list.
- Inline math typed as `$$x$$` works again.
- Inline marks (`**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, `==highlight==`) now apply when they directly follow Korean text, such as `가**나**다`.

## [0.1.7] - 2026-11-27

### Added

- Open the release notes on GitHub from the update notice, the update row in Settings, and the What's new dialog.
- Export a collection to CSV exactly as the current view shows it, or with all records.
- A folder can't be opened by two Cetus Note windows at once, to protect against conflicting saves.

### Changed

- Typing is faster, especially in long pages: the editor no longer re-renders the sidebar, dialogs and the whole document on every keystroke.
- Large workspaces open faster the first time, and the app loads less code at startup.
- Long pages with many code blocks open much faster the first time.
- Faster MCP search on large workspaces.
- Folders can now be placed inside pages.
- Evernote import uses less memory on large notebooks, because each file is read and converted before the next one.

### Fixed

- An edit typed while switching folders is no longer saved into the newly opened folder.
- The update notice can now be closed without opening the release page.
- Reopening the same folder no longer marks every page as changed.
- Toggle headings, math and dates keep their form when exporting to Markdown and importing back.
- Column layouts keep their columns and widths when exporting to Markdown and importing back.
- Switching folders no longer asks about unsaved changes when nothing was edited.

## [0.1.6] - 2026-11-26

### Added

- Page body width can inherit from the page, its folder, or the global setting.
- An MCP server mode lets AI tools connect to your notes (run the app with `--mcp`).
- Import Evernote (ENEX) notebooks as folders and notes.
- Export collection records to CSV from the collection menu.
- Markdown export copies images and attachments into an `assets/` folder.
- Markdown export can add YAML front matter, and callouts survive a Markdown round trip.

### Changed

- Faster page tree updates and MCP search on large workspaces.
- Pages no longer get re-saved when you only open them.

### Fixed

- Pending edits are saved before you quit with ⌘Q.
- External edits are kept instead of being overwritten by autosave.
- Column blocks show a live drag preview.
- Front matter tag lists are read correctly on import.
- Markdown export caps file and folder names at 252 bytes.

## [0.1.5] - 2026-11-25

### Added

- File attachment, PDF, and media blocks, plus an emoji picker.
- Date reminders with a scheduler and system notifications.
- Subpage and breadcrumb blocks.
- Collapsible toggle headings and a 2–4 column layout block.
- Date chip with a calendar popover.

### Fixed

- Accessibility and tooltip fixes across the editor blocks and slash menu.

## [0.1.4] - 2026-11-24

### Fixed

- Collapsed toggles open when you jump to them from the table of contents.
- Code blocks are highlighted again after an edit changes the block structure.
- Recent workspace names update when you rename a workspace.
- Pending saves are flushed before switching workspaces.
- The update download toast tracks progress to the end.
- Sidebar tree scrolls with the mouse wheel and returns focus after the row menu closes.

## [0.1.3] - 2026-11-24

### Added

- Table of contents block, also included in Markdown export.
- Select all in a table cell, then the whole document.

### Changed

- Faster large collections and sidebars, with lighter code block updates.

### Fixed

- The app shell stays fixed to the window.

## [0.1.2] - 2026-11-24

### Added

- Windows and Linux builds.
- An update toast that stays until you install or close it.
- Export guides for common apps in the import/export dialog.

### Fixed

- Many small UI fixes: dialog focus, empty states, hit areas, and tooltips.

## [0.1.1] - 2026-11-23

### Added

- Automatic update checks with signed updates and a "Check for updates" command.
- Import text, HTML, Word (.docx), PDF, and Markdown files as pages.
- PDF export preview inside the app, with its own zoom controls.
- Choose an app icon (white or black) in Appearance settings.
- Grouped data settings for backup, Markdown, and templates.

### Changed

- The home screen and empty state show the constellation mark.

## [0.1.0] - 2026-11-23

Initial development version. Not released publicly.

[Unreleased]: https://github.com/gutanbug/CetusNote/compare/v0.1.16...HEAD
[0.1.16]: https://github.com/gutanbug/CetusNote/compare/v0.1.15...v0.1.16
[0.1.15]: https://github.com/gutanbug/CetusNote/compare/v0.1.14...v0.1.15
[0.1.14]: https://github.com/gutanbug/CetusNote/compare/v0.1.13...v0.1.14
[0.1.13]: https://github.com/gutanbug/CetusNote/compare/v0.1.12...v0.1.13
[0.1.12]: https://github.com/gutanbug/CetusNote/compare/v0.1.11...v0.1.12
[0.1.11]: https://github.com/gutanbug/CetusNote/compare/v0.1.10...v0.1.11
[0.1.10]: https://github.com/gutanbug/CetusNote/compare/v0.1.9...v0.1.10
[0.1.9]: https://github.com/gutanbug/CetusNote/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/gutanbug/CetusNote/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/gutanbug/CetusNote/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/gutanbug/CetusNote/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/gutanbug/CetusNote/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/gutanbug/CetusNote/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/gutanbug/CetusNote/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/gutanbug/CetusNote/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/gutanbug/CetusNote/releases/tag/v0.1.1
