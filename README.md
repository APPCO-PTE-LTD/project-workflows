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
| [`set-issue-in-review.yml`](.github/workflows/set-issue-in-review.yml) | PR opened / ready for review | Moves the issue the PR closes to `Status = In Review` |
| [`set-dates-from-status.yml`](.github/workflows/set-dates-from-status.yml) | schedule, every 15 min | Fills `Start date` when a card reaches `In Progress`, `End date` when it reaches `Done` |

Everything else on the board is handled by the Project's **built-in** workflows — item added, item
reopened, item closed, PR merged, changes requested, auto-archive — which need no code. These
exist only because the built-ins cannot do them:

- **Auto-add** is limited to **one repository per project** on the free plan (5 on Team, 20 on
  Enterprise), and a product has around four repositories.
- **"PR opened → issue In Review"** has no built-in equivalent, and `In Review` is the status that
  goes stale fastest.
- **Dates from status**: the built-ins can set `Status` but never a date, and Actions gets no event
  when a card moves, so this one runs on a schedule and reads the board. It only fills an empty
  date, so moving a card back and forth keeps the first date. `Start date` and `End date` are
  organization issue fields, written to the issue itself.

The board → issue `Status` direction needs no code: each Project has **Sync with issue status**
turned on (Workflows → Statuses), so moving a card to `In Progress` sets the issue's own status.

Per §7.8, only unambiguous transitions are automated. `Ready for Deployment` and `Done` stay manual —
automating a judgement produces a board that lies.

## Using it in a product repository

1. Copy [`examples/project-sync.yml`](examples/project-sync.yml) to
   `.github/workflows/project-sync.yml` and replace `<N>` with the Project number.
2. Add the `PROJECT_AUTOMATION_TOKEN` secret (below).
3. Open a test issue. It should appear on the board at `Status = Backlog`.

For start and end dates, copy [`examples/project-dates.yml`](examples/project-dates.yml) into **one**
repository per Project (it reads the whole board) and replace `<N>`. Run it once by hand from the
Actions tab to check it.

Calls are pinned to `@v1`. §6.11 forbids floating refs — never change these to `@main`.

## The token

`GITHUB_TOKEN` **cannot** write to organization Projects, so these workflows need their own.

Create a **fine-grained personal access token**:

| Setting                  | Value                                                        |
| ------------------------ | ------------------------------------------------------------ |
| Resource owner           | `APPCO-PTE-LTD`                                              |
| Organization permissions | `Projects` → **Read and write** · `Issue fields` → Read      |
| Repository permissions   | `Issues` → **Read and write** · `Pull requests` → Read · `Metadata` → Read |
| Repository access        | All the product's repositories (the dates job writes to every issue on its board) |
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
