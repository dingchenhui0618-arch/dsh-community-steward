#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, appendFileSync, openSync, closeSync, statSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  nowIso, sha, gmailRowKey, replyCandidate, dateOnlyShanghai, localTimeShanghai, truncate
} from './lib/util.mjs';
import { isRelevantRepo } from './lib/util.mjs';
import * as github from './lib/github.mjs';
import * as gmailLib from './lib/gmail.mjs';
import { renderReport } from './lib/report.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
export const PATHS = {
  root: ROOT,
  config: path.join(ROOT, 'config.json'),
  watchlist: path.join(ROOT, 'watchlist.json'),
  stateDir: path.join(ROOT, 'state'),
  stateFile: path.join(ROOT, 'state', 'state.json'),
  reportsDir: path.join(ROOT, 'reports'),
  draftsDir: path.join(ROOT, 'drafts'),
};

const STAR_DELTA_ALERT = 25;

export function loadConfig() { return JSON.parse(readFileSync(PATHS.config, 'utf8')); }

export function loadWatchlist() {
  const raw = JSON.parse(readFileSync(PATHS.watchlist, 'utf8'));
  const list = Array.isArray(raw) ? raw : (raw.repos || []);
  return list.map((w) => (typeof w === 'string' ? { repo: w, why: '' } : w)).filter((w) => w && w.repo);
}

export function freshState() {
  return { version: 1, initializedAt: null, lastRunAt: null, baselines: {}, handled: {}, actions: {}, history: [], lastGmail: null, discovery: null };
}

export const DEFAULT_DAILY_EXTERNAL_ACTIONS = 2;

/** Resolve the daily external-action limit; an explicit 0 means external actions are disabled. */
export function resolveDailyActionLimit(value = DEFAULT_DAILY_EXTERNAL_ACTIONS) {
  if (value === undefined || value === null || value === '') return DEFAULT_DAILY_EXTERNAL_ACTIONS;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_DAILY_EXTERNAL_ACTIONS;
}

export const DEFAULT_COMMUNITY_ACTIONS_PER_WEEK = 3;
export const DEFAULT_THIRD_PARTY_PER_REPO_PER_WEEK = 1;

export function resolveCommunityWeeklyLimit(value = DEFAULT_COMMUNITY_ACTIONS_PER_WEEK) {
  if (value === undefined || value === null || value === '') return DEFAULT_COMMUNITY_ACTIONS_PER_WEEK;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_COMMUNITY_ACTIONS_PER_WEEK;
}

export function resolveThirdPartyPerRepoWeeklyLimit(value = DEFAULT_THIRD_PARTY_PER_REPO_PER_WEEK) {
  if (value === undefined || value === null || value === '') return DEFAULT_THIRD_PARTY_PER_REPO_PER_WEEK;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_THIRD_PARTY_PER_REPO_PER_WEEK;
}

/** Monday..Sunday Shanghai-date keys for the week containing date (YYYY-MM-DD). */
export function weekDatesShanghai(date = dateOnlyShanghai(new Date())) {
  const [y, m, d] = String(date).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const offset = (dt.getUTCDay() + 6) % 7;
  const monday = dt.getTime() - offset * 86400000;
  return Array.from({ length: 7 }, (_, i) => new Date(monday + i * 86400000).toISOString().slice(0, 10));
}

export function actionRepoOf(key) {
  const m = /^gh:(?:own|mention|community):([^#\s]+)#\d+$/i.exec(String(key || '').trim());
  return m ? m[1].toLowerCase() : null;
}

/** Community maintenance actions get a reserved portion of the same daily budget. */
export function resolveThirdPartyReserve(value = 0, limit = DEFAULT_DAILY_EXTERNAL_ACTIONS) {
  const cap = resolveDailyActionLimit(limit);
  const n = Number(value);
  return Math.min(cap, Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
}

// own/mention = replies to people already talking to us; community = proactive work on someone else's repo.
export const ACTION_KEY_PATTERN = /^gh:(own|mention|community):([^#\s]+)#(\d+)$/i;

export function actionKindOf(key) {
  const m = ACTION_KEY_PATTERN.exec(String(key || '').trim());
  return m ? m[1].toLowerCase() : null;
}

/** Normalize issue/PR keys to one thread id so multiple keys for the same thread collide. */
export function threadIdOf(key) {
  const k = String(key || '').trim();
  const m = /^gh:(?:own|mention|community):([^#\s]+)#(\d+)$/i.exec(k);
  return m ? `gh:thread:${m[1].toLowerCase()}#${m[2]}` : k.toLowerCase();
}

export function actionUsage(state = {}, { date = dateOnlyShanghai(new Date()), limit = DEFAULT_DAILY_EXTERNAL_ACTIONS, reserveThirdParty = 0, maxCommunityActionsPerWeek, thirdPartyPerRepoPerWeek } = {}) {
  const cap = resolveDailyActionLimit(limit);
  const reserve = resolveThirdPartyReserve(reserveThirdParty, cap);
  const entries = Array.isArray(state?.actions?.[date]) ? state.actions[date] : [];
  const byKind = { own: 0, mention: 0, community: 0 };
  for (const entry of entries) {
    const kind = actionKindOf(entry?.key);
    if (kind) byKind[kind]++;
  }
  const week = weekDatesShanghai(date);
  const repoWeek = {};
  let communityWeekUsed = 0;
  for (const day of week) {
    for (const entry of (Array.isArray(state?.actions?.[day]) ? state.actions[day] : [])) {
      if (actionKindOf(entry?.key) !== 'community') continue;
      communityWeekUsed++;
      const repo = actionRepoOf(entry.key);
      if (repo) repoWeek[repo] = (repoWeek[repo] || 0) + 1;
    }
  }
  const communityWeekLimit = resolveCommunityWeeklyLimit(maxCommunityActionsPerWeek);
  const perRepoWeekLimit = resolveThirdPartyPerRepoWeeklyLimit(thirdPartyPerRepoPerWeek);
  const reserveUnspent = Math.max(0, reserve - byKind.community);
  const ownResponseCap = Math.max(0, cap - reserveUnspent);
  return {
    date, used: entries.length, limit: cap, remaining: Math.max(0, cap - entries.length),
    byKind, reserveThirdParty: reserve, reserveUnspent, ownResponseUsed: byKind.own + byKind.mention, ownResponseCap,
    weekStart: week[0], weekEnd: week[6], communityWeekUsed, communityWeekLimit,
    communityWeekRemaining: Math.max(0, communityWeekLimit - communityWeekUsed),
    communityRepoWeekUsed: repoWeek, thirdPartyPerRepoWeekLimit: perRepoWeekLimit,
  };
}

function pruneActions(actions, keepDays = 30) {
  const dates = Object.keys(actions || {}).sort();
  if (dates.length <= keepDays) return actions;
  const drop = new Set(dates.slice(0, dates.length - keepDays));
  const next = {};
  for (const d of dates) if (!drop.has(d)) next[d] = actions[d];
  return next;
}

export function loadState() {
  if (!existsSync(PATHS.stateFile)) return freshState();
  try {
    return { ...freshState(), ...JSON.parse(readFileSync(PATHS.stateFile, 'utf8')) };
  } catch (e) {
    throw new Error(`state.json 读取失败，请先修复或备份后移走：${e.message}`);
  }
}

export function saveState(state) {
  mkdirSync(PATHS.stateDir, { recursive: true });
  const tmp = PATHS.stateFile + '.tmp';
  writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  // rename replaces atomically on the same volume (works on Windows too)
  renameSync(tmp, PATHS.stateFile);
}

export const STATE_LOCK_FILE = path.join(PATHS.stateDir, 'state.lock');

/** Serialize read-modify-write state operations across concurrent patrol rounds. */
export async function withStateLock(fn, { timeoutMs = 6 * 60_000, staleMs = 15 * 60_000, lockFile = STATE_LOCK_FILE } = {}) {
  mkdirSync(path.dirname(lockFile), { recursive: true });
  const started = Date.now();
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let fd = null;
  while (true) {
    try {
      fd = openSync(lockFile, 'wx');
      writeFileSync(fd, `${token} ${new Date().toISOString()}\n`);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const st = statSync(lockFile);
        if (Date.now() - st.mtimeMs > staleMs) { rmSync(lockFile, { force: true }); continue; }
      } catch {}
      if (Date.now() - started > timeoutMs) throw new Error(`state 锁等待超时（${lockFile}）；请确认没有另一轮采集长时间占用`);
      await new Promise((r) => setTimeout(r, 100 + Math.floor(Math.random() * 150)));
    }
  }
  try {
    return await fn();
  } finally {
    try { if (fd !== null) closeSync(fd); } catch {}
    // Only the current holder may release the lock (a stale takeover may have replaced it).
    try {
      const holder = readFileSync(lockFile, 'utf8').trim().split(/\s+/)[0];
      if (holder === token) rmSync(lockFile, { force: true });
    } catch {}
  }
}


export function repoOf(item) {
  return item?.repository?.nameWithOwner
    || item?.repository?.full_name
    || String(item?.repository_url || '').replace('https://api.github.com/repos/', '')
    || '';
}

export function normalizeNotification(n, handledMap = {}) {
  const repo = n?.repository?.full_name || '';
  const id = n?.id ?? sha(JSON.stringify([repo, n?.subject?.title, n?.updated_at]), 10);
  const key = `gh:notif:${id}`;
  return {
    key,
    repo,
    title: n?.subject?.title || '(无标题)',
    url: github.notificationHtmlUrl(n),
    reason: n?.reason || '',
    type: n?.subject?.type || '',
    updatedAt: n?.updated_at || '',
    sig: n?.updated_at || '',
    unread: !!n?.unread,
    handled: handledMap[key]?.note || null,
  };
}

export function normalizeIssueItem(item, kind, handledMap = {}) {
  const repo = repoOf(item);
  const number = item?.number;
  const key = `gh:${kind}:${repo}#${number}`;
  return {
    key,
    repo,
    number,
    title: item?.title || '',
    url: item?.url || item?.html_url || `https://github.com/${repo}/issues/${number}`,
    isPullRequest: !!item?.isPullRequest,
    commentsCount: item?.commentsCount ?? item?.comments ?? 0,
    updatedAt: item?.updatedAt || item?.updated_at || '',
    sig: `${item?.commentsCount ?? item?.comments ?? 0}|${item?.updatedAt || item?.updated_at || ''}`,
    handled: handledMap[key]?.note || null,
  };
}

export function normalizeRepoIssue(item) {
  return {
    number: item.number,
    title: item.title || '',
    url: item.html_url || '',
    isPullRequest: !!item.pull_request,
    comments: item.comments ?? 0,
    updatedAt: item.updated_at || '',
    createdAt: item.created_at || '',
    state: item.state || 'open',
    labels: (item.labels || []).map((l) => typeof l === 'string' ? l : l?.name).filter(Boolean),
    assignees: (item.assignees || []).map((a) => a?.login).filter(Boolean),
  };
}

function pruneSeen(seen, limit = 1200) {
  const entries = Object.entries(seen);
  if (entries.length <= limit) return seen;
  entries.sort((a, b) => String(a[1]?.firstSeen || a[1] || '').localeCompare(String(b[1]?.firstSeen || b[1] || '')));
  return Object.fromEntries(entries.slice(entries.length - limit));
}

/**
 * Rank fresh, unclaimed maintenance opportunities in OTHER people's watched repositories.
 * This is a triage queue, not an instruction to comment: the duty agent still reads the
 * thread, contributing guide and code and confirms the issue before taking any action.
 */
export function normalizeThirdPartySuppressed(value) {
  const out = {};
  const add = (key, reason) => {
    const raw = String(key || '').trim();
    if (!raw) return;
    const k = (/^gh:community:/i.test(raw) ? raw : `gh:community:${raw}`).toLowerCase();
    if (k) out[k] = String(reason || '已抑制（不重复处理）').trim();
  };
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string') add(item, '已抑制（不重复处理）');
      else if (item?.key) add(item.key, item.reason);
    }
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) add(k, typeof v === 'string' ? v : v?.reason);
  }
  return out;
}

/** Keep third-party queue on DeepSeek / DSH directly related repositories and issues. */
export function isThirdPartyRelevant(repo, title = '') {
  const r = String(repo || '').toLowerCase();
  if (/deepseek|(^|[^a-z0-9])dsh([^a-z0-9]|$)|dsh[-_]|harness/.test(r)) return true;
  return /deepseek|(^|[^a-z0-9])dsh([^a-z0-9]|$)|harness|深度求索|plugin|插件/i.test(String(title || ''));
}

export function selectThirdPartyOpportunities({ cfg = {}, watchlist = [], handledMap = {}, now = new Date() } = {}) {
  const max = Math.max(0, Number(cfg.maxThirdPartyOpportunities ?? 8) || 0);
  if (!max) return [];
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  const ageDays = Math.max(1, Number(cfg.thirdPartyMaxUpdatedAgeDays) || 14);
  const maxComments = Math.max(0, Number(cfg.thirdPartyMaxComments ?? 3));
  const perRepo = Math.max(1, Number(cfg.thirdPartyPerRepo) || 2);
  const ownerLower = String(cfg.owner || '').toLowerCase();
  const suppressed = normalizeThirdPartySuppressed(cfg.thirdPartySuppressed);
  const candidates = [];
  for (const w of watchlist || []) {
    if (!w?.repo || !w.info || w.error) continue;
    const repo = String(w.repo);
    if (repo.split('/')[0].toLowerCase() === ownerLower) continue;
    if (w.info.archived) continue;
    const stars = w.info.stargazers_count ?? 0;
    for (const raw of w.recent || []) {
      if (!raw || raw.pull_request || raw.isPullRequest || raw.state === 'closed') continue;
      const number = Number(raw.number);
      if (!Number.isInteger(number) || number <= 0) continue;
      const key = `gh:community:${repo}#${number}`;
      if (suppressed[key.toLowerCase()]) continue;
      if (handledMap[key]) continue;
      const title = String(raw.title || '');
      if (!isThirdPartyRelevant(repo, title)) continue;
      const updatedAt = raw.updated_at || raw.updatedAt || '';
      const updatedMs = Date.parse(updatedAt);
      if (!Number.isFinite(updatedMs) || nowMs - updatedMs > ageDays * 86400000 || updatedMs - nowMs > 86400000) continue;
      const comments = Number(raw.comments || 0);
      if (comments > maxComments) continue;
      if (Array.isArray(raw.assignees) && raw.assignees.length > 0) continue;
      const labels = (raw.labels || []).map((l) => typeof l === 'string' ? l : l?.name).filter(Boolean);
      const lowerLabels = labels.map((l) => l.toLowerCase());
      if (lowerLabels.some((l) => /^(wontfix|duplicate|invalid|dependencies|blocked)$/.test(l.trim()))) continue;
      let score = 0;
      const signals = [];
      if (lowerLabels.some((l) => l.includes('good first issue'))) { score += 6; signals.push('good first issue'); }
      if (lowerLabels.some((l) => l.includes('help wanted'))) { score += 5; signals.push('help wanted'); }
      if (lowerLabels.some((l) => /\b(docs?|documentation)\b|文档/.test(l))) { score += 4; signals.push('文档标签'); }
      if (lowerLabels.some((l) => /^bug\b/.test(l))) { score += 2; signals.push('bug 标签'); }
      if (/archiv|deprecated|outdated|stale|broken link|typo|documentation|docs?|文档|归档|过时|失效|拼写/i.test(title)) { score += 4; signals.push('维护线索'); }
      else if (/bug|error|crash|fail|regression|修复|报错|异常|崩溃|兼容/i.test(title)) { score += 2; signals.push('缺陷线索'); }
      if (comments === 0) { score += 3; signals.push('0 评论'); }
      else if (comments === 1) score += 1;
      const age = (nowMs - updatedMs) / 86400000;
      if (age <= 3) score += 2; else if (age <= 7) score += 1;
      candidates.push({ key, repo, number, title, url: raw.html_url || raw.url || `https://github.com/${repo}/issues/${number}`, comments, updatedAt, createdAt: raw.created_at || raw.createdAt || '', labels, assignees: [], stars, score, signals });
    }
  }
  candidates.sort((a, b) => b.score - a.score || Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.stars - a.stars || a.repo.localeCompare(b.repo) || a.number - b.number);
  const picked = [];
  const perRepoCount = new Map();
  for (const it of candidates) {
    if (picked.length >= max) break;
    const n = perRepoCount.get(it.repo) || 0;
    if (n >= perRepo) continue;
    picked.push(it);
    perRepoCount.set(it.repo, n + 1);
  }
  return picked;
}

/**
 * Pure reconciliation: compares a fresh snapshot against stored baselines and produces
 * the report data plus next baselines. No network / disk access here.
 */
export function classify(input = {}) {
  const {
    cfg = {},
    state = {},
    now = new Date(),
    notifications = [],
    ownOpen = [],
    mentions = [],
    gmail = { ok: false, rows: [], error: 'not collected' },
    watchlist = [],
    discovery = { ran: false, found: [] },
    errors = [],
  } = input;
  const iso = (now instanceof Date ? now : new Date(now)).toISOString();
  const baselines = state.baselines || {};
  const handledMap = state.handled || {};
  const baselineRun = Object.keys(baselines).length === 0;
  const outErrors = [...errors];
  const nextBaselines = { ...baselines };

  // ---- GitHub notifications ----
  const firstNotif = !('notifications' in baselines);
  const prevNotif = firstNotif ? {} : (baselines.notifications?.seen || {});
  const notifSeen = {};
  const notifItems = [];
  for (const n of notifications || []) {
    const item = normalizeNotification(n, handledMap);
    const isNew = !firstNotif && prevNotif[item.key] !== item.sig;
    notifSeen[item.key] = item.sig;
    item.isNew = isNew;
    // Report: unread items, anything new/changed, and anything previously touched.
    if (item.unread || isNew || item.handled) notifItems.push(item);
  }
  notifItems.sort((a, b) => Number(b.isNew) - Number(a.isNew) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
  nextBaselines.notifications = { checkedAt: iso, seen: notifSeen };

  // ---- Own repositories: open issues & PRs ----
  const firstOwn = !('ownOpen' in baselines);
  const prevOwn = firstOwn ? {} : (baselines.ownOpen?.seen || {});
  const ownSeen = {};
  const ownItems = [];
  const ownRefs = new Set();
  for (const raw of ownOpen || []) {
    const item = normalizeIssueItem(raw, 'own', handledMap);
    ownRefs.add(`${item.repo.toLowerCase()}#${item.number}`);
    item.isNew = !firstOwn && prevOwn[item.key] !== item.sig;
    ownSeen[item.key] = item.sig;
    ownItems.push(item);
  }
  ownItems.sort((a, b) => Number(b.isNew) - Number(a.isNew) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const ownShown = ownItems.slice(0, cfg.maxOwnItems || 25);
  nextBaselines.ownOpen = { checkedAt: iso, seen: ownSeen };

  // ---- Cross-repo mentions / involvement (own repos excluded) ----
  const firstMentions = !('mentions' in baselines);
  const prevMentions = firstMentions ? {} : (baselines.mentions?.seen || {});
  const mentionSeen = {};
  const mentionItems = [];
  const ownerLower = String(cfg.owner || '').toLowerCase();
  for (const raw of mentions || []) {
    const item = normalizeIssueItem(raw, 'mention', handledMap);
    const repoOwner = item.repo.split('/')[0].toLowerCase();
    if (ownerLower && repoOwner === ownerLower) continue;
    if (ownRefs.has(`${item.repo.toLowerCase()}#${item.number}`)) continue;
    item.isNew = !firstMentions && prevMentions[item.key] !== item.sig;
    mentionSeen[item.key] = item.sig;
    mentionItems.push(item);
  }
  mentionItems.sort((a, b) => Number(b.isNew) - Number(a.isNew) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
  nextBaselines.mentions = { checkedAt: iso, seen: mentionSeen };

  // ---- Gmail inbox (first visible page) ----
  let gmailOut;
  const gRows = [];
  if (!gmail || !gmail.ok) {
    gmailOut = { ok: false, error: gmail?.error || 'Gmail scan failed', rows: [] };
    outErrors.push(`Gmail: ${gmailOut.error}`);
    // Keep any earlier baseline so the next successful scan continues from it.
    if (baselines.gmail) nextBaselines.gmail = baselines.gmail;
  } else {
    const firstGmail = !('gmail' in baselines);
    const prevGmail = firstGmail ? {} : (baselines.gmail?.seen || {});
    const seen = { ...prevGmail };
    for (const raw of gmail.rows || []) {
      const key = gmailRowKey(raw);
      const rawCandidate = replyCandidate(raw, { bulkPatterns: cfg.bulkSenderPatterns || [], hintPattern: cfg.replyHintPattern });
      const isNew = !firstGmail && !seen[key];
      if (!seen[key]) seen[key] = { firstSeen: iso, email: raw.email, subject: raw.subject, date: raw.date };
      gRows.push({
        ...raw, key, isNew,
        candidate: rawCandidate.candidate,
        reason: rawCandidate.reason,
        handled: handledMap[key]?.note || null,
      });
    }
    gRows.sort((a, b) => Number(b.candidate) - Number(a.candidate) || Number(b.isNew) - Number(a.isNew));
    nextBaselines.gmail = { checkedAt: iso, seen: pruneSeen(seen) };
    gmailOut = { ok: true, rows: gRows };
  }

  // ---- Watchlist (third-party high-star repositories) ----
  const firstWatch = !('watch' in baselines);
  const prevWatch = firstWatch ? {} : (baselines.watch?.seen || {});
  const watchSeen = {};
  const watchOut = [];
  let watchOk = 0;
  for (const w of watchlist || []) {
    const repo = w.repo;
    if (w.error || !w.info) {
      outErrors.push(`watchlist ${repo}: ${w.error || 'no data'}`);
      if (prevWatch[repo]) watchSeen[repo] = prevWatch[repo];
      watchOut.push({ repo, why: w.why || '', error: w.error || 'no data', changed: false, recentIssues: [] });
      continue;
    }
    watchOk++;
    const info = w.info;
    const recentIssues = (w.recent || []).map(normalizeRepoIssue);
    const cur = {
      pushedAt: info.pushed_at || '',
      stars: info.stargazers_count ?? 0,
      openIssues: info.open_issues_count ?? 0,
      archived: !!info.archived,
      issueSig: recentIssues.map((i) => `${i.number}@${i.updatedAt}`).join(','),
      checkedAt: iso,
    };
    const prev = prevWatch[repo];
    const reasons = [];
    const newToWatch = !firstWatch && !prev;
    if (!firstWatch) {
      if (!prev) reasons.push('新加入 watchlist');
      else {
        if (prev.pushedAt !== cur.pushedAt) reasons.push('有新 push');
        if (prev.issueSig !== cur.issueSig) reasons.push('issue/PR 有新活动');
        if (!!prev.archived !== cur.archived) reasons.push(cur.archived ? '仓库已归档' : '仓库取消归档');
        const dIssues = cur.openIssues - (prev.openIssues ?? cur.openIssues);
        if (dIssues !== 0) reasons.push(`open issues ${dIssues > 0 ? '+' : ''}${dIssues}`);
        const dStars = cur.stars - (prev.stars ?? cur.stars);
        if (Math.abs(dStars) >= STAR_DELTA_ALERT) reasons.push(`stars ${dStars > 0 ? '+' : ''}${dStars}`);
      }
    }
    const changed = reasons.length > 0;
    watchSeen[repo] = cur;
    watchOut.push({
      repo, why: w.why || '',
      stars: cur.stars, openIssues: cur.openIssues, pushedAt: cur.pushedAt, archived: cur.archived,
      changed, newToWatch, reason: reasons.join('；'),
      recentIssues: (firstWatch || changed) ? recentIssues : [],
    });
  }
  if (!firstWatch || watchOk > 0) nextBaselines.watch = { checkedAt: iso, seen: watchSeen };

  // Queue real maintenance work on OTHER people's repositories, not only our own inbox.
  // `watchOut` intentionally keeps recentIssues only when changed for report size; use the raw snapshot.
  const thirdPartyOpportunities = selectThirdPartyOpportunities({
    cfg,
    watchlist: (watchlist || []).filter((w) => w && w.info && !w.error).map((w) => ({ ...w, recent: (w.recent || []).map(normalizeRepoIssue) })),
    handledMap,
    now,
  });

  const gmailNew = gRows.filter((r) => r.isNew).length;
  const counts = {
    notifications: notifItems.length,
    notificationsNew: notifItems.filter((n) => n.isNew).length,
    ownOpen: ownShown.length,
    ownOpenNew: ownItems.filter((n) => n.isNew).length,
    mentions: mentionItems.length,
    mentionsNew: mentionItems.filter((n) => n.isNew).length,
    gmailRows: gRows.length,
    gmailNew,
    gmailCandidates: gRows.filter((r) => r.candidate).length,
    watchTotal: (watchlist || []).length,
    watchChanged: watchOut.filter((w) => w.changed).length,
    watchNewAdded: watchOut.filter((w) => w.newToWatch).length,
    watchActuallyChanged: watchOut.filter((w) => w.changed && !w.newToWatch).length,
    discovered: (discovery.found || []).length,
    discoveryRan: !!discovery.ran,
    thirdPartyOpportunities: thirdPartyOpportunities.length,
  };
  const actionsToday = actionUsage(state, {
    date: dateOnlyShanghai(now), limit: resolveDailyActionLimit(cfg.maxExternalActionsPerDay),
    reserveThirdParty: cfg.thirdPartyReservePerDay,
    maxCommunityActionsPerWeek: cfg.maxCommunityActionsPerWeek,
    thirdPartyPerRepoPerWeek: cfg.thirdPartyPerRepoPerWeek,
  });
  const data = {
    date: dateOnlyShanghai(now),
    generatedAt: iso,
    baseline: baselineRun,
    notifications: notifItems,
    ownOpen: ownShown,
    mentions: mentionItems,
    gmail: gmailOut,
    watchlist: watchOut,
    thirdPartyOpportunities,
    thirdPartySuppressed: Object.entries(normalizeThirdPartySuppressed(cfg.thirdPartySuppressed)).map(([key, reason]) => ({ key, reason })),
    discovery: { ran: !!discovery.ran, found: discovery.found || [] },
    actionsToday,
    errors: outErrors,
  };
  return { data, nextBaselines, counts, baseline: baselineRun, gmailRows: gRows };
}

// ---------------- collection (network) ----------------

/** Explicit stars sort avoids GitHub's default best-match ordering hiding high-star repos. */
export function buildSearchRepoArgs({ query, minStars = 0, pushedSince = null, limit = 25 }) {
  const args = ['search', 'repos'];
  const q = String(query || '').trim();
  if (!q) throw new Error('empty discovery query');
  if (/^--[a-z-]+=/.test(q)) args.push(q); else args.push(q);
  const quals = [];
  if (minStars > 0) quals.push(`stars:>=${minStars}`);
  if (pushedSince) quals.push(`pushed:>=${pushedSince}`);
  if (quals.length) args.push(quals.join(' '));
  args.push('--sort', 'stars', '--order', 'desc', '--limit', String(limit), '--json', 'fullName,stargazersCount,updatedAt,pushedAt,openIssuesCount,url,isArchived,isFork,description');
  return args;
}

export function searchRepoQuery({ query, minStars = 0, pushedSince = null, limit = 25 }) {
  const args = buildSearchRepoArgs({ query, minStars, pushedSince, limit });
  return github.ghJson(args);
}

/** DSH-specific queries feed the dedicated bucket so general DeepSeek queries cannot crowd them out. */
export function queryBucket(query) {
  const q = String(query || '').toLowerCase();
  return /(^|[^a-z0-9])dsh([^a-z0-9]|$)|deepseek[\s-]?harness|topic=dsh/i.test(q) ? 'dsh' : 'general';
}

/** Select up to maxDiscovered: at least dshQuota seats for DSH candidates, remainder for general DeepSeek. */
export function selectDiscoveryCandidates({ candidates = [], maxDiscovered = 20, dshQuota } = {}) {
  const max = Math.max(0, Number(maxDiscovered) || 0);
  const quota = Math.min(max, Math.max(0, dshQuota === undefined ? Math.ceil(max / 2) : Number(dshQuota) || 0));
  const sorted = [...candidates].sort((a, b) =>
    (b.stargazersCount || 0) - (a.stargazersCount || 0)
    || String(b.pushedAt || '').localeCompare(String(a.pushedAt || ''))
    || String(a.fullName || '').localeCompare(String(b.fullName || '')));
  const dsh = sorted.filter((c) => c.bucket === 'dsh');
  const general = sorted.filter((c) => c.bucket !== 'dsh');
  const picked = [];
  const used = new Set();
  const add = (items, limit) => {
    let n = limit;
    for (const it of items) {
      if (n <= 0 || picked.length >= max) break;
      const k = String(it.fullName || '').toLowerCase();
      if (!k || used.has(k)) continue;
      picked.push(it);
      used.add(k);
      n--;
    }
  };
  add(dsh, quota);
  add(general, max - picked.length);
  // If the general bucket is short, use remaining seats for extra DSH candidates.
  if (picked.length < max) add(dsh, max - picked.length);
  return picked;
}

export async function discoverRepositories({ cfg, state, now = new Date(), log = () => {} }) {
  const days = cfg.discoveryPushedWithinDays || 120;
  const pushedSince = new Date(now.getTime() - days * 86400000).toISOString().slice(0, 10);
  const seen = { ...(state.discovery?.seen || {}) };
  const watched = new Set(loadWatchlist().map((w) => w.repo.toLowerCase()));
  const ownerLower = String(cfg.owner || '').toLowerCase();
  const dedup = new Map();
  const errors = [];
  const perQueryKeep = Math.max(1, Number(cfg.discoveryPerQueryKeep) || 5);
  for (const entry of cfg.discoveryQueries || []) {
    const q = typeof entry === 'string' ? { query: entry, minStars: 0 } : entry;
    try {
      const list = searchRepoQuery({ query: q.query, minStars: q.minStars || 0, pushedSince: q.pushedSince === null ? null : pushedSince, limit: q.limit || cfg.discoveryLimitPerQuery || 50 });
      const bucket = queryBucket(q.query);
      let keptForQuery = 0;
      for (const r of list || []) {
        if (keptForQuery >= perQueryKeep) break;
        if (!r?.fullName) continue;
        if (r.isArchived || r.isFork) continue;
        const lower = r.fullName.toLowerCase();
        if (lower.split('/')[0] === ownerLower) continue;
        if (watched.has(lower)) continue;
        if (seen[lower]) continue;
        // Topic/keyword search is noisy; keep only repos that name DeepSeek/DSH themselves.
        if (!isRelevantRepo(r)) continue;
        if (dedup.has(lower)) {
          const existing = dedup.get(lower);
          if (bucket === 'dsh' && existing.bucket !== 'dsh') {
            existing.bucket = 'dsh';
            existing.sourceQuery = q.query;
          }
          continue;
        }
        dedup.set(lower, {
          fullName: r.fullName, stargazersCount: r.stargazersCount || 0, updatedAt: r.updatedAt || '',
          pushedAt: r.pushedAt || '', openIssuesCount: r.openIssuesCount ?? 0, url: r.url || `https://github.com/${r.fullName}`, description: r.description || '',
          bucket, sourceQuery: q.query,
        });
        keptForQuery++;
      }
    } catch (e) {
      errors.push(`discovery 「${q.query}」: ${e.message}`);
    }
  }
  const all = [...dedup.values()];
  const allDsh = all.filter((c) => c.bucket === 'dsh').length;
  const found = selectDiscoveryCandidates({ candidates: all, maxDiscovered: cfg.maxDiscovered || 12, dshQuota: cfg.discoveryDshQuota });
  for (const f of found) seen[f.fullName.toLowerCase()] = now.toISOString();
  const foundDsh = found.filter((c) => c.bucket === 'dsh').length;
  log(`discovery: ${all.length} unseen candidates (${allDsh} dsh / ${all.length - allDsh} general), ${found.length} kept (${foundDsh} dsh / ${found.length - foundDsh} general)`);
  const nextDiscovery = { at: now.toISOString(), nextCheckAt: new Date(now.getTime() + (cfg.discoveryEveryDays || 7) * 86400000).toISOString(), seen: pruneSeen(seen, 3000), lastFound: found };
  return { discovery: { ran: true, found }, nextDiscovery, errors };
}

export function discoveryDue(state, cfg, now = new Date()) {
  if (!state.discovery) return true;
  const days = cfg.discoveryEveryDays || 7;
  const last = Date.parse(state.discovery.at || 0);
  if (!Number.isFinite(last)) return true;
  return now.getTime() - last >= days * 86400000;
}

export async function collect(opts = {}) {
  const now = opts.now || new Date();
  const cfg = opts.config || loadConfig();
  const watchDefs = opts.watchlist || loadWatchlist();
  const state = opts.state || loadState();
  const log = opts.log || (() => {});
  const errors = [];
  let notifications = []; let ownOpen = []; let mentions = [];
  if (!opts.skipGithub) {
    try { notifications = github.getNotifications() || []; } catch (e) { errors.push(`GitHub notifications: ${e.message}`); }
    try { ownOpen = github.getOwnOpen(cfg.owner, Math.max(cfg.maxOwnItems || 25, 40)) || []; } catch (e) { errors.push(`GitHub own issues: ${e.message}`); }
    try { mentions = github.getMentions(cfg.owner, 40) || []; } catch (e) { errors.push(`GitHub mentions: ${e.message}`); }
  }

  let gmail = { ok: false, rows: [], error: 'skipped' };
  if (!opts.skipGmail) {
    try {
      log('gmail: scanning inbox via WebBridge…');
      const rows = await gmailLib.scanGmail({ maxRows: cfg.maxGmailRows || 50 });
      gmail = { ok: true, rows };
      log(`gmail: ${rows.length} rows`);
    } catch (e) {
      gmail = { ok: false, rows: [], error: e.message };
      log(`gmail: failed — ${e.message}`);
    }
  }

  const watchlist = [];
  if (!opts.skipWatchlist) {
    const scanLimit = Math.max(4, Number(cfg.thirdPartyIssueScanLimit) || 12);
    for (const w of watchDefs) {
      if (w.disabled) continue;
      try {
        const info = github.getRepo(w.repo);
        // Read a little further than the visible highlights to find unassigned maintenance work.
        const recent = github.getRepoIssues(w.repo, scanLimit) || [];
        watchlist.push({ repo: w.repo, why: w.why || '', info, recent });
      } catch (e) {
        watchlist.push({ repo: w.repo, why: w.why || '', error: e.message });
      }
    }
  }

  // Discovery runs before classify so fresh candidates appear in the same report.
  let discovery = { ran: false, found: [] };
  let nextDiscovery = state.discovery || null;
  if (!opts.skipDiscovery && (opts.forceDiscovery || discoveryDue(state, cfg, now))) {
    try {
      const d = await discoverRepositories({ cfg, state, now, log });
      discovery = d.discovery; nextDiscovery = d.nextDiscovery; errors.push(...d.errors);
    } catch (e) { errors.push(`discovery: ${e.message}`); }
  }

  const res = classify({ cfg, state, now, notifications, ownOpen, mentions, gmail, watchlist, discovery, errors });
  const data = res.data;
  data.generatedAt = now.toISOString();

  mkdirSync(PATHS.reportsDir, { recursive: true });
  mkdirSync(PATHS.stateDir, { recursive: true });
  const reportPath = path.join(PATHS.reportsDir, `${data.date}.md`);
  writeFileSync(reportPath, renderReport(data) + '\n', 'utf8');

  state.baselines = res.nextBaselines;
  state.discovery = nextDiscovery;
  if (gmail.ok) {
    state.lastGmail = { at: now.toISOString(), rows: res.gmailRows.map((r) => ({ key: r.key, email: r.email, name: r.name, subject: r.subject, date: r.date, snippet: r.snippet, threadId: r.threadId })) };
  }
  state.initializedAt = state.initializedAt || now.toISOString();
  state.lastRunAt = now.toISOString();
  state.history = state.history || [];
  state.history.push({ date: data.date, runAt: now.toISOString(), baseline: res.baseline, counts: res.counts, report: `reports/${data.date}.md` });
  if (state.history.length > 400) state.history = state.history.slice(-400);
  saveState(state);
  return { data, state, reportPath, counts: res.counts, baseline: res.baseline };
}

// ---------------- handled markers / actions log ----------------

function appendActionLog(date, text) {
  mkdirSync(PATHS.reportsDir, { recursive: true });
  const p = path.join(PATHS.reportsDir, `${date}.actions.md`);
  if (!existsSync(p)) writeFileSync(p, `# 社区维护动作日志 · ${date}\n\n`, 'utf8');
  // fs.appendFileSync via dynamic import to keep top imports tidy
  return p;
}

export async function markHandled(key, note = 'done', { date = dateOnlyShanghai(new Date()), state, external, limit: limitOpt } = {}) {
  const k = String(key || '').trim();
  if (!k) throw new Error('mark 需要 key（见报告的 `gh:…` / `gm:…` 反引号项）');
  const st = state || loadState();
  const memo = truncate(note || 'done', 400);
  st.handled = st.handled || {};
  st.actions = st.actions || {};
  let isExternal;
  if (/^gh:notif:/i.test(k)) {
    if (external !== false) {
      throw new Error('gh:notif:* 仅用于登记通知已处理，请加 --non-external；对外动作请用对应 issue/PR 的 gh:own:* 或 gh:mention:* key');
    }
    isExternal = false;
  } else {
    isExternal = external === undefined ? !/^gm:/i.test(k) : !!external;
    if (!isExternal && /^gh:/i.test(k)) {
      throw new Error('gh: key 不能标记为 --non-external；只有 gm: 草稿、gh:notif:* 通知登记或非 gh 记录可不计入对外动作，对外动作请用对应 issue/PR 的 gh:own:* 或 gh:mention:* key');
    }
    if (isExternal && !ACTION_KEY_PATTERN.test(k)) {
      throw new Error('对外动作只接受 gh:own:<owner>/<repo>#<n>、gh:mention:<owner>/<repo>#<n> 或 gh:community:<owner>/<repo>#<n> 的 issue/PR key');
    }
  }
  const cfg = (() => {
    try { return loadConfig(); }
    catch { return {}; }
  })();
  const limit = resolveDailyActionLimit(limitOpt !== undefined ? limitOpt : cfg.maxExternalActionsPerDay);
  const reserveThirdParty = cfg.thirdPartyReservePerDay;
  const communityWeekLimit = resolveCommunityWeeklyLimit(cfg.maxCommunityActionsPerWeek);
  const perRepoWeekLimit = resolveThirdPartyPerRepoWeeklyLimit(cfg.thirdPartyPerRepoPerWeek);
  const threadId = threadIdOf(k);
  if (isExternal) {
    const dayEntries = Array.isArray(st.actions[date]) ? st.actions[date] : [];
    const dup = dayEntries.find((e) => e.threadId === threadId);
    if (dup) throw new Error(`同一线程今天已执行过对外动作（${dup.key}）；不重复处理`);
    const usage = actionUsage(st, { date, limit, reserveThirdParty, maxCommunityActionsPerWeek: communityWeekLimit, thirdPartyPerRepoPerWeek: perRepoWeekLimit });
    const kind = actionKindOf(k);
    if (kind === 'community') {
      if (communityWeekLimit <= 0) throw new Error('第三方社区主动维护已禁用（maxCommunityActionsPerWeek=0）');
      if (usage.communityWeekUsed >= communityWeekLimit) throw new Error(`本周第三方社区维护已达上限（${usage.communityWeekUsed}/${communityWeekLimit}，${usage.weekStart}~${usage.weekEnd}）；其余只观察或报告，下周再做`);
      const repo = actionRepoOf(k);
      const repoUsed = usage.communityRepoWeekUsed[repo] || 0;
      if (perRepoWeekLimit <= 0) throw new Error('第三方社区单仓维护已禁用（thirdPartyPerRepoPerWeek=0）');
      if (repoUsed >= perRepoWeekLimit) throw new Error(`同一第三方仓库本周已达维护上限（${repo} ${repoUsed}/${perRepoWeekLimit}，${usage.weekStart}~${usage.weekEnd}）；避免高频触达同一仓库`);
    }
    if (usage.used >= limit) throw new Error(`今日对外动作已达上限（${usage.used}/${limit}）；其余只观察或报告，明天再做`);
    if (kind !== 'community' && usage.used >= usage.ownResponseCap) {
      if (usage.reserveThirdParty > 0 && usage.used < limit) throw new Error(`今天剩余的 ${limit - usage.used} 个对外动作名额预留给第三方社区维护（reserve=${usage.reserveThirdParty}/日）；请先处理 §6 的第三方维护机会，不要用自有仓库回复占满额度`);
      throw new Error(`今日回复自有仓库/明确 @ 的动作已达上限（${usage.ownResponseUsed}/${usage.ownResponseCap}，总上限 ${limit}，含第三方预留 ${usage.reserveThirdParty}）；其余只观察或报告`);
    }
  }
  st.handled[k] = { note: memo, at: nowIso() };
  if (isExternal) {
    st.actions[date] = [...(Array.isArray(st.actions[date]) ? st.actions[date] : []), { key: k, threadId, at: nowIso(), note: memo }];
    st.actions = pruneActions(st.actions);
  }
  const usage = actionUsage(st, { date, limit, reserveThirdParty, maxCommunityActionsPerWeek: communityWeekLimit, thirdPartyPerRepoPerWeek: perRepoWeekLimit });
  if (state) return { ...st.handled[k], action: 'marked', external: isExternal, usage }; // in-memory only (tests)
  saveState(st);
  const logPath = appendActionLog(date, '');
  appendFileSync(logPath, `- ${localTimeShanghai(new Date())} \`${k}\` — ${memo}\n`, 'utf8');
  return { ...st.handled[k], logPath, action: 'marked', external: isExternal, usage };
}

export function unmarkHandled(key, { state } = {}) {
  const st = state || loadState();
  const k = String(key || '').trim();
  let released = 0;
  for (const d of Object.keys(st.actions || {})) {
    const before = Array.isArray(st.actions[d]) ? st.actions[d].length : 0;
    st.actions[d] = (st.actions[d] || []).filter((e) => e.key !== k);
    released += before - st.actions[d].length;
  }
  const had = !!(st.handled && st.handled[k]);
  if (had) delete st.handled[k];
  if (had || released) {
    if (!state) saveState(st);
    return { action: had ? 'unmarked' : 'released', key: k, released };
  }
  return { action: 'not-found', key: k };
}

export function statusSummary(state = loadState()) {
  const last = state.history?.[state.history.length - 1] || null;
  const cfg = (() => { try { return loadConfig(); } catch { return {}; } })();
  return {
    initializedAt: state.initializedAt,
    lastRunAt: state.lastRunAt,
    lastRun: last,
    handledCount: Object.keys(state.handled || {}).length,
    actionsToday: actionUsage(state, {
      limit: resolveDailyActionLimit(cfg.maxExternalActionsPerDay), reserveThirdParty: cfg.thirdPartyReservePerDay,
      maxCommunityActionsPerWeek: cfg.maxCommunityActionsPerWeek, thirdPartyPerRepoPerWeek: cfg.thirdPartyPerRepoPerWeek,
    }),
    discovery: state.discovery ? { at: state.discovery.at, nextCheckAt: state.discovery.nextCheckAt, seen: Object.keys(state.discovery.seen || {}).length } : null,
    gmailCachedRows: state.lastGmail?.rows?.length || 0,
    report: last ? path.join(PATHS.root, last.report) : null,
  };
}

export async function gmailRead(key, { state = loadState(), outFile } = {}) {
  const k = String(key || '').trim();
  const row = (state.lastGmail?.rows || []).find((r) => r.key === k);
  if (!row) {
    const keys = (state.lastGmail?.rows || []).slice(0, 12).map((r) => `${r.key} ${r.name || r.email} — ${truncate(r.subject, 40)}`);
    throw new Error(`找不到 ${k}。上次 collect 缓存的邮件有 ${state.lastGmail?.rows?.length || 0} 封；先看报告里的 gm: key。` + (keys.length ? `\n最近若干：\n${keys.join('\n')}` : ''));
  }
  const dest = outFile || path.join(PATHS.draftsDir, 'gmail', `${dateOnlyShanghai()}_${k.replace(/[^a-z0-9]/gi, '')}.txt`);
  const r = await gmailLib.readGmailRow(row, { outFile: dest, maxChars: 12000 });
  return { ...r, key: k, outFile: dest };
}

// ---------------- CLI ----------------

function printHelp() {
  console.log([
    'dsh-community-steward — 每日开源社区值守工具',
    '',
    '用法：',
    '  node steward.mjs collect [--force-discovery] [--no-gmail] [--title 备注]  采集并生成 reports/<date>.md',
    '  node steward.mjs mark <key> "<一句话结果>" [--non-external]             对外动作 gh:own/mention/community（≤日上限、同线程 1 次；第三方预留名额）；--non-external 仅限非 gh',
    '  node steward.mjs unmark <key>                                            取消已处理标记并释放当日动作账本',
    '  node steward.mjs gmail-read <gm:key>                                     用真实浏览器打开该会话并取正文/链接',
    '  node steward.mjs status [--json]                                         查看上次采集与已处理计数',
    '  node steward.mjs discover                                                立即刷新一次生态发现',
  ].join('\n'));
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0] || 'help';
  const rest = argv.slice(1);
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') { printHelp(); return; }
  if (cmd === 'collect') {
    const forceDiscovery = rest.includes('--force-discovery');
    const skipGmail = rest.includes('--no-gmail');
    const skipDiscovery = rest.includes('--no-discovery');
    const ti = rest.indexOf('--title');
    const title = ti >= 0 ? rest[ti + 1] : null;
    const r = await withStateLock(() => collect({ forceDiscovery, skipGmail, skipDiscovery, log: (m) => console.log(`[steward] ${m}`) }));
    if (title) {
      const p = r.reportPath;
      const cur = readFileSync(p, 'utf8');
      if (!cur.includes('值班备注')) writeFileSync(p, cur.replace('\n\n## 概览', `\n> 值班备注：${String(title).replace(/[\r\n]+/g, ' ').slice(0, 200)}\n\n## 概览`), 'utf8');
    }
    console.log(`[steward] report written: ${r.reportPath}`);
    console.log(`[steward] ${JSON.stringify({ baseline: r.baseline, ...r.counts })}`);
    console.log('');
    console.log(readFileSync(r.reportPath, 'utf8').trimEnd());
    return;
  }
  if (cmd === 'mark') {
    const [key, ...noteParts] = rest;
    const nonExternal = noteParts.includes('--non-external');
    const note = noteParts.filter((x) => x !== '--non-external').join(' ') || 'done';
    const r = await withStateLock(() => markHandled(key, note, { external: nonExternal ? false : undefined }));
    if (r.external) console.log(`[steward] marked ${key}: ${r.note} (今日对外动作 ${r.usage.used}/${r.usage.limit}，剩余 ${r.usage.remaining}；第三方 ${r.usage.byKind.community}、预留未用 ${r.usage.reserveUnspent}（仅为上限余量，非指标）；本周第三方 ${r.usage.communityWeekUsed}/${r.usage.communityWeekLimit}；log: ${r.logPath})`);
    else console.log(`[steward] marked ${key}: ${r.note} (非对外动作记录，不计入每日上限; log: ${r.logPath})`);
    return;
  }
  if (cmd === 'unmark') { console.log(`[steward] ${JSON.stringify(await withStateLock(async () => unmarkHandled(rest[0])))}`); return; }
  if (cmd === 'gmail-read') {
    const r = await gmailRead(rest[0]);
    console.log(`[steward] opened: ${r.url || '(url unknown)'}`);
    console.log(`[steward] body saved: ${r.outFile}`);
    if (r.wasUnread) console.log(`[steward] 原为未读；已尝试标回未读: ${r.restoredUnread ? '成功' : '未确认（请手动标回未读并汇报）'}`);
    console.log('');
    console.log(r.text);
    return;
  }
  if (cmd === 'status') {
    const s = statusSummary();
    console.log(rest.includes('--json') ? JSON.stringify(s, null, 2) : JSON.stringify(s, null, 2));
    return;
  }
  if (cmd === 'discover') {
    const d = await withStateLock(async () => {
      const now = new Date(); const cfg = loadConfig(); const state = loadState();
      const result = await discoverRepositories({ cfg, state, now, log: (m) => console.log(`[steward] ${m}`) });
      state.discovery = result.nextDiscovery;
      // Keep discovery timestamp/history without touching other baselines.
      saveState(state);
      return result;
    });
    console.log(JSON.stringify(d.discovery.found, null, 2));
    for (const e of d.errors) console.error(`[steward] ${e}`);
    return;
  }
  console.error(`未知命令：${cmd}\n`); printHelp(); process.exitCode = 2;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((e) => { console.error(`[steward] ERROR: ${e.message}`); process.exitCode = 1; });
}
