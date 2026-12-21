# Board sync (Google Apps Script)

Keeps the dates on the **Evanda** (#9) and **Ouna** (#4) boards up to date so each Roadmap shows how long each issue has existed, when work started, and when it finished. It runs every 5 minutes in work hours (Mon–Fri, 08:00–20:00 Manila time). Board sync is the only part that runs in Apps Script; adding issues to the board and PR approved → Testing stay in GitHub Actions.

## What it does

| When | It sets |
|---|---|
| An issue on the board has no **Start date** | Start date = the day the issue was created |
| The card is in **In Progress** | The issue's own status → *In progress* (open issues), and **Worked at** = today if empty |
| **End date** is empty and the card is in **Done**, or the issue was closed as completed | End date = the day the issue closed (today if still open). A merged PR usually sets it first (evanda-next `issue-end-date.yml`), and this never overwrites it |
| An open issue has no End date | **Untracked date** = today, so its bar keeps growing |
| Always | **Bar start** = Worked at, else Start date. **Bar end** = End date, else Untracked date |

The **Roadmap Actual** view draws **Bar start → Bar end**:

- Not started: the bar runs from the day the issue was created up to today.
- In progress: the bar starts on the day work began.
- Finished: the bar ends on its End date.

Start date and End date are org issue fields. Worked at, Untracked date, Bar start and Bar end are fields on each board, so the daily update leaves no entries in the issues' history.

## Boards

The boards are listed in `CONFIG.projects` at the top of `Code.gs`. Each run syncs them one after another. If one board fails (a missing field, say), the error is logged and the other boards still sync.

To add a board:

1. On the board, create four **Date** fields named exactly `Worked at`, `Untracked date`, `Bar start` and `Bar end`, and a Roadmap view (e.g. *Roadmap Actual*) with its dates set to **Bar start → Bar end**.
2. Make sure the `GITHUB_TOKEN` can write issues in that product's repositories.
3. Add `{ number: N, name: 'Product' }` to `CONFIG.projects`. If the board's columns aren't called *In Progress* and *Done*, add `board: { inProgress: '…', done: '…' }`.
4. Run `syncBoardNow` with `DRY_RUN` on and check the log before writes reach the new board.

If GitHub times out (504) or drops the connection, a call is retried twice (after 3 s, then 6 s) before the run gives up on that board; the next run catches up.

The org issue field ids (Start date, End date) are saved in the `ISSUE_FIELD_IDS` script property and re-read from GitHub once a day. If GitHub cannot be reached for that read, the saved ids are used, so the boards still sync. Delete `ISSUE_FIELD_IDS` to force a fresh read, for example after renaming or recreating those fields.

Pull requests, draft items and archived items are skipped. A run only writes values that differ, so running it again changes nothing.

## Set up

1. Create an Apps Script project (script.google.com) owned by the account that will run it. Paste in `Code.gs`, and in Project Settings turn on *Show appsscript.json* and paste in `appsscript.json`. Or push both files with [clasp](https://github.com/google/clasp).
2. **Project Settings → Script properties**:
   - `GITHUB_TOKEN`: a fine-grained PAT owned by APPCO-PTE-LTD with organization *Projects: read and write* and *Issue fields: read*, plus *Issues: read and write* on the evanda-* and ouna-* repositories.
   - `DRY_RUN`: leave it unset or `true` at first. Each run then only logs what it would change (Executions → the run → Logs).
3. Run `syncBoardNow` once from the editor and approve the permissions. Check the log.
4. Run `installTrigger` once to create the timer (`CONFIG.everyMinutes`, 5 by default).
5. When the log looks right, set `DRY_RUN` to `false`.

To pause it, delete the trigger (Triggers, in the left bar) or set `DRY_RUN` back to `true`.

## Test locally (read-only)

```sh
node apps-script/dry-run.mjs
```

This runs `Code.gs` against the live boards with your `gh` login. The harness refuses every write request, whatever `DRY_RUN` is set to.

## Cost

Nothing. It doesn't use GitHub Actions minutes. One run makes 3 API reads (about 200 items), plus one write per changed value. That's well under Apps Script's quotas (20k URL fetches a day for consumer accounts, 100k for Workspace).
