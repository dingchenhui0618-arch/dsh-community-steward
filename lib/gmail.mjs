import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { GMAIL_INBOX_URL, sha } from './util.mjs';

const BRIDGE_URL = process.env.KIMI_WEBBRIDGE_URL || 'http://127.0.0.1:10086/command';
const BRIDGE_EXE = process.env.KIMI_WEBBRIDGE_EXE || 'D:\\Kimi\\resources\\resources\\kimi-webbridge.exe';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(body, timeoutMs = 45000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(BRIDGE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: ac.signal
    });
    const j = await res.json().catch(() => null);
    if (!j) throw new Error(`WebBridge HTTP ${res.status} (not JSON)`);
    if (!j.ok) throw new Error(`${j.error?.code || 'error'}: ${j.error?.message || 'unknown'}`);
    return j.data;
  } finally {
    clearTimeout(timer);
  }
}

export async function ensureBridge() {
  try {
    await post({ action: 'list_tabs', args: {}, session: 'steward-health' }, 15000);
    return;
  } catch (e) {
    if (process.env.STEWARD_NO_BRIDGE_START) throw e;
    if (process.env.STEWARD_ALLOW_BRIDGE_START !== '1') {
      throw new Error(`${e.message}（默认不自动启动共享 WebBridge；确需启动需主人明确授权、避开发布窗口、不动他人标签，并设 STEWARD_ALLOW_BRIDGE_START=1）`);
    }
    if (!existsSync(BRIDGE_EXE)) throw new Error(`WebBridge 没在运行，且找不到 ${BRIDGE_EXE}`);
    const r = spawnSync(BRIDGE_EXE, ['start'], { encoding: 'utf8', timeout: 30000, windowsHide: true });
    for (let i = 0; i < 15; i++) {
      await sleep(1500);
      try {
        await post({ action: 'list_tabs', args: {}, session: 'steward-health' }, 15000);
        return;
      } catch { /* keep waiting for extension reconnect */ }
    }
    throw new Error(`WebBridge 启动后仍不可用 (start exit ${r.status}): ${String(r.stderr || '').slice(0, 200)}`);
  }
}

export async function wb(action, args, session, timeoutMs = 45000) {
  return post({ action, args, session }, timeoutMs);
}

export async function wbValue(session, code, timeoutMs = 45000) {
  const d = await wb('evaluate', { code }, session, timeoutMs);
  return d && Object.prototype.hasOwnProperty.call(d, 'value') ? d.value : d;
}

// Runs inside the logged-in Gmail tab. Keep it free of regex escapes / backticks.
export const EXTRACT_ROWS = `(function () {
  var rows = Array.prototype.slice.call(document.querySelectorAll('tr.zA'));
  return rows.map(function (r, index) {
    var threadId = '', msgId = '';
    var js = r.getAttribute('jslog') || '';
    js.split(';').forEach(function (part) {
      part = part.trim();
      var c = part.indexOf(':');
      if (c <= 0) return;
      var head = part.slice(0, c);
      if (!/^[0-9]+$/.test(head)) return;
      var tail = part.slice(c + 1);
      if (tail.length < 16) return;
      try {
        var decoded = atob(tail);
        var pick = function (tag) {
          var i = decoded.indexOf(tag);
          if (i < 0) return '';
          var s = '';
          for (var k = i + tag.length; k < decoded.length; k++) {
            var ch = decoded.charAt(k);
            if (ch >= '0' && ch <= '9') s += ch; else break;
          }
          return s;
        };
        if (!threadId) threadId = pick('thread-f:');
        if (!msgId) msgId = pick('msg-f:');
      } catch (e) {}
    });
    var emailEl = r.querySelector('[email]');
    var dateEl = r.querySelector('td.xW span');
    var subjEl = r.querySelector('.bog');
    var snippetEl = r.querySelector('.y2');
    var nameEl = r.querySelector('.yW');
    return {
      index: index,
      threadId: threadId,
      msgId: msgId,
      email: emailEl ? (emailEl.getAttribute('email') || '') : '',
      name: nameEl ? (nameEl.textContent || '').trim() : '',
      subject: subjEl ? (subjEl.textContent || '').trim() : '',
      snippet: snippetEl ? (snippetEl.textContent || '').trim() : '',
      date: dateEl ? (dateEl.getAttribute('title') || dateEl.textContent || '').trim() : '',
      unread: r.classList.contains('zE')
    };
  });
})()`;

async function waitForRows(session, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  let last = [];
  let lastErr = null;
  while (Date.now() < deadline) {
    await sleep(1300);
    try {
      const v = await wbValue(session, EXTRACT_ROWS, 20000);
      if (Array.isArray(v)) { last = v; if (v.length > 0 && v.some((x) => x.subject)) return v; }
    } catch (e) { lastErr = e; }
  }
  if (last.length) return last;
  throw new Error('Gmail 收件箱在限定时间内没有渲染出行' + (lastErr ? '：' + lastErr.message : ''));
}

/** Read the visible inbox rows. Opens a temporary tab in a private WebBridge session and closes it afterwards. */
export async function scanGmail({ maxRows = 50 } = {}) {
  await ensureBridge();
  const session = 'steward-scan-' + Date.now();
  try {
    await wb('navigate', { url: GMAIL_INBOX_URL, newTab: true }, session, 45000);
    const rows = await waitForRows(session);
    return rows.slice(0, maxRows);
  } finally {
    try { await wb('close_session', {}, session, 15000); } catch { /* tab cleanup is best effort */ }
  }
}

/** Open one conversation in a temporary tab, return its readable text (and optionally write it to outFile). */
export async function readGmailRow(row, { outFile, maxChars = 9000 } = {}) {
  await ensureBridge();
  const session = 'steward-read-' + Date.now();
  const target = { email: row.email, subject: row.subject, date: row.date };
  const clickCode = `(function () {
    var target = ${JSON.stringify(target)};
    var rows = Array.prototype.slice.call(document.querySelectorAll('tr.zA'));
    var find = function (r) {
      var emailEl = r.querySelector('[email]');
      var dateEl = r.querySelector('td.xW span');
      var subjEl = r.querySelector('.bog');
      return emailEl && subjEl && dateEl &&
        (emailEl.getAttribute('email') || '') === target.email &&
        (subjEl.textContent || '').trim() === target.subject &&
        (dateEl.getAttribute('title') || dateEl.textContent || '').trim() === target.date;
    };
    var row = rows.filter(find)[0];
    if (!row) return { clicked: false, rows: rows.length };
    var wasUnread = row.classList.contains('zE');
    row.click();
    return { clicked: true, rows: rows.length, wasUnread: wasUnread };
  })()`;
  // Gmail marks a clicked unread row as read; best-effort restore using its own toolbar button.
  const unreadCode = `(function () {
    var words = ['Mark as unread', '标为未读', '标记为未读'];
    var btns = Array.prototype.slice.call(document.querySelectorAll('button, [role="button"]'));
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      var label = (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('data-tooltip') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + (b.textContent || '');
      for (var j = 0; j < words.length; j++) {
        if (label.indexOf(words[j]) >= 0) {
          b.click();
          return { restored: true, label: words[j] };
        }
      }
    }
    return { restored: false };
  })()`;
  // Verify the restore by re-reading the row's unread class back in the inbox.
  const verifyUnreadCode = `(function () {
    var target = ${JSON.stringify(target)};
    var rows = Array.prototype.slice.call(document.querySelectorAll('tr.zA'));
    var find = function (r) {
      var emailEl = r.querySelector('[email]');
      var dateEl = r.querySelector('td.xW span');
      var subjEl = r.querySelector('.bog');
      return emailEl && subjEl && dateEl &&
        (emailEl.getAttribute('email') || '') === target.email &&
        (subjEl.textContent || '').trim() === target.subject &&
        (dateEl.getAttribute('title') || dateEl.textContent || '').trim() === target.date;
    };
    var row = rows.filter(find)[0];
    return row ? { found: true, unread: row.classList.contains('zE') } : { found: false, unread: false };
  })()`;
  try {
    await wb('navigate', { url: GMAIL_INBOX_URL, newTab: true }, session, 45000);
    const rows = await waitForRows(session);
    // The target may be matched against the freshly loaded list, not the stale index.
    const clickRes = await wbValue(session, clickCode, 20000);
    if (!clickRes || !clickRes.clicked) {
      throw new Error('在收件箱当前列表里没找到该邮件（可能已归档或被新邮件挤出首屏）');
    }
    let text = '';
    let url = '';
    for (let i = 0; i < 12; i++) {
      await sleep(1200);
      const v = await wbValue(session, "(function () { var main = document.querySelector('div[role=\"main\"]'); return { url: location.href, text: main ? (main.innerText || '') : '' }; })()", 20000);
      if (v && v.text && v.text.length > 80) { text = v.text; url = v.url; if (text.indexOf('Reply') >= 0 || i >= 4) break; }
    }
    if (!text) throw new Error('打开会话后没读到正文');
    const result = {
      ok: true, key: row.key || '', from: row.email, subject: row.subject, url,
      text: text.slice(0, maxChars), rowCount: rows.length,
      wasUnread: !!clickRes.wasUnread, restoredUnread: null,
    };
    if (clickRes.wasUnread) {
      let verified = false;
      try {
        const u = await wbValue(session, unreadCode, 15000);
        if (u && u.restored) {
          await sleep(800);
          await wb('navigate', { url: GMAIL_INBOX_URL }, session, 45000);
          await sleep(600);
          await waitForRows(session);
          const v = await wbValue(session, verifyUnreadCode, 15000);
          verified = !!(v && v.found && v.unread);
        }
      } catch { verified = false; }
      result.restoredUnread = verified;
    }
    if (outFile) {
      const { writeFileSync, mkdirSync } = await import('node:fs');
      const { dirname } = await import('node:path');
      mkdirSync(dirname(outFile), { recursive: true });
      writeFileSync(outFile, text.slice(0, maxChars), 'utf8');
      result.outFile = outFile;
    }
    return result;
  } finally {
    try { await wb('close_session', {}, session, 15000); } catch { /* ignore */ }
  }
}

export function rowIdentity(row) { return sha(`${row.email}|${row.subject}|${row.date}`, 10); }
