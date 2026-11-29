# Taskflow

A small Google Tasks client with keyboard shortcuts, subtasks and drag reordering.

Open https://audiophrases.github.io/Tasks/ and choose **Connect Google Tasks**, then **Continue with Google**.

## Install on Android

Open the app in Chrome on Android, then choose **Install** in Chrome's banner, **Install app** in the sidebar menu, or Chrome's ⋮ menu → **Add to home screen** / **Install app**. Taskflow then opens from its own home-screen icon, without the browser bar. Desktop Chrome and Edge can install it the same way.

The service worker (`docs/sw.js`) loads files from the network first, so each online visit gets the current version. A saved copy is used only when the connection is off or slow (after 4 seconds), so the installed app still opens and shows tasks remembered with **Remember me**. Google and sign-in requests are never cached. The installed app shares Chrome's storage on Android, so a session saved in Chrome carries over.

## Phones

On screens up to 650 px wide the list fills the screen, and the list title stays at the top while you scroll. Tap the title to switch lists. Each task takes one line. Tap ⋯ to show its actions (copy, add subtask, indent or outdent, move up or down, delete), or tap the title to edit it with the same actions underneath. Touch screens get indent ⇥ and outdent ⇤ buttons in place of Tab and Shift + Tab. Drag a task by its ⠿ handle to move it (see Dragging). To make subtasks without a keyboard shortcut, tap a task's title and then ↳ under it: the keyboard stays open on the new subtask, Enter adds the next subtask, and Enter on an empty subtask turns it into a task. Moving a task with a button or by dragging doesn't open the keyboard. The menu slides over the tasks, closes after you pick a list, and includes **New list**. Choosing a list or opening the app doesn't focus a task on touch screens, so the keyboard stays closed until you tap a title. Task text starts at 15 px on phones; change it in the menu.

## Google sign-in

Taskflow reuses Pinplay's public client configuration from `https://api.pinplay.win/api/student/config` and the same Google Identity Services library. Both apps are served from `https://audiophrases.github.io`, so they share an authorized JavaScript origin. No client ID entry or new OAuth client is needed.

Pinplay's student session authenticates only to Pinplay. Taskflow requests the additional `https://www.googleapis.com/auth/tasks` permission through Google's OAuth popup. This personal version defaults the Google account hint to `eugenime@gmail.com` and checks Remember me by default; you can still uncheck it. The email is an account hint, not an authentication credential or an access restriction. Pinplay's student token is never used or transmitted, and its school roster does not control access to Google Tasks.

The Google Tasks API must be enabled in the existing client’s Google Cloud project. An app in testing may require your account to be added as a test user. Google consent cannot be skipped by reusing Pinplay's identity token.

The sign-in dialog has an optional **Remember me on this device** checkbox. Without the refresh backend, it saves your current Google access token in this browser only until Google's expiry (usually about an hour); it cannot extend that expiry. When unchecked, access tokens stay in memory. With the refresh backend configured, Remember me saves only a revocable session handle and restores/renews access automatically. Connected lists refresh every minute while the tab is visible, on return to the tab, and via Refresh. Signed-out visitors see the Google sign-in dialog; no demo or local task workspace is shown.

## Persistent sign-in setup

The isolated `/api/taskflow/` routes run on the existing `pinplay-api` Worker. `server/taskflow-auth.mjs` is the canonical source, installed as `pinplay/cloudflare/taskflow-auth.mjs`, with an early route in that Worker's fetch handler. Pinplay student sign-in continues to use its existing routes.

To activate persistence, add the existing Google Web OAuth client's **client secret** as a Cloudflare Worker Secret named `GOOGLE_CLIENT_SECRET` on `pinplay-api`. Find it under Google Auth Platform → Clients → the same Web client already used by Pinplay. Do not put the value in source, browser code, or chat. Existing `GOOGLE_CLIENT_ID`, `STUDENT_SESSION_KEY`, and `QUIZ_MEDIA` bindings are reused.

After adding the secret, refresh Taskflow and connect once more. Google authorization-code popup mode supplies a refresh token to the server. No additional redirect endpoint is needed; the code exchange uses the existing authorized JavaScript origin `https://audiophrases.github.io`.

Refresh/access credentials are encrypted with an application-specific HKDF-derived AES-GCM key and saved under the private `__taskflow_sessions_v1__/` R2 prefix. The browser saves only a random revocable session handle. Sessions expire after 90 days without renewal; each successful Google token refresh starts a new 90-day window and updates the browser's saved expiry, so regular use keeps the connection alive. Existing valid sessions renew automatically. Invalid/revoked/expired sessions still require reconnecting. Google apps still in [Testing have a seven-day refresh-token lifetime](https://developers.google.com/identity/protocols/oauth2#expiration); that provider limit requires changing the OAuth app's publishing status in Google Auth Platform. Configure an R2 lifecycle rule scoped to this prefix to purge records 90 days after their last write. Signing out removes the browser handle and deletes its server record without revoking the shared Pinplay Google grant.

Temporary connection or server failures keep the saved session and retry every minute while the tab is visible, when returning to the tab, and when the browser comes back online. Refresh also retries the saved connection. A failed persistence-configuration check offers Retry sign-in instead of silently switching Remember me to a one-hour browser token.

Until the secret is configured, the existing short-lived browser token flow remains available; it does not provide persistence. Runtime `/api/taskflow/config` reports `persistentSessions: true` only when the required server bindings exist. Real Google code exchange and refresh still require an account-authorized live check after setup.

## Hosting and source

The Publish Taskflow GitHub Actions workflow publishes `docs/` from `main` to GitHub Pages. Edit these files for future GitHub Pages updates. No build step or backend is required. Pinplay's repository and backend are unchanged.

The ignored local `taskflow/` checkout and deployment archive predate the GitHub Pages version; `docs/` is the source for the current app.

## Background sync

With Remember me enabled, Taskflow saves the last workspace and selected list for that connection. Return visits show those tasks immediately, then check Google in the background. Pending edits take precedence over the cache. Signed-out visitors and new Google connections cannot load the previous connection's cache; signing out removes it. A clean focused task accepts refreshed data while retaining focus and its caret; unfinished text stays intact.

Creating, editing, completing, moving and deleting tasks updates the interface immediately. Completing a task also shows its open subtasks as completed at once, as Google does on its side; undo reopens the task and the subtasks that were open, and reopening a task leaves its subtasks as they are, like Google. Google writes run in order in the background, including when you switch lists. Background reads cannot replace newer edits or interrupt the active task editor.

Task and subtask titles autosave after a 700 ms typing pause, without leaving the field or moving the cursor. Each edit is saved to the local outbox immediately; rapid typing is combined into the latest pending title update. Leaving the title or hiding the tab sends pending title edits sooner. Clearing a title saves an empty title, and IME input waits for composition to finish.

The status shows syncing, synced, or pending changes. A failed write pauses the queue and offers **Retry sync** (or **Reconnect** for an expired login). Pending changes are saved in this browser when storage is available and are restored only after signing into the account with the matching Google list. Signing out is blocked while changes are pending. Keep the tab open until syncing completes; leaving with pending writes triggers a browser warning. If a connection drops during creation, check Google Tasks before confirming a retry, since Google may already have created the item.

## Checks

Run `node --check docs/app.js`, `node --check docs/auth.js`, and `node --test tests/auth.test.cjs`.

Run the full regression suite with `node --test tests/*.test.cjs`. `tests/mcp-worker.test.cjs` covers the Claude connector in `MCP/` against a mocked Google Tasks API.

With Playwright and Chromium installed, run `node --test tests/browser-session.cjs` for saved-session restoration, temporary-outage recovery, and revoked-session login checks using mocked Google/backend responses. Set `TASKFLOW_BROWSER_CHANNELS=chrome` to use installed Chrome.

With Playwright and Chromium installed, run `node --test tests/browser-details.cjs` for adding, editing, clearing and undoing task details on desktop and phone.

With Playwright and Chromium installed, run `node --test tests/browser-phone.cjs` for the phone layout (emulated Pixel 7), Chrome's installability check, and opening offline.

With Playwright and Chromium installed, run `node --test tests/browser-shortcuts.cjs` for browser keyboard checks. `TASKFLOW_BROWSER_CHANNELS=chrome,msedge` selects installed Chrome and Edge; `TASKFLOW_TEST_URL` can target the published app. These checks keep Show completed off, edit an unfinished task or subtask, and reopen hidden completions in that group newest first. They verify the outgoing PATCH, restored row visibility, unchanged unrelated groups, and focus/caret preservation. Test tasks and Google API responses are isolated mocks; browser automation does not test operating-system keyboard interception or an authenticated Google write.

The task board fills the available width, and task/subtask titles wrap and expand automatically as you type or change text size. The entire sidebar is collapsed by default; use the top-left menu button to open it. Task text size and help are directly available in the sidebar. Ctrl/Cmd + K works with the sidebar hidden. The choice is saved in this browser. Cleared Google tasks are excluded from insertion and movement references; move arrows follow visible tasks.

A top-level task named **Archive** (case insensitive) starts a grey section containing that task and every project below it. Projects appear indented under Archive and retain their original subtasks. Completed subtasks, including cleared ones, appear only when **Show completed** is selected. Archived project headings remain visible. This grouping is visual; Google parent relationships are preserved. Moving a project above Archive returns it to its own colored group. List previews follow the same rule.

New tasks and subtasks start with an empty title when created with Enter, the subtask button, or Ctrl/Cmd + Enter. After restoring a session or signing in, the first visible task receives focus so Up/Down navigation and Enter work immediately. Empty lists focus the add field, where Enter creates the first blank task. Open dialogs and active editors keep their focus. The × action moves a task and its subtasks to the **Deleted** list, creating that list if necessary. Inside Deleted, the same × action or keyboard shortcut permanently deletes the task and its subtasks without confirmation. Taskflow uses Google's native list move when sending tasks to Deleted, preserving task details. Real cross-list moves still need verification with an authorized Google account.

## Task details

Details (Google Tasks' notes) appear under a task's title in smaller text, only on tasks that have them. While you're not editing them, they're cut to two lines and fade out; click or tap them to edit the whole text in place. Press Shift + Enter in a title, or use the details button (three lines) in the task's actions, to add details. In details, Enter starts a new line, ↑ at the start or Esc returns to the title, and ↓ at the end moves to the next task. Details save after a 700 ms pause like titles, and Ctrl/Cmd + Z undoes them. Clearing details removes them from Google; details left empty disappear when you leave the task. Copy and the list switcher's previews use titles only.

## Dragging

Drag a task by its ⠿ handle, with a finger or the mouse. Up and down reorders it; while dragging, move right to make it a subtask of the task above, or left to make it a task again. A line shows where it will land and at which level. Subtasks move with their task, and a task that has subtasks can't become a subtask (Google Tasks allows one level). Near the top or bottom of the screen the list scrolls. A drop where it started changes nothing, Esc cancels a mouse drag, and Ctrl/Cmd + Z undoes a move.

## Shortcuts

- Enter: add next task; on an empty subtask, turn it into a task
- Ctrl/Cmd + Enter: add subtask
- Shift + Enter: add or edit the task's details; Esc returns to the title
- Tab / Shift + Tab anywhere in a task title: indent / outdent
- Alt + Up / Down: reorder; subtasks move within their group and into the adjacent parent group at a boundary
- Alt + Enter (or Ctrl/Cmd + Shift + Enter): complete / reopen the focused task
- Alt + Shift + Enter: reopen the most recently completed item in the task group containing the cursor, one per press, newest first. From a subtask, use its parent's group. Completed items can be hidden or cleared; Show completed does not need to be enabled. The reopened item reappears while the cursor stays in the current editor. With focus outside a task, use the most recent completion in the whole list
- Ctrl/Cmd + Delete: move the focused task and its subtasks to Deleted; inside Deleted, permanently delete them without confirmation (Mac also supports Cmd + Backspace)
- Ctrl/Cmd + Z: undo the latest task change: completing or reopening, reordering, indenting, dragging, adding, moving to Deleted (restores subtasks and position), or a title edit. Undo switches to the list where the change happened and syncs the reversal to Google like any other edit. In the field you are typing in, the browser's text undo runs first. Permanent deletes in Deleted cannot be undone. The last 100 changes are kept for the open tab and cleared on sign-out.
- Shift + click: select the range of visible tasks and subtasks from the previous selection anchor
- Ctrl/Cmd + click: add or remove individual tasks from the selection; Ctrl/Cmd + Shift + click adds a range
- Ctrl/Cmd + C: copy selected task titles in displayed order, separated by newlines; without a task selection, copy the whole focused task title; highlighted text copies normally
- Plain click or Esc: clear the multiple task selection
- Each task also has a Copy text button
- Ctrl/Cmd + K: open list columns with task previews; Left/Right cycle lists, Up/Down scroll tasks, Enter opens the list, Delete (Mac: Cmd + Backspace) or the bin button in a list's heading deletes that list after a confirmation, Esc cancels. Deleting a list removes it and all its tasks from Google Tasks and can't be undone; Google's default list can't be deleted
- N: focus new task field when not editing
- ?: show shortcuts

Google authorization and live writes must be verified by signing in as the intended user.
