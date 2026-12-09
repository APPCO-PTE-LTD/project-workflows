# project-workflows

Reusable GitHub Actions workflows that keep our **GitHub Projects** boards in step with issues and
pull requests, so nobody has to drag cards.

Public on purpose: on the free plan a **private** repository's reusable workflows cannot be called
from other repositories. Nothing here is sensitive — workflow YAML only, no secrets, no company
data. The design rationale lives in our internal SDLC, §7.8 Automation (organization members only).

## What is here

| Workflow                                                               | Trigger in the caller        | What it does                                          |
| ---------------------------------------------------------------------- | ---------------------------- | ----------------------------------------------------- |
| [`add-to-project.yml`](.github/workflows/add-to-project.yml)           | issue or PR opened           | Adds the item to the product's Project                |
| [`set-linked-issue-status.yml`](.github/workflows/set-linked-issue-status.yml) | PR review approved | Moves the issues the PR closes to `Status = Testing` |
| [`sync-from-board.yml`](.github/workflows/sync-from-board.yml) | schedule, work hours | Card `In Progress` → issue status `In progress` + `Start date`; card `Done` → `End date` |

Everything else on the board is handled by the Project's **built-in** workflows, which need no code:

| Built-in workflow            | Status set    |
| ---------------------------- | ------------- |
| Item added to project        | `Backlog`     |
| Pull request linked to issue | `In Review`   |
| Code review approved         | `Testing` (the PR's own card) |
| Code changes requested       | `In Progress` |
| Item closed / PR merged      | `Testing`     |
| Item reopened                | `In Progress` |

These exist only because the built-ins cannot do them:

- **Auto-add** is limited to **one repository per project** on the free plan (5 on Team, 20 on
  Enterprise), and a product has around four repositories.
- **"PR approved → issue Testing"**: the built-in "Code review approved" moves only the PR's card,
  not the issue card people watch.
- **Sync from board**: the built-ins can set a card's `Status` but never a date or the issue's own
  status, and Actions gets no event when a card moves, so one scheduled job reads every board. It
  only fills an empty date, so moving a card back and forth keeps the first date. `Start date` and
  `End date` are organization issue fields, written to the issue itself.

> **Keep "Sync with issue status" off** (Workflows → Statuses). A closed issue always has a closed
> status, so with sync on, a merged PR closes its issue and drags the card straight to `Done`,
> skipping `Testing`. `sync-from-board.yml` covers the one direction we want instead.

Per §7.8, only unambiguous transitions are automated. `Ready for Deployment` and `Done` stay manual —
automating a judgement produces a board that lies.

## Using it in a product repository

1. Copy [`examples/project-sync.yml`](examples/project-sync.yml) to
   `.github/workflows/project-sync.yml` and replace `<N>` with the Project number.
2. Add the `PROJECT_AUTOMATION_TOKEN` secret (below).
3. Open a test issue. It should appear on the board at `Status = Backlog`.

Once for the whole organization, copy [`examples/board-sync.yml`](examples/board-sync.yml) into
**one** repository and list every Project in it. Add a new product's Project to that list when it
is created from the template. Run it once by hand from the Actions tab to check it.

It runs every 15 minutes, 09:00–18:45 Singapore time, Monday to Friday: about 880 Actions minutes a
month, inside the free plan's 2,000.

Calls are pinned to `@v1`. §6.11 forbids floating refs — never change these to `@main`.

## The token

`GITHUB_TOKEN` **cannot** write to organization Projects, so these workflows need their own.

Create a **fine-grained personal access token**:

| Setting                  | Value                                                        |
| ------------------------ | ------------------------------------------------------------ |
| Resource owner           | `APPCO-PTE-LTD`                                              |
| Organization permissions | `Projects` → **Read and write** · `Issue fields` → Read      |
| Repository permissions   | `Issues` → **Read and write** · `Pull requests` → Read · `Metadata` → Read |
| Repository access        | Every repository whose issues are on a board (board sync writes to all of them) |
| Expiry                   | 1 year — put the rotation date in a calendar                 |

Store it as a **repository** secret named `PROJECT_AUTOMATION_TOKEN` in each repository that syncs
to a board.

> Once the organization is on **GitHub Team**, move it to a single organization secret restricted to
> the product repositories, and delete the per-repository copies. Organization secrets are not
> readable by private repositories on the free plan, which is the only reason it is duplicated.

## Releasing a change

Callers pin `@v1`, so a change is not live until the tag moves:

```bash
git tag -f v1 && git push -f origin v1
```

Moving `v1` changes behaviour for every repository at once. Read the diff twice.
