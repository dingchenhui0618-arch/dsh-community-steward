import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classify, markHandled, freshState, loadConfig, loadWatchlist, actionUsage, threadIdOf, unmarkHandled, resolveDailyActionLimit, statusSummary, buildSearchRepoArgs, queryBucket, selectDiscoveryCandidates, selectThirdPartyOpportunities, actionKindOf, normalizeRepoIssue, withStateLock, isThirdPartyRelevant, resolveCommunityWeeklyLimit, resolveThirdPartyPerRepoWeeklyLimit, weekDatesShanghai } from '../steward.mjs';
import { renderReport } from '../lib/report.mjs';
import { gmailRowKey } from '../lib/util.mjs';
import { replyCandidate, isRelevantRepo } from '../lib/util.mjs';
import { notificationHtmlUrl } from '../lib/github.mjs';

const cfg = { owner: 'octo-owner', maxOwnItems: 25, maxExternalActionsPerDay: 3, thirdPartyReservePerDay: 1, bulkSenderPatterns: [], replyHintPattern: 'deepseek|plugin|harness|合作' };
const now = new Date('2026-12-23T01:10:00Z');

function notif(over = {}) {
  return {
    id: 101, unread: true, reason: 'mention', updated_at: '2026-12-23T01:00:00Z',
    subject: { title: 'DeepSeek plugin question', type: 'Issue', url: 'https://api.github.com/repos/other/dsh-awesome/issues/5' },
    repository: { full_name: 'other/dsh-awesome', html_url: 'https://github.com/other/dsh-awesome' },
    ...over,
  };
}
function issue(over = {}) {
  return {
    number: 1, title: 'Feature suggestion', url: 'https://github.com/octo-owner/dsh-thing/issues/1',
    isPullRequest: false, commentsCount: 0, updatedAt: '2026-12-20T00:00:00Z',
    repository: { nameWithOwner: 'octo-owner/dsh-thing' }, ...over,
  };
}
function gRow(over = {}) {
  return {
    index: 0, threadId: 'thread-f:1', msgId: 'msg-f:1', email: 'alice@example.org', name: 'Alice',
    subject: 'Cooperation on DeepSeek plugin', snippet: 'Hi, can we cooperate on a plugin?',
    date: 'Wed, Dec 23, 2026, 1:10 PM', unread: true, ...over,
  };
}
const bulkRow = gRow({ email: 'notifications@github.com', name: 'GitHub', subject: '[dsh] DeepSeek plugin issue', date: 'Wed, Dec 23, 2026, 1:05 PM' });
function watch(over = {}) {
  const info = { stargazers_count: 1200, open_issues_count: 12, pushed_at: '2026-12-23T00:00:00Z', archived: false, ...(over.info || {}) };
  const recent = over.recent || [{ number: 5, title: 'DeepSeek plugin question', html_url: 'https://github.com/other/dsh-awesome/issues/5', comments: 2, updated_at: '2026-12-23T00:00:00Z' }];
  return { repo: 'other/dsh-awesome', why: '高星生态', info, recent };
}
const mention = issue({ number: 9, title: 'Need maintainers for DeepSeek plugin', url: 'https://github.com/third/other-plugin/issues/9', repository: { nameWithOwner: 'third/other-plugin' } });

test('first run records a baseline without flagging existing items as new', () => {
  const state = freshState();
  const first = classify({
    cfg, state, now,
    notifications: [notif()], ownOpen: [issue()], mentions: [mention, issue()],
    gmail: { ok: true, rows: [gRow(), bulkRow] }, watchlist: [watch()],
  });
  assert.equal(first.baseline, true);
  assert.equal(first.data.baseline, true);
  assert.equal(first.data.notifications.length, 1);
  assert.equal(first.data.notifications[0].isNew, false);
  assert.equal(first.data.ownOpen[0].isNew, false);
  // own-repo item from the mentions search is excluded from cross-repo mentions
  assert.equal(first.data.mentions.length, 1);
  assert.equal(first.data.mentions[0].repo, 'third/other-plugin');
  assert.equal(first.data.mentions[0].isNew, false);
  assert.equal(first.data.gmail.rows.length, 2);
  const human = first.data.gmail.rows.find((r) => r.email === 'alice@example.org');
  assert.equal(human.isNew, false);
  assert.equal(human.candidate, true);
  assert.match(human.reason, /^keyword:/);
  const bulk = first.data.gmail.rows.find((r) => r.email === 'notifications@github.com');
  assert.equal(bulk.candidate, false);
  assert.equal(bulk.reason, 'bulk-notification');
  assert.equal(first.data.watchlist[0].changed, false);
  assert.equal(first.data.watchlist[0].recentIssues.length, 1);
  assert.ok(first.nextBaselines.notifications.seen['gh:notif:101']);
  assert.ok(first.nextBaselines.ownOpen.seen['gh:own:octo-owner/dsh-thing#1']);
  assert.ok(first.nextBaselines.mentions.seen['gh:mention:third/other-plugin#9']);
  assert.ok(first.nextBaselines.gmail.seen[gmailRowKey(gRow())]);
  assert.ok(first.nextBaselines.watch.seen['other/dsh-awesome']);
  assert.equal(first.counts.gmailNew, 0);
});

test('second run flags only changed items and new mail', () => {
  const state = freshState();
  const first = classify({ cfg, state, now, notifications: [notif()], ownOpen: [issue()], mentions: [mention], gmail: { ok: true, rows: [gRow(), bulkRow] }, watchlist: [watch()] });
  const base = { ...state, baselines: first.nextBaselines };
  const bob = gRow({ email: 'bob@example.org', name: 'Bob', subject: 'DeepSeek plugin integration', snippet: 'Could you help maintain?', date: 'Thu, Dec 24, 2026, 9:00 AM' });
  const second = classify({
    cfg, state: base, now: new Date('2026-12-24T01:10:00Z'),
    notifications: [notif({ updated_at: '2026-12-24T00:30:00Z' })],
    ownOpen: [issue({ commentsCount: 1, updatedAt: '2026-12-24T00:20:00Z' })],
    mentions: [issue({ ...mention, updatedAt: '2026-12-24T00:10:00Z', commentsCount: 3 })],
    gmail: { ok: true, rows: [gRow(), bulkRow, bob] },
    watchlist: [watch({ info: { pushed_at: '2026-12-24T00:00:00Z', stargazers_count: 1230 }, recent: [{ number: 5, title: 'DeepSeek plugin question', html_url: 'https://github.com/other/dsh-awesome/issues/5', comments: 4, updated_at: '2026-12-24T00:00:00Z' }] })],
  });
  assert.equal(second.baseline, false);
  assert.equal(second.data.notifications[0].isNew, true);
  assert.equal(second.data.ownOpen[0].isNew, true);
  assert.equal(second.data.mentions[0].isNew, true);
  const rows = second.data.gmail.rows;
  assert.equal(rows.find((r) => r.email === 'alice@example.org').isNew, false);
  const newBob = rows.find((r) => r.email === 'bob@example.org');
  assert.equal(newBob.isNew, true);
  assert.equal(newBob.candidate, true);
  assert.equal(second.counts.gmailNew, 1);
  const w = second.data.watchlist[0];
  assert.equal(w.changed, true);
  assert.match(w.reason, /有新 push/);
  assert.match(w.reason, /issue\/PR 有新活动/);
  assert.match(w.reason, /stars \+30/);
  assert.equal(w.reason.includes('open issues'), false);
  assert.equal(w.recentIssues.length, 1);
});

test('handled markers are echoed in the report and can be recorded in memory', async () => {
  const state = freshState();
  state.handled = { 'gh:notif:101': { note: '回复了维护建议', at: '2026-12-23T02:00:00Z' } };
  const out = classify({ cfg, state, now, notifications: [notif({ unread: false })], ownOpen: [], mentions: [], gmail: { ok: true, rows: [] }, watchlist: [] });
  assert.equal(out.data.notifications.length, 1);
  assert.equal(out.data.notifications[0].isNew, false);
  assert.equal(out.data.notifications[0].handled, '回复了维护建议');
  const tmp = freshState();
  const marked = await markHandled('gm:abc123', 'drafted reply', { state: tmp });
  assert.equal(marked.note, 'drafted reply');
  assert.equal(tmp.handled['gm:abc123'].note, 'drafted reply');
  assert.equal(out.nextBaselines.notifications.seen['gh:notif:101'], '2026-12-23T01:00:00Z');
});

test('gmail failure does not corrupt baselines and first successful scan becomes the mail baseline', () => {
  const state = freshState();
  const fail = classify({ cfg, state, now, notifications: [], ownOpen: [], mentions: [], gmail: { ok: false, error: 'no extension connected' }, watchlist: [] });
  assert.equal(fail.data.gmail.ok, false);
  assert.equal(fail.data.gmail.error, 'no extension connected');
  assert.ok(fail.data.errors.some((e) => e.includes('no extension connected')));
  assert.equal('gmail' in fail.nextBaselines, false);
  const base = { ...state, baselines: fail.nextBaselines };
  const ok = classify({ cfg, state: base, now, notifications: [notif()], ownOpen: [], mentions: [], gmail: { ok: true, rows: [gRow()] }, watchlist: [] });
  assert.equal(ok.baseline, false);
  assert.equal(ok.data.gmail.rows[0].isNew, false);
  assert.ok(ok.nextBaselines.gmail.seen[gmailRowKey(gRow())]);
  // a later failure keeps the existing gmail baseline
  const base2 = { ...state, baselines: ok.nextBaselines };
  const fail2 = classify({ cfg, state: base2, now, notifications: [], ownOpen: [], mentions: [], gmail: { ok: false, error: 'bridge down' }, watchlist: [] });
  assert.deepEqual(fail2.nextBaselines.gmail, ok.nextBaselines.gmail);
});

test('notification URLs point to the repo for CheckSuite and to the issue API path otherwise', () => {
  assert.equal(notificationHtmlUrl({ subject: { type: 'CheckSuite' }, repository: { full_name: 'o/r' } }), 'https://github.com/o/r/actions');
  assert.equal(notificationHtmlUrl(notif()), 'https://github.com/other/dsh-awesome/issues/5');
});

test('rendered report contains all sections, keys and handled annotations', () => {
  const state = freshState();
  const first = classify({ cfg, state, now, notifications: [notif()], ownOpen: [issue()], mentions: [mention], gmail: { ok: true, rows: [gRow(), bulkRow] }, watchlist: [watch()], discovery: { ran: true, found: [{ fullName: 'new/dsh-kit', stargazersCount: 777, updatedAt: '2026-12-22T00:00:00Z', description: 'A DSH kit' }] } });
  const md = renderReport(first.data);
  for (const h of ['## 概览', '## 1. GitHub 通知', '## 2. 自有仓库开放 issue / PR', '## 3. 跨仓库涉及我', '## 4. Gmail 收件箱', '## 5. 第三方高星 watchlist 动态', '## 6. 第三方项目维护机会', '## 7. 生态发现', '## 8. 值班 agent 待办']) assert.ok(md.includes(h), `missing heading ${h}`);
  assert.ok(md.includes('`gh:notif:101`'));
  assert.ok(md.includes('`gh:own:octo-owner/dsh-thing#1`'));
  assert.ok(md.includes('`gh:mention:third/other-plugin#9`'));
  assert.ok(md.includes('`gh:community:other/dsh-awesome#5`'));
  assert.ok(md.includes('Alice'));
  assert.ok(md.includes('new/dsh-kit'));
  assert.ok(md.includes('首次基线运行'));
  assert.ok(md.includes('other/dsh-awesome'));
  assert.ok(md.includes('watchlist 实际变化'));
  assert.ok(md.includes('watchlist 新加入监测'));
  assert.ok(md.includes('【通用 DeepSeek】'));
  assert.ok(md.includes('先处理 §6 的第三方项目维护机会'));
  assert.ok(md.includes('每日对外动作总上限 **3 条**'));
  assert.ok(md.includes('第三方预留 1/日'));
  assert.ok(md.includes('STEWARD_NO_BRIDGE_START=1'));
  assert.ok(md.includes('永不点击发送'));
});

test('automated mail and bulk senders never become reply candidates', () => {
  const aliyun = { email: 'system@notice.aliyun.com', name: '阿里云计算', subject: '安全态势报告-2026 年 11 月', snippet: '社区开源生态观察，请勿直接回复' };
  assert.deepEqual(replyCandidate(aliyun, {}), { candidate: false, reason: 'bulk-notification' });
  const autoText = { email: 'desk@security.example', name: 'Security Desk', subject: '开源社区 plugin 报告', snippet: '本邮件由系统自动发出，请勿直接回复' };
  assert.deepEqual(replyCandidate(autoText, {}), { candidate: false, reason: 'automated-content' });
  const updates = { email: 'team@updates.typesafe.ai', name: 'TypeSafe', subject: 'DeepSeek plugin updates', snippet: 'new release' };
  assert.deepEqual(replyCandidate(updates, {}), { candidate: false, reason: 'bulk-notification' });
  const wake = { email: 'wake@pachat.ai', name: 'Pachat wake', subject: 'Pachat wake: new group message', snippet: 'DeepSeek Harness community' };
  assert.deepEqual(replyCandidate(wake, {}), { candidate: false, reason: 'bulk-notification' });
  const human = { email: 'alice@example.org', name: 'Alice', subject: 'Re: DeepSeek plugin idea', snippet: 'Would you like to collaborate on this?' };
  assert.equal(replyCandidate(human, {}).candidate, true);
});

test('discovery relevance requires DeepSeek / DSH in repo name or description', () => {
  assert.equal(isRelevantRepo({ fullName: 'someone/dsh-kit', description: 'A DSH toolkit' }), true);
  assert.equal(isRelevantRepo({ fullName: 'someone/cool-tool', description: 'DeepSeek model plugin for editors' }), true);
  assert.equal(isRelevantRepo({ fullName: 'morluto/rea', description: 'Reverse engineer anything, Reimagine everything.' }), false);
  assert.equal(isRelevantRepo({ fullName: 'some/other', description: 'A generic AI plugin ecosystem' }), false);
});

test('broad scope covers DeepSeek infrastructure, inference, training, and apps beyond DSH', () => {
  for (const repo of [
    { fullName: 'deepseek-ai/DeepInfer', description: 'Large-scale inference framework for DeepSeek models' },
    { fullName: 'deepseek-ai/DeepEP', description: 'Efficient expert-parallel communication library' },
    { fullName: 'antirez/ds4', description: 'DeepSeek 4 Flash and PRO local inference engine' },
    { fullName: 'EdgeTypE/better-deepseek', description: 'Browser extension that supercharges DeepSeek Chat' },
  ]) assert.equal(isRelevantRepo(repo), true, repo.fullName);
});

test('configured patrol includes general DeepSeek watchlist and discovery beyond harness', () => {
  const cfg = loadConfig();
  const watch = loadWatchlist();
  const queries = cfg.discoveryQueries.map((q) => (typeof q === 'string' ? q : q.query));
  for (const keyword of ['deepseek in:name,description', 'deepseek inference', 'deepseek training', 'deepseek agent', 'deepseek rag']) {
    assert.ok(queries.some((q) => q === keyword || q.startsWith(`${keyword} `)), `missing discovery query: ${keyword}`);
  }
  const repos = new Set(watch.map((w) => w.repo));
  for (const repo of ['deepseek-ai/DeepInfer', 'antirez/ds4', 'huggingface/open-r1', 'lessweb/deepcode-cli', 'EdgeTypE/better-deepseek']) {
    assert.ok(repos.has(repo), `missing watchlist repo: ${repo}`);
  }
  assert.ok(watch.length >= 30, 'watchlist should cover both DSH and the broader DeepSeek ecosystem');
});

test('daily external action ledger caps duplicates and accepts non-external records', async () => {
  const state = freshState();
  const date = '2026-12-23';
  const a = await markHandled('gh:own:alice/repo#1', 'commented', { state, date });
  assert.equal(a.external, true);
  assert.equal(a.usage.limit, 3);
  assert.equal(a.usage.used, 1);
  assert.deepEqual(a.usage.byKind, { own: 1, mention: 0, community: 0 });
  assert.equal(a.usage.reserveThirdParty, 1);
  assert.equal(a.usage.reserveUnspent, 1);
  assert.equal(a.usage.ownResponseCap, 2);
  await assert.rejects(markHandled('gh:mention:alice/repo#1', 'duplicate thread', { state, date }), /同一线程/);
  const nonExternal = await markHandled('gm:record1', 'observed only', { state, date, external: false });
  assert.equal(nonExternal.external, false);
  assert.equal(actionUsage(state, { date, limit: 3, reserveThirdParty: 1 }).used, 1);
  await markHandled('gh:own:alice/repo#3', 'opened fix PR', { state, date });
  // Two own-repo replies exhaust the own-response cap but not the third-party reserved seat.
  await assert.rejects(markHandled('gh:own:alice/repo#4', 'should reserve a seat', { state, date }), /预留/);
  await assert.rejects(markHandled('gh:own:alice/repo#4', 'observed gh only', { state, date, external: false }), /不能标记为 --non-external/);
  await assert.rejects(markHandled('gh:notif:123', 'notification handled', { state, date }), /--non-external/);
  const notif = await markHandled('gh:notif:123', 'CI notification observed', { state, date, external: false });
  assert.equal(notif.external, false);
  assert.equal(actionUsage(state, { date, limit: 3, reserveThirdParty: 1 }).used, 2);
  const c = await markHandled('gh:community:other/dsh-awesome#77', 'opened docs fix PR', { state, date });
  assert.equal(c.external, true);
  assert.equal(c.usage.used, 3);
  assert.equal(c.usage.byKind.community, 1);
  assert.equal(c.usage.reserveUnspent, 0);
  assert.equal(c.usage.ownResponseCap, 3);
  await assert.rejects(markHandled('gh:own:alice/repo#4', 'fourth action', { state, date }), /已达上限/);
  assert.equal(threadIdOf('gh:own:alice/repo#1'), threadIdOf('gh:mention:alice/repo#1'));
  assert.equal(threadIdOf('gh:community:alice/repo#1'), threadIdOf('gh:own:alice/repo#1'));
  assert.equal(actionKindOf('gh:community:other/dsh-awesome#77'), 'community');
  assert.equal(actionUsage(state, { date, limit: 3, reserveThirdParty: 1 }).remaining, 0);
});

test('daily action limit respects explicit 0 as disabled and unmark releases the ledger', async () => {
  assert.equal(resolveDailyActionLimit(0), 0);
  assert.equal(resolveDailyActionLimit('0'), 0);
  assert.equal(resolveDailyActionLimit(undefined), 2);
  assert.equal(resolveDailyActionLimit(-1), 2);
  const state = freshState();
  const date = '2026-12-23';
  const usage = actionUsage(state, { date, limit: 0 });
  assert.equal(usage.limit, 0);
  assert.equal(usage.used, 0);
  assert.equal(usage.remaining, 0);
  await assert.rejects(markHandled('gh:own:alice/repo#1', 'disabled', { state, date, limit: 0 }), /已达上限（0\/0）/);
  await markHandled('gh:own:alice/repo#1', 'commented', { state, date });
  assert.equal(actionUsage(state, { date, limit: 2 }).used, 1);
  const released = unmarkHandled('gh:own:alice/repo#1', { state });
  assert.equal(released.action, 'unmarked');
  assert.equal(released.released, 1);
  assert.equal(actionUsage(state, { date, limit: 2 }).used, 0);
  assert.equal(statusSummary(freshState()).actionsToday.limit, resolveDailyActionLimit(loadConfig().maxExternalActionsPerDay));
  assert.equal(statusSummary(freshState()).actionsToday.reserveThirdParty, loadConfig().thirdPartyReservePerDay);
});

test('third-party opportunity queue ranks fresh unclaimed docs work and excludes ineligible issues', () => {
  const nowAt = new Date('2026-12-24T01:10:00Z');
  const mk = (number, over = {}) => ({
    number, title: 'Docs typo', html_url: `https://github.com/other/dsh-awesome/issues/${number}`, comments: 0,
    updated_at: '2026-12-23T00:00:00Z', created_at: '2026-12-20T00:00:00Z', labels: [], assignees: [], ...over,
  });
  const recent = [
    mk(11, { title: 'Docs archived guide cleanup' }),
    mk(12, { title: 'Docs cleanup assigned', assignees: [{ login: 'maintainer' }] }),
    mk(13, { title: 'Docs cleanup PR', pull_request: { url: 'https://api.github.com/x' } }),
    mk(14, { title: 'Docs cleanup: outdated integration guide', comments: 2, labels: [{ name: 'documentation' }, { name: 'help wanted' }] }),
    mk(15, { title: 'Docs cleanup old', updated_at: '2026-11-01T00:00:00Z' }),
    mk(16, { title: 'Docs cleanup chatty', comments: 9 }),
    mk(17, { title: 'Bug: error in parser', comments: 1, labels: [{ name: 'bug' }] }),
    mk(18, { title: 'Docs broken link extra' }),
  ];
  const q = { owner: 'octo-owner', maxThirdPartyOpportunities: 8, thirdPartyMaxUpdatedAgeDays: 14, thirdPartyMaxComments: 3, thirdPartyPerRepo: 2 };
  const watchlist = [
    { repo: 'other/dsh-awesome', info: { stargazers_count: 1200, archived: false }, recent },
    { repo: 'octo-owner/our-repo', info: { stargazers_count: 5, archived: false }, recent: [mk(99)] },
    { repo: 'other/archived', info: { stargazers_count: 5, archived: true }, recent: [mk(1)] },
    { repo: 'second/plugin', info: { stargazers_count: 50, archived: false }, recent: [mk(7, { title: 'Welcome plugin docs', labels: [{ name: 'good first issue' }] })] },
  ];
  const picked = selectThirdPartyOpportunities({ cfg: q, watchlist, handledMap: { 'gh:community:other/dsh-awesome#11': { note: 'done' } }, now: nowAt });
  assert.ok(picked.length > 0 && picked.length <= 8);
  assert.ok(picked.every((o) => o.repo !== 'octo-owner/our-repo' && o.repo !== 'other/archived'));
  assert.equal(picked.some((o) => [11, 12, 13, 15, 16].includes(o.number) && o.repo === 'other/dsh-awesome'), false);
  assert.ok(picked.some((o) => o.key === 'gh:community:other/dsh-awesome#14'));
  assert.ok(picked.some((o) => o.key === 'gh:community:second/plugin#7'));
  assert.ok(picked.filter((o) => o.repo === 'other/dsh-awesome').length <= 2, 'per-repo cap');
  assert.equal(picked[0].number, 14);
  assert.match(picked[0].signals.join(' '), /help wanted/);
  assert.deepEqual(picked[0].labels, ['documentation', 'help wanted']);
  // classify() normalizes API rows first; the normalized PR flag must still exclude pull requests.
  const normalized = watchlist.map((w) => ({ ...w, recent: (w.recent || []).map(normalizeRepoIssue) }));
  const pickedNormalized = selectThirdPartyOpportunities({ cfg: q, watchlist: normalized, handledMap: { 'gh:community:other/dsh-awesome#11': { note: 'done' } }, now: nowAt });
  assert.equal(pickedNormalized.some((o) => o.repo === 'other/dsh-awesome' && o.number === 13), false);
  assert.ok(pickedNormalized.some((o) => o.key === 'gh:community:other/dsh-awesome#14'));
  // Already handled opportunities are removed immediately; a live classification fires only once.
  const first = classify({ cfg: q, state: freshState(), now: nowAt, notifications: [], ownOpen: [], mentions: [], gmail: { ok: true, rows: [] }, watchlist: watchlist.slice(0, 1) });
  assert.ok(first.counts.thirdPartyOpportunities > 0);
  const handledState = { ...freshState(), handled: { 'gh:community:other/dsh-awesome#14': { note: 'opened PR' } } };
  const second = classify({ cfg: q, state: handledState, now: nowAt, notifications: [], ownOpen: [], mentions: [], gmail: { ok: true, rows: [] }, watchlist: watchlist.slice(0, 1) });
  assert.equal(second.data.thirdPartyOpportunities.some((o) => o.number === 14), false);
});

test('discovery search uses explicit stars sort and buckets DSH queries separately', () => {
  const args = buildSearchRepoArgs({ query: 'deepseek harness', minStars: 10, pushedSince: '2026-08-01', limit: 50 });
  assert.deepEqual(args.slice(0, 3), ['search', 'repos', 'deepseek harness']);
  const sortIdx = args.indexOf('--sort');
  assert.ok(sortIdx >= 0 && args[sortIdx + 1] === 'stars');
  const orderIdx = args.indexOf('--order');
  assert.ok(orderIdx >= 0 && args[orderIdx + 1] === 'desc');
  assert.equal(queryBucket('deepseek harness in:name,description,readme'), 'dsh');
  assert.equal(queryBucket('--topic=dsh-plugin'), 'dsh');
  assert.equal(queryBucket('dsh plugin in:name,description'), 'dsh');
  assert.equal(queryBucket('deepseek rag in:name,description'), 'general');
});

test('discovery quota guarantees DSH seats even when general DeepSeek repos have more stars', () => {
  const general = Array.from({ length: 15 }, (_, i) => ({ fullName: `g/rep${i}`, stargazersCount: 1000 - i, bucket: 'general', pushedAt: '2026-12-01T00:00:00Z' }));
  const dsh = Array.from({ length: 12 }, (_, i) => ({ fullName: `d/sh${i}`, stargazersCount: 50 - i, bucket: 'dsh', pushedAt: '2026-12-01T00:00:00Z' }));
  const picked = selectDiscoveryCandidates({ candidates: [...general, ...dsh], maxDiscovered: 20, dshQuota: 10 });
  assert.equal(picked.length, 20);
  assert.equal(picked.filter((p) => p.bucket === 'dsh').length, 10);
  assert.equal(picked.filter((p) => p.bucket === 'general').length, 10);
  assert.ok(picked.some((p) => p.fullName === 'd/sh0'));
  // When general is short, DSH fills the remaining seats.
  const shortGeneral = general.slice(0, 2);
  const filled = selectDiscoveryCandidates({ candidates: [...shortGeneral, ...dsh], maxDiscovered: 20, dshQuota: 10 });
  assert.equal(filled.filter((p) => p.bucket === 'dsh').length, 12);
  assert.equal(filled.filter((p) => p.bucket === 'general').length, 2);
});

test('third-party suppression and DeepSeek/DSH relevance keep queue narrow', () => {
  assert.equal(isThirdPartyRelevant('deepseek-ai/DeepSeek-R1', 'generic bug'), true);
  assert.equal(isThirdPartyRelevant('other/dsh-awesome', 'Docs typo'), true);
  assert.equal(isThirdPartyRelevant('other/unsloth', 'DeepSeek finetune bug'), true);
  assert.equal(isThirdPartyRelevant('other/unsloth', 'random UI bug'), false);
  const nowAt = new Date('2026-12-24T09:00:00Z');
  const issue = (number, title) => ({
    number, title, html_url: `https://github.com/deepseek-ai/awesome-deepseek-agent/issues/${number}`,
    comments: 0, updated_at: '2026-12-24T08:00:00Z', created_at: '2026-12-23T00:00:00Z', labels: [], assignees: [],
  });
  const q = { owner: 'octo-owner', maxThirdPartyOpportunities: 8, thirdPartyMaxUpdatedAgeDays: 14, thirdPartyMaxComments: 3, thirdPartyPerRepo: 2, thirdPartySuppressed: [{ key: 'deepseek-ai/awesome-deepseek-agent#516', reason: 'covered by #520' }] };
  const watchlist = [{ repo: 'deepseek-ai/awesome-deepseek-agent', info: { stargazers_count: 500, archived: false }, recent: [issue(516, 'reasonix archived docs cleanup'), issue(517, 'DeepSeek docs typo')] }];
  const picked = selectThirdPartyOpportunities({ cfg: q, watchlist, handledMap: {}, now: nowAt });
  assert.equal(picked.some((o) => o.number === 516), false);
  assert.equal(picked.some((o) => o.number === 517), true);
  const cls = classify({ cfg: q, state: freshState(), now: nowAt, notifications: [], ownOpen: [], mentions: [], gmail: { ok: true, rows: [] }, watchlist });
  assert.deepEqual(cls.data.thirdPartySuppressed.map((s) => s.key), ['gh:community:deepseek-ai/awesome-deepseek-agent#516']);
  assert.ok(renderReport(cls.data).includes('已抑制（不进入队列'));
});

test('weekly community cap and per-repo weekly cap reject proactive overreach', async () => {
  assert.equal(resolveCommunityWeeklyLimit(undefined), 3);
  assert.equal(resolveCommunityWeeklyLimit(0), 0);
  assert.equal(resolveThirdPartyPerRepoWeeklyLimit(undefined), 1);
  assert.deepEqual(weekDatesShanghai('2026-12-24'), ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27']);
  const state = freshState();
  state.actions = {
    '2026-12-21': [{ key: 'gh:community:other/a#1', threadId: 'x', at: '2026-12-21T01:00:00Z' }],
    '2026-12-22': [{ key: 'gh:community:other/b#2', threadId: 'x', at: '2026-12-22T01:00:00Z' }],
    '2026-12-23': [{ key: 'gh:community:other/c#3', threadId: 'x', at: '2026-12-23T01:00:00Z' }],
  };
  await assert.rejects(markHandled('gh:community:other/d#4', 'fourth this week', { state, date: '2026-12-24' }), /本周第三方社区维护已达上限/);
  const state2 = freshState();
  state2.actions = { '2026-12-23': [{ key: 'gh:community:other/dsh-awesome#50', threadId: 'x', at: '2026-12-23T01:00:00Z' }] };
  await assert.rejects(markHandled('gh:community:other/dsh-awesome#51', 'second in same repo this week', { state: state2, date: '2026-12-24' }), /同一第三方仓库本周已达维护上限/);
  const usage = actionUsage(state2, { date: '2026-12-24', limit: 3, reserveThirdParty: 1, maxCommunityActionsPerWeek: 3, thirdPartyPerRepoPerWeek: 1 });
  assert.equal(usage.communityWeekUsed, 1);
  assert.equal(usage.communityWeekLimit, 3);
  assert.equal(usage.communityRepoWeekUsed['other/dsh-awesome'], 1);
});

test('state lock serializes concurrent runs and is released after failure', async () => {
  const lockFile = join(tmpdir(), `steward-lock-${process.pid}-${Date.now()}.lock`);
  const order = [];
  const p1 = withStateLock(async () => {
    order.push('a-start');
    assert.ok(existsSync(lockFile));
    await new Promise((r) => setTimeout(r, 100));
    order.push('a-end');
  }, { lockFile });
  const p2 = withStateLock(async () => {
    order.push('b-start');
    order.push('b-end');
  }, { lockFile });
  await Promise.all([p1, p2]);
  assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'b-end']);
  assert.equal(existsSync(lockFile), false);
  await assert.rejects(withStateLock(async () => { throw new Error('boom'); }, { lockFile }), /boom/);
  assert.equal(existsSync(lockFile), false);
  // A stale-takeover token must not be deleted by the old holder's cleanup.
  await withStateLock(async () => { writeFileSync(lockFile, 'new-holder-token\n'); }, { lockFile });
  assert.equal(readFileSync(lockFile, 'utf8'), 'new-holder-token\n');
  rmSync(lockFile, { force: true });
});
