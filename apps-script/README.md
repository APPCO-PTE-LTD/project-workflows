# Board sync (Google Apps Script)

Keeps the dates on the **Evanda** board (#9) up to date so its Roadmap shows how long each issue has existed, when work started, and when it finished. It runs every 5 minutes in work hours (Mon–Fri, 08:00–20:00 Manila time). Board sync is the only part that runs in Apps Script; adding issues to the board and PR approved → Testing stay in GitHub Actions.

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

Start date and End date are org issue fields. Worked at, Untracked date, Bar start and Bar end are fields on board #9 only, so the daily update leaves no entries in the issues' history.

Pull requests, draft items and archived items are skipped. A run only writes values that differ, so running it again changes nothing.

## Set up

1. Create an Apps Script project (script.google.com) owned by the account that will run it. Paste in `Code.gs`, and in Project Settings turn on *Show appsscript.json* and paste in `appsscript.json`. Or push both files with [clasp](https://github.com/google/clasp).
2. **Project Settings → Script properties**:
   - `GITHUB_TOKEN`: a fine-grained PAT owned by APPCO-PTE-LTD with organization *Projects: read and write* and *Issue fields: read*, plus *Issues: read and write* on the evanda-* repositories.
   - `DRY_RUN`: leave it unset or `true` at first. Each run then only logs what it would change (Executions → the run → Logs).
3. Run `syncBoardNow` once from the editor and approve the permissions. Check the log.
4. Run `installTrigger` once to create the timer (every `CONFIG.everyMinutes`, 5 by default). Run it again after changing the interval.
5. When the log looks right, set `DRY_RUN` to `false`.

To pause it, delete the trigger (Triggers, in the left bar) or set `DRY_RUN` back to `true`.

## Test locally (read-only)

```sh
node apps-script/dry-run.mjs
```

This runs `Code.gs` against the live board with your `gh` login. The harness refuses every write request, whatever `DRY_RUN` is set to.

## Cost

Nothing. It doesn't use GitHub Actions minutes. One run costs about 3 GraphQL points (one per 100 board items) plus one REST call, and one write per changed value. Every 5 minutes that's about 36 points an hour, under 1% of the token's 5,000-point hourly limit, and about 30 minutes of Apps Script run time a day. Every 1 minute would be about 3.6%.
