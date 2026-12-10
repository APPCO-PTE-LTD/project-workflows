// Runs Code.gs locally in dry-run mode against the real board, read-only.
// Usage: node apps-script/dry-run.mjs   (uses the token from `gh auth token`)
// Any write request is refused here, whatever DRY_RUN says.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';

const token = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
const props = { GITHUB_TOKEN: token, DRY_RUN: 'true' };

const UrlFetchApp = {
  fetch(url, o) {
    const body = o.payload || '';
    const isRead = o.method === 'get' || (url.endsWith('/graphql') && !/^\s*mutation/.test(JSON.parse(body).query));
    if (!isRead) throw new Error(`dry-run harness refused a write: ${o.method} ${url}`);
    const args = ['-sS', '-X', o.method.toUpperCase(), url, '-w', '\n%{http_code}'];
    for (const [k, v] of Object.entries(o.headers)) args.push('-H', `${k}: ${v}`);
    if (body) args.push('-H', 'Content-Type: application/json', '--data-binary', '@-');
    const out = execFileSync('curl', args, { input: body, encoding: 'utf8', maxBuffer: 64 << 20 });
    const i = out.lastIndexOf('\n');
    return { getResponseCode: () => Number(out.slice(i + 1)), getContentText: () => out.slice(0, i) };
  },
};
const tzParts = (d, tz) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(d).map((p) => [p.type, p.value]));
const Utilities = {
  formatDate(d, tz, fmt) {
    const p = tzParts(d, tz);
    if (fmt === 'yyyy-MM-dd') return `${p.year}-${p.month}-${p.day}`;
    if (fmt === 'H') return String(Number(p.hour));
    if (fmt === 'u') return String(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday) + 1);
    throw new Error('unsupported format ' + fmt);
  },
};
const ctx = vm.createContext({
  UrlFetchApp, Utilities,
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null }) },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  Logger: { log: (m) => console.log(m) },
  console, Date, JSON, Object, Number, String, Error,
});
vm.runInContext(readFileSync(new URL('./Code.gs', import.meta.url), 'utf8'), ctx);
vm.runInContext('syncBoardNow()', ctx);
