import { createHash } from 'node:crypto';

export function nowIso() { return new Date().toISOString(); }

export function sha(s, len = 12) {
  return createHash('sha1').update(String(s)).digest('hex').slice(0, len);
}

export function parseLooseDate(s) {
  if (!s) return null;
  const cleaned = String(s).replace(/\u202f|\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  const t = Date.parse(cleaned);
  return Number.isFinite(t) ? new Date(t) : null;
}

export const GMAIL_INBOX_URL = 'https://mail.google.com/mail/u/0/#inbox';

// Notifications / marketing senders that never need a personal reply.
const BULK_SENDER = /no-?reply|do-?not-?reply|notifications?@|notification@|^system@|^wake@|^automated@|newsletter|mailer-daemon|automated@|@(?:[a-z0-9-]+\.)*(?:redditmail\.com|tiktok\.com|tiktokv\.com|qianwenai\.com|accounts\.google\.com|google\.com|youtube\.com|github\.com|linkedin\.com|facebookmail\.com|twitter\.com|x\.com|substack\.com|medium\.com|mailchimp\.com|sendgrid\.net|pachat\.ai)$|@(?:[a-z0-9-]+\.)*(?:notice|notify|updates|newsletter|marketing)\./i;

export function isBulkSender(email, name = '', extraPatterns = []) {
  const e = String(email || '').trim();
  const n = String(name || '').trim();
  if (BULK_SENDER.test(e)) return true;
  for (const p of extraPatterns || []) {
    try {
      const re = new RegExp(p, 'i');
      if (re.test(e) || re.test(n)) return true;
    } catch { /* ignore malformed pattern */ }
  }
  return false;
}

export const DEFAULT_HINT = /deepseek|dsh\b|harness|plugin|插件|开源|open[ -]?source|github|pull request|\bPR\b|issue|合作|邀请|共建|投稿|采访|podcast|review|评审|模型|agent|论文|sponsor|赞助|社区|community|maintain|维护|bug|报错|咨询|联系/i;

// Marketing, security reports and transactional mail often contain community keywords.
// Only subject + snippet are inspected; these phrases are boilerplate, not a human reply.
const AUTO_TEXT = /请勿直接回复|请勿回复|无需回复|不要回复|系统自动发出|自动发送|此邮件.{0,12}自动生成|退订|取消订阅|unsubscribe|do not reply|do not respond|please do not reply|this (?:email|message) (?:was|is) (?:sent|generated) automatically|automated (?:message|email|notification)|you are receiving this (?:email|message) because|manage (?:your )?(?:preferences|subscription)|view (?:this email )?in (?:your )?browser/i;

/** Decide whether an inbox row looks like a person expecting a reply. */
export function replyCandidate(row, opts = {}) {
  const bulkPatterns = opts.bulkPatterns || [];
  if (isBulkSender(row.email, row.name, bulkPatterns)) return { candidate: false, reason: 'bulk-notification' };
  const corpus = `${row.subject || ''} ${row.snippet || ''}`;
  if (AUTO_TEXT.test(corpus)) return { candidate: false, reason: 'automated-content' };
  let re = DEFAULT_HINT;
  if (opts.hintPattern) {
    try { re = new RegExp(opts.hintPattern, 'i'); } catch { re = DEFAULT_HINT; }
  }
  const m = corpus.match(re);
  if (m) return { candidate: true, reason: `keyword:${m[0]}` };
  if (/^(re|回复|答复)\s*[:：]/i.test(row.subject || '')) return { candidate: true, reason: 'reply-thread' };
  return { candidate: false, reason: 'no-keyword' };
}

export function gmailRowKey(row) {
  return 'gm:' + sha(`${row.email}|${row.subject}|${row.date}`, 10);
}

/** Keep discovery on any DeepSeek-related or DSH project; topic tags alone are easy to spam. */
export function isRelevantRepo(r) {
  const text = `${r?.fullName || r?.full_name || ''} ${r?.description || ''}`.toLowerCase();
  return /deepseek|deep[ -]seek|深度求索|(^|[^a-z0-9])dsh([^a-z0-9]|$)/.test(text);
}

/** Coerce gh JSON arrays defensively. */
export function asArray(v) { return Array.isArray(v) ? v : []; }

export function truncate(s, n = 160) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

export function dateOnlyShanghai(d = new Date()) {
  // en-CA yields YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

export function localTimeShanghai(d = new Date()) {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(d);
}
