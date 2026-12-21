/**
 * Board sync for GitHub Projects, run by Google Apps Script on a timer.
 * Each board in CONFIG.projects is synced in turn; an error on one board is logged and the
 * next board still runs.
 *
 * What it keeps true for every issue on each board (pull requests and drafts are skipped):
 *   1. Start date (org issue field) is empty      -> the day the issue was created.
 *   2. Card is in "In Progress"                    -> the issue's own status is "In progress" (open issues),
 *                                                     and Worked at (board field) gets today if empty.
 *   3. End date is empty and the card is in "Done", -> End date (org issue field) = the day the issue closed
 *      or the issue was closed as completed            (today if it is still open).
 *      (A merged PR normally fills End date first; this never overwrites it.)
 *   4. Open issue with no End date                 -> Untracked date (board field) = today, so its bar keeps growing.
 *   5. Bar start = Worked at, else Start date.      Bar end = End date, else Untracked date.
 *      If that would start the bar after it ends, Bar start falls back to Start date, then the creation day.
 *      The Roadmap view draws Bar start -> Bar end.
 *
 * Everything is idempotent: a run only writes values that differ, so it is safe to run every few minutes.
 *
 * Script properties (Project Settings -> Script properties):
 *   GITHUB_TOKEN  required. Fine-grained PAT: org Projects read/write, org Issue fields read,
 *                 Issues read/write on every repository whose issues are on these boards.
 *   DRY_RUN       "false" to write. Anything else (or unset) only logs what would change.
 *   ISSUE_FIELD_IDS  written by the script: the org issue field ids and when they were read. Delete it to
 *                 force a fresh read (e.g. after renaming or recreating Start date / End date).
 */

const CONFIG = {
  org: 'APPCO-PTE-LTD',
  // Boards to sync. Add a product by adding a line. A board can override the column names,
  // e.g. { number: 5, name: 'Portfolio', board: { inProgress: 'In Delivery', done: 'Shipped' } }.
  projects: [
    { number: 9, name: 'Evanda' },
    { number: 4, name: 'Ouna' },
  ],
  timezone: 'Asia/Manila', // same day boundary as evanda-next's issue-end-date.yml
  board: { inProgress: 'In Progress', done: 'Done' }, // default column names
  issueStatus: 'In progress', // the issue's own status set when the card is In Progress
  issueFields: { start: 'Start date', end: 'End date' }, // org issue fields
  boardFields: { workedAt: 'Worked at', untracked: 'Untracked date', barStart: 'Bar start', barEnd: 'Bar end' },
  workHours: { days: [1, 2, 3, 4, 5], from: 8, to: 20 }, // local time; runs outside are skipped
  everyMinutes: 5, // timer interval: 1, 5, 10, 15 or 30 (Apps Script's options). Run installTrigger after changing it
  maxRunMs: 5 * 60 * 1000, // whole run, all boards; stop early, the next run picks up the rest (Apps Script limit is 6 min)
  pageSize: 50, // board items per GraphQL page; smaller pages make GitHub 504s less likely
  retries: 2, // extra attempts for a GitHub call that times out, drops, or returns 5xx
  retryWaitMs: 3000, // pause before the first retry; doubles each time
  fieldIdsMaxAgeMs: 24 * 60 * 60 * 1000, // re-read the org issue field ids once a day; reuse them in between
};

let runStarted_ = Date.now(); // reset by run_(); retries stop once the run's time budget is spent

const API = 'https://api.github.com';
const API_VERSION = '2026-03-10';

/** Timer entry point. */
function syncBoard() {
  if (!inWorkHours_(new Date())) return;
  run_();
}

/** Run once now, ignoring work hours. Use this from the editor. */
function syncBoardNow() {
  run_();
}

/** Creates the timer (run once from the editor, and again after changing everyMinutes). */
function installTrigger() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'syncBoard')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('syncBoard').timeBased().everyMinutes(CONFIG.everyMinutes).create();
  Logger.log(`Trigger installed: syncBoard every ${CONFIG.everyMinutes} minutes`);
}

function run_() {
  runStarted_ = Date.now();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) {
    Logger.log('Another run is in progress, skipping');
    return;
  }
  try {
    sync_();
  } finally {
    lock.releaseLock();
  }
}

function sync_() {
  const started = Date.now();
  const dryRun = PropertiesService.getScriptProperties().getProperty('DRY_RUN') !== 'false';
  const today = day_(new Date());
  const issueFieldIds = readIssueFieldIds_();

  for (const target of CONFIG.projects) {
    if (Date.now() - started > CONFIG.maxRunMs) {
      log_(`Out of time, ${target.name} #${target.number} waits for the next run`);
      continue;
    }
    try {
      syncProject_(target, { started, dryRun, today, issueFieldIds });
    } catch (e) {
      log_(`ERROR ${target.name} #${target.number}: ${e.message}`);
    }
  }
}

function syncProject_(target, run) {
  const { started, dryRun, today, issueFieldIds } = run;
  const columns = Object.assign({}, CONFIG.board, target.board);
  const { project, items } = readBoard_(target.number);
  const counts = {};
  let stopped = false;

  log_(`${dryRun ? 'DRY RUN, nothing is written. ' : ''}${project.title} #${target.number}: ${items.length} items, today ${today}`);

  for (const item of items) {
    if (Date.now() - started > CONFIG.maxRunMs) {
      stopped = true;
      break;
    }
    const changes = plan_(item, today, columns);
    for (const c of changes) {
      counts[c.what] = (counts[c.what] || 0) + 1;
      log_(`${item.ref} ${c.what}: ${c.from || '(empty)'} -> ${c.to || '(empty)'}`);
      if (dryRun) continue;
      try {
        apply_(c, item, project, issueFieldIds);
      } catch (e) {
        log_(`WARNING ${item.ref} ${c.what}: ${e.message}`);
      }
    }
  }

  const summary = Object.keys(counts).map((k) => `${k} ${counts[k]}`).join(', ') || 'nothing to change';
  log_(`${project.title} #${target.number} ${dryRun ? 'would change' : 'changed'}: ${summary}${stopped ? ' (stopped early, next run continues)' : ''}`);
}

/** Works out what should change for one board item. Pure: reads nothing, writes nothing. */
function plan_(item, today, columns) {
  const f = CONFIG.boardFields;
  const changes = [];
  const add = (what, kind, from, to, extra) => {
    if ((from || '') !== (to || '')) changes.push(Object.assign({ what, kind, from, to }, extra));
  };

  const open = item.state === 'OPEN';
  const start = item.start || day_(new Date(item.createdAt));
  add(CONFIG.issueFields.start, 'issueField', item.start, start, { field: 'start' });

  let workedAt = item.workedAt;
  if (item.column === columns.inProgress && open) {
    if ((item.issueStatus || '').toLowerCase() !== CONFIG.issueStatus.toLowerCase()) {
      add('Issue status', 'issueStatus', item.issueStatus, CONFIG.issueStatus);
    }
    if (!workedAt) workedAt = today;
    add(f.workedAt, 'boardField', item.workedAt, workedAt, { field: 'workedAt' });
  }

  let end = item.end;
  const completed = !open && item.stateReason === 'COMPLETED';
  if (!end && (item.column === columns.done || completed)) {
    end = item.closedAt ? day_(new Date(item.closedAt)) : today;
    add(CONFIG.issueFields.end, 'issueField', item.end, end, { field: 'end' });
  }

  let untracked = item.untracked;
  if (open && !end) {
    untracked = today;
    add(f.untracked, 'boardField', item.untracked, untracked, { field: 'untracked' });
  }

  const barEnd = end || untracked;
  let barStart = workedAt || start;
  if (barEnd && barStart > barEnd) {
    // A bar cannot start after it ends (e.g. a hand-typed Start date later than the End date):
    // fall back to Start date, then the creation day, then a one-day bar.
    barStart = [start, day_(new Date(item.createdAt))].find((d) => d && d <= barEnd) || barEnd;
  }
  add(f.barStart, 'boardField', item.barStart, barStart, { field: 'barStart' });
  add(f.barEnd, 'boardField', item.barEnd, barEnd, { field: 'barEnd' });
  return changes;
}

function apply_(c, item, project, issueFieldIds) {
  if (c.kind === 'issueStatus') {
    rest_('patch', `/repos/${item.repo}/issues/${item.number}`, { status: c.to });
  } else if (c.kind === 'issueField') {
    // POST adds this one value and leaves the issue's other fields alone (PUT would replace them all).
    rest_('post', `/repos/${item.repo}/issues/${item.number}/issue-field-values`, {
      issue_field_values: [{ field_id: issueFieldIds[c.field], value: c.to }],
    });
  } else {
    const fieldId = project.fieldIds[c.field];
    if (c.to) {
      graphql_(
        `mutation($p:ID!,$i:ID!,$f:ID!,$d:Date!){updateProjectV2ItemFieldValue(input:{projectId:$p,itemId:$i,fieldId:$f,value:{date:$d}}){clientMutationId}}`,
        { p: project.id, i: item.id, f: fieldId, d: c.to }
      );
    } else {
      graphql_(
        `mutation($p:ID!,$i:ID!,$f:ID!){clearProjectV2ItemFieldValue(input:{projectId:$p,itemId:$i,fieldId:$f}){clientMutationId}}`,
        { p: project.id, i: item.id, f: fieldId }
      );
    }
  }
}

/** Reads the board's fields and every issue on it, with the values the sync needs. */
function readBoard_(number) {
  const f = CONFIG.boardFields;
  const query = `query($org:String!,$n:Int!,$after:String){organization(login:$org){projectV2(number:$n){
    id title fields(first:100){nodes{... on ProjectV2FieldCommon{id name}}}
    items(first:${CONFIG.pageSize},after:$after){pageInfo{hasNextPage endCursor} nodes{
      id isArchived
      column:fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}}
      workedAt:fieldValueByName(name:"${f.workedAt}"){... on ProjectV2ItemFieldDateValue{date}}
      untracked:fieldValueByName(name:"${f.untracked}"){... on ProjectV2ItemFieldDateValue{date}}
      barStart:fieldValueByName(name:"${f.barStart}"){... on ProjectV2ItemFieldDateValue{date}}
      barEnd:fieldValueByName(name:"${f.barEnd}"){... on ProjectV2ItemFieldDateValue{date}}
      content{... on Issue{number state stateReason createdAt closedAt repository{nameWithOwner} status{name}
        issueFieldValues(first:50){nodes{... on IssueFieldDateValue{value field{... on IssueFieldDate{name}}}}}}}
    }}}}}`;

  let project = null;
  const items = [];
  let after = null;
  do {
    const p = graphql_(query, { org: CONFIG.org, n: number, after }, true).organization.projectV2;
    if (!project) {
      const byName = {};
      p.fields.nodes.forEach((n) => n.name && (byName[n.name] = n.id));
      const fieldIds = {};
      Object.keys(f).forEach((k) => {
        if (!byName[f[k]]) throw new Error(`Board #${number} has no field named "${f[k]}"`);
        fieldIds[k] = byName[f[k]];
      });
      project = { id: p.id, title: p.title, fieldIds };
    }
    p.items.nodes.forEach((n) => {
      const c = n.content;
      if (n.isArchived || !c || !c.number || !c.repository) return; // archived, drafts, pull requests
      const dates = {};
      (c.issueFieldValues.nodes || []).forEach((v) => v.field && (dates[v.field.name] = v.value));
      items.push({
        id: n.id,
        ref: `${c.repository.nameWithOwner.split('/')[1]}#${c.number}`,
        repo: c.repository.nameWithOwner,
        number: c.number,
        state: c.state,
        createdAt: c.createdAt,
        closedAt: c.closedAt,
        stateReason: c.stateReason,
        issueStatus: c.status && c.status.name,
        column: n.column && n.column.name,
        start: dates[CONFIG.issueFields.start] || null,
        end: dates[CONFIG.issueFields.end] || null,
        workedAt: n.workedAt && n.workedAt.date,
        untracked: n.untracked && n.untracked.date,
        barStart: n.barStart && n.barStart.date,
        barEnd: n.barEnd && n.barEnd.date,
      });
    });
    after = p.items.pageInfo.hasNextPage ? p.items.pageInfo.endCursor : null;
  } while (after);
  return { project, items };
}

/**
 * Numeric ids of the org issue fields, for the REST issue-field-values endpoint.
 * They almost never change, so they are kept in the ISSUE_FIELD_IDS script property and re-read
 * from GitHub once a day. If GitHub cannot be reached, the saved ids are used, so a GitHub outage
 * at this step no longer stops both boards.
 */
function readIssueFieldIds_() {
  const props = PropertiesService.getScriptProperties();
  const names = JSON.stringify(CONFIG.issueFields);
  let saved = null;
  try {
    saved = JSON.parse(props.getProperty('ISSUE_FIELD_IDS') || 'null');
  } catch (e) {
    saved = null;
  }
  if (saved && saved.names !== names) saved = null; // field names changed in CONFIG: the saved ids are not for them
  if (saved && Date.now() - saved.savedAt < CONFIG.fieldIdsMaxAgeMs) return saved.ids;

  let all;
  try {
    all = rest_('get', `/orgs/${CONFIG.org}/issue-fields`);
  } catch (e) {
    if (!saved) throw e;
    log_(`Using saved issue field ids from ${new Date(saved.savedAt).toISOString()}: GitHub unreachable (${e.message.split('\n')[0].slice(0, 120)})`);
    return saved.ids;
  }
  const ids = {};
  Object.keys(CONFIG.issueFields).forEach((k) => {
    const hit = all.find((x) => x.name === CONFIG.issueFields[k]);
    if (!hit) throw new Error(`${CONFIG.org} has no issue field named "${CONFIG.issueFields[k]}"`);
    ids[k] = hit.id;
  });
  props.setProperty('ISSUE_FIELD_IDS', JSON.stringify({ names, ids, savedAt: Date.now() }));
  return ids;
}

function graphql_(query, variables, allowPartial) {
  const r = rest_('post', '/graphql', { query, variables });
  if (r.errors && allowPartial && r.data) {
    log_(`Skipped ${r.errors.length} board items the token cannot read (pull requests, or issues in repositories it has no access to)`);
    return r.data;
  }
  if (r.errors) {
    const seen = {};
    r.errors.forEach((e) => {
      const key = `${e.message} at ${(e.path || []).map((p) => (typeof p === 'number' ? '#' : p)).join('.')}`;
      seen[key] = (seen[key] || 0) + 1;
    });
    throw new Error(Object.keys(seen).map((k) => `${k} (x${seen[k]})`).join('; '));
  }
  return r.data;
}

function rest_(method, path, body) {
  const token = PropertiesService.getScriptProperties().getProperty('GITHUB_TOKEN');
  if (!token) throw new Error('Set the GITHUB_TOKEN script property');
  const options = {
    method,
    muteHttpExceptions: true,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': API_VERSION,
    },
  };
  if (body) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(body);
  }
  // GitHub sometimes times out (504) or drops the connection ("Address unavailable").
  // Every call here is safe to repeat (reads, and writes that set a fixed value), so retry those.
  for (let attempt = 0; ; attempt++) {
    let failure;
    try {
      const res = UrlFetchApp.fetch(API + path, options);
      const code = res.getResponseCode();
      const text = res.getContentText();
      if (code < 300) return text ? JSON.parse(text) : null;
      failure = new Error(`${method.toUpperCase()} ${path} -> ${code} ${text.slice(0, 300)}`);
      if (code < 500) throw failure; // 4xx: retrying will not help
    } catch (e) {
      if (e === failure && !/-> 5\d\d /.test(e.message)) throw e;
      failure = e;
    }
    const wait = CONFIG.retryWaitMs * Math.pow(2, attempt);
    if (attempt >= CONFIG.retries || Date.now() - runStarted_ + wait > CONFIG.maxRunMs) throw failure;
    log_(`Retrying ${method.toUpperCase()} ${path} in ${wait / 1000}s (${failure.message.split('\n')[0].slice(0, 120)})`);
    Utilities.sleep(wait);
  }
}

function day_(date) {
  return Utilities.formatDate(date, CONFIG.timezone, 'yyyy-MM-dd');
}

function inWorkHours_(date) {
  const dow = Number(Utilities.formatDate(date, CONFIG.timezone, 'u')) % 7; // 1=Mon ... 7=Sun -> 0
  const hour = Number(Utilities.formatDate(date, CONFIG.timezone, 'H'));
  const w = CONFIG.workHours;
  return w.days.indexOf(dow) !== -1 && hour >= w.from && hour < w.to;
}

function log_(msg) {
  Logger.log(msg);
}
