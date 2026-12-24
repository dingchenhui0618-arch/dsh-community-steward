import { localTimeShanghai, truncate } from './util.mjs';

function stars(n) {
  if (typeof n !== 'number') return '?';
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(n);
}

function line(list, text) { list.push(text); }

export function renderReport(data) {
  const L = [];
  const gmail = data.gmail || { ok: false, rows: [] };
  const rows = gmail.rows || [];
  const newRows = rows.filter((r) => r.isNew);
  const candidates = rows.filter((r) => r.candidate);
  const notifications = data.notifications || [];
  const ownOpen = data.ownOpen || [];
  const mentions = data.mentions || [];
  const watchlist = data.watchlist || [];
  const changedWl = watchlist.filter((w) => w.changed);
  const actualChangedWl = changedWl.filter((w) => !w.newToWatch);
  const newAddedWl = watchlist.filter((w) => w.newToWatch);
  const discovery = data.discovery || { ran: false, found: [] };
  const discovered = discovery.found || [];
  const discoveredDsh = discovered.filter((f) => f.bucket === 'dsh').length;
  const thirdParty = data.thirdPartyOpportunities || [];
  const thirdPartySuppressed = data.thirdPartySuppressed || [];
  const actionsToday = data.actionsToday || { used: 0, limit: 2, remaining: 2, byKind: {}, reserveThirdParty: 0, reserveUnspent: 0, ownResponseCap: 2, communityWeekUsed: 0, communityWeekLimit: 3, thirdPartyPerRepoWeekLimit: 1 };

  line(L, `# DeepSeek 开源社区维护巡检 · ${data.date}（Asia/Shanghai）`);
  line(L, '');
  line(L, `> 生成于 ${localTimeShanghai(new Date(data.generatedAt))}${data.baseline ? ' · **首次基线运行**：只登记现状，不自动对外动作' : ''}`);
  line(L, '');
  line(L, '## 概览');
  line(L, '');
  line(L, '| 项目 | 数量 |');
  line(L, '|---|---:|');
  line(L, `| GitHub 新通知 | ${notifications.length} |`);
  line(L, `| 自有仓库开放 issue / PR | ${ownOpen.length} |`);
  line(L, `| 跨仓库涉及我 | ${mentions.length} |`);
  line(L, `| Gmail 新识别 | ${newRows.length} / 首屏 ${rows.length} |`);
  line(L, `| Gmail 回复候选 | ${candidates.length} |`);
  line(L, `| watchlist 实际变化 | ${actualChangedWl.length} / ${watchlist.length} |`);
  line(L, `| watchlist 新加入监测 | ${newAddedWl.length} |`);
  line(L, `| 第三方项目维护机会（待核实） | ${thirdParty.length} |`);
  line(L, `| 生态新发现候选 | ${discovery.ran ? `${discovered.length}（DSH 专属 ${discoveredDsh} / 通用 DeepSeek ${discovered.length - discoveredDsh}）` : '本次未刷新'} |`);
  line(L, `| 今日对外动作 | ${actionsToday.used}/${actionsToday.limit}（剩余 ${actionsToday.remaining}；第三方社区 ${actionsToday.byKind?.community || 0}；第三方预留未用 ${actionsToday.reserveUnspent ?? 0}，仅为上限余量非指标） |`);
  line(L, `| 本周第三方社区维护 | ${actionsToday.communityWeekUsed || 0}/${actionsToday.communityWeekLimit ?? 3}（${actionsToday.weekStart || '?'}~${actionsToday.weekEnd || '?'}；单仓每周上限 ${actionsToday.thirdPartyPerRepoWeekLimit ?? 1}） |`);
  if (data.baseline) line(L, '| 运行模式 | 基线（仅登记） |');
  line(L, '');
  if ((data.errors || []).length) {
    line(L, '### 采集告警');
    for (const e of data.errors) line(L, `- ⚠️ ${e}`);
    line(L, '');
  }

  line(L, '## 1. GitHub 通知');
  line(L, '');
  if (!notifications.length) line(L, '无。');
  for (const n of notifications) {
    const done = n.handled ? ` · 已处理：${n.handled}` : '';
    line(L, `- [ ] \`${n.key}\` [${n.type || '?'}] [${n.repo} — ${truncate(n.title, 90)}](${n.url}) · ${n.reason} · ${n.updatedAt}${n.unread ? ' · unread' : ''}${done}`);
  }
  line(L, '');

  line(L, '## 2. 自有仓库开放 issue / PR');
  line(L, '');
  if (!ownOpen.length) line(L, '无。');
  for (const o of ownOpen) {
    const done = o.handled ? ` · 已处理：${o.handled}` : '';
    line(L, `- [ ] \`${o.key}\` [${o.repo}#${o.number}](${o.url}) ${o.isPullRequest ? 'PR' : 'issue'} · 评论 ${o.commentsCount ?? '?'} · ${o.updatedAt}${done}`);
    line(L, `  - ${truncate(o.title, 120)}`);
  }
  line(L, '');

  line(L, '## 3. 跨仓库涉及我（@ / 作者 / 评论 / 指派）');
  line(L, '');
  if (!mentions.length) line(L, '无。');
  for (const m of mentions) {
    const done = m.handled ? ` · 已处理：${m.handled}` : '';
    line(L, `- [ ] \`${m.key}\` [${m.repo}#${m.number}](${m.url}) ${m.isPullRequest ? 'PR' : 'issue'} · 评论 ${m.commentsCount ?? '?'} · ${m.updatedAt}${done} — ${truncate(m.title, 90)}`);
  }
  line(L, '');

  line(L, '## 4. Gmail 收件箱（Kimi WebBridge 只读扫描）');
  line(L, '');
  if (!gmail.ok) {
    line(L, `采集失败：${gmail.error || '未知原因'}`);
    line(L, '（可稍后手动运行 `node steward.mjs collect` 重试；其余频道不受影响。）');
  } else {
    line(L, `收件箱首屏 ${rows.length} 行；本次新识别 ${newRows.length}；回复候选 ${candidates.length}。`);
    line(L, '');
    line(L, '### 建议起草回复');
    line(L, '');
    if (!candidates.length) line(L, '无。');
    for (const r of candidates) {
      const done = r.handled ? ` · 已处理：${r.handled}` : '';
      line(L, `- [ ] \`${r.key}\` **${r.name || '(未知发件人)'}** <${r.email}> — ${truncate(r.subject, 100)} · ${r.date} · ${r.reason}${done}`);
      if (r.snippet) line(L, `  - ${truncate(r.snippet, 180)}`);
    }
    line(L, '');
    line(L, '### 其余新邮件（登记，不一定要回）');
    line(L, '');
    const others = newRows.filter((r) => !r.candidate);
    if (!others.length) line(L, '无。');
    for (const r of others) {
      line(L, `- \`${r.key}\` ${truncate(r.name || r.email, 24)} <${r.email}> — ${truncate(r.subject, 80)} · ${r.date}${r.handled ? ` · 已处理：${r.handled}` : ''}`);
    }
  }
  line(L, '');

  line(L, '## 5. 第三方高星 watchlist 动态');
  line(L, '');
  if (!watchlist.length) line(L, 'watchlist 为空。');
  for (const w of watchlist) {
    if (w.error) { line(L, `- **${w.repo}** ⚠️ 采集失败：${w.error}`); continue; }
    line(L, `- **${w.repo}** ★${stars(w.stars)} · open ${w.openIssues ?? '?'} · pushed ${w.pushedAt || '?'}${w.archived ? ' · **已归档**' : ''} · ${w.changed ? '**有新动态**' : '无新动态'}${w.changed && w.reason ? `（${w.reason}）` : ''}${w.why ? ` · ${w.why}` : ''}`);
    if (!w.changed && !data.baseline) continue;
    for (const it of (w.recentIssues || []).slice(0, data.baseline ? 1 : 3)) {
      const tag = it.isPullRequest ? 'PR' : 'issue';
      line(L, `  - [${tag} #${it.number} ${truncate(it.title, 80)}](${it.url}) · 评论 ${it.comments ?? 0} · ${it.updatedAt}`);
    }
  }
  line(L, '');

  line(L, '## 6. 第三方项目维护机会（非自有仓库，核实后行动）');
  line(L, '');
  line(L, '从非自有 watchlist 仓库的近期 issue 中筛选：非 PR、开放、未分配、未处理、评论数不超过配置且近期有更新；按维护标签、文档 / 归档 / 缺陷线索、零评论和时效排序。**这是待核实队列，不是直接联系方式**：先读 issue 全文、贡献指南与相关代码，确认问题仍存在且有实质可做的贡献，再按授权评论或提修复 PR；不为了刷数量或打招呼制造低价值 PR。');
  line(L, '');
  if (!thirdParty.length) {
    line(L, '本次未筛到符合条件的机会；可人工查 watchlist 仓库的 help wanted / good first issue 标签，不要为凑数而联系。');
  } else {
    for (const o of thirdParty) {
      const lab = (o.labels || []).length ? ` · labels: ${o.labels.join(', ')}` : '';
      line(L, `- [ ] \`${o.key}\` [${o.repo}#${o.number}](${o.url}) ★${stars(o.stars)} · 评论 ${o.comments} · 更新 ${o.updatedAt} · 分数 ${o.score}${lab}`);
      line(L, `  - ${truncate(o.title, 120)}`);
      line(L, `  - 信号：${(o.signals || []).length ? o.signals.join('、') : '近期开放'} · 提交前核实并记录事实证据`);
    }
  }
  if (thirdPartySuppressed.length) {
    line(L, '');
    line(L, '已抑制（不进入队列，避免重复动作）：');
    for (const s of thirdPartySuppressed) {
      line(L, `- \`${s.key}\` — ${truncate(s.reason || '已抑制', 160)}`);
    }
  }
  line(L, '');

  line(L, '## 7. 生态发现（DeepSeek / DSH 相关高星仓库）');
  line(L, '');
  if (!discovery.ran) {
    line(L, '本次未刷新（按周刷新，或运行 `node steward.mjs discover` 立即刷新）。');
  } else if (!(discovery.found || []).length) {
    line(L, '本次未发现新的候选。');
  } else {
    for (const f of discovered) {
      const pushed = String(f.pushedAt || f.updatedAt || '').slice(0, 10);
      const signal = [pushed ? `最近推送 ${pushed}` : '', f.openIssuesCount == null ? '' : `open ${f.openIssuesCount}`].filter(Boolean).join(' · ');
      const badge = f.bucket === 'dsh' ? '【DSH 专属】' : '【通用 DeepSeek】';
      const source = f.sourceQuery ? ` · 来源查询「${truncate(f.sourceQuery, 40)}」` : '';
      line(L, `- ${badge} [${f.fullName}](${f.url || `https://github.com/${f.fullName}`}) ★${stars(f.stargazersCount)}${signal ? ' · ' + signal : ''}${source} — ${truncate(f.description || '', 90)}`);
    }
  }
  line(L, '');

  line(L, '## 8. 值班 agent 待办');
  line(L, `- 今日对外动作账本：已用 ${actionsToday.used}/${actionsToday.limit}，剩余 ${actionsToday.remaining}；其中第三方社区维护 ${actionsToday.byKind?.community || 0} 条；第三方预留 ${actionsToday.reserveThirdParty ?? 0}/日，未用 ${actionsToday.reserveUnspent ?? 0}（**预留只是上限余量，不是每天必须完成的指标，未用不补做**）。本周第三方维护 ${actionsToday.communityWeekUsed || 0}/${actionsToday.communityWeekLimit ?? 3}（${actionsToday.weekStart || '?'}~${actionsToday.weekEnd || '?'}），同一第三方仓库每周最多 ${actionsToday.thirdPartyPerRepoWeekLimit ?? 1} 条。对外 mark 接受 \`gh:own:*\` / \`gh:mention:*\` / \`gh:community:*\`；自有与提及回复在第三方预留未用完时受 \`ownResponseCap=${actionsToday.ownResponseCap}\` 限制，社区维护可用剩余总额度。上限 0 表示禁用；对同日超总额、同线程重复、周上限或单仓周上限标记直接报错，\`mark\` 只应在成功且可核对后调用，失败或用 \`unmark\` 释放；上限只约束走 steward 的记录，不能替代 Runbook 主闸。`);
  line(L, '- **先处理 §6 的第三方项目维护机会**：挑 1 条最有把握的做实质维护，例如失效文档、可复现的代码缺陷或小修复。先读完整 issue、仓库贡献指南与代码；仍有实质可做再评论或提可验证的修复 PR；不要重复问已经答复过的问题。只有 §6 中经过核实且未处理的第三方机会可以行动；自行发现的同类机会须先核实、记录在 actions.md，并用 `gh:community:<owner>/<repo>#<n>` 留痕。');
  line(L, '- 自有仓库的 issue / PR、明确 @ 我们的提及、或直接向我们求助的线程仍可响应，旧开放条目用于了解上下文，不重复打扰已处理或已回复的线程。watchlist 的 push / PR 动态与生态发现只是线索，不因动态自动回复、提 PR 或打招呼。');
  line(L, `- GitHub 每日对外动作总上限 **${actionsToday.limit} 条**（授权内评论 / 修复 PR），其中至多 **${actionsToday.reserveThirdParty ?? 0} 条留给**第三方社区维护；这只是预留上限，不是每日必须达成的指标。第三方每周最多 ${actionsToday.communityWeekLimit ?? 3} 条、同一仓库每周最多 ${actionsToday.thirdPartyPerRepoWeekLimit ?? 1} 条；同一线程每日最多 1 次、不重复动作。首次接触先礼貌说明自己是 DeepSeek 开源社区维护协助者，不代表 DeepSeek 官方，不编造授权。`);
  line(L, '- 安全、法律、财务或需代表官方表态的事项一律只报告，不对外发言；每个实际完成的动作运行 `node steward.mjs mark "<key>" "<事实 + 链接>"`，未执行或失败不要标已处理。');
  line(L, '- Gmail：只处理回复候选。`node steward.mjs gmail-read "<gm:key>"` 读正文（正文缓存在 `drafts/gmail/`；用浏览器点开邮件可能把未读标成已读，脚本尽力点「标为未读」并回读收件箱行未读态验证，输出 `restoredUnread`，失败须汇报并手动标回，非候选不要打开）；回复草稿另存 `.reply.md`，**永不点击发送、不自动发送、不改 Gmail 设置**；涉安全 / 法律 / 财务 / 官方表态的草稿留待人工确认。');
  line(L, '- 对外授权边界：仅可自动回复评论 / 提修复 PR；合并、发版、改设置或权限、删除及任何不可逆操作只报告。');
  line(L, '- 共享 WebBridge（10086）与发布窗口冲突时设 `STEWARD_NO_BRIDGE_START=1`；每次扫描 / 阅读在 `finally` 关闭临时会话（`steward-scan-*` / `steward-read-*`），收尾确认无残留标签。');
  line(L, '- 日报是 `collect` 时的动作前快照：采集后发生的动作不改写日报，当日实际用量以 `reports/<date>.actions.md` 与 `state.actions` 为准，并在 actions.md 注明「快照后 +N」。');
  line(L, '- 收尾按 Pachat 约定在「Dionysusding」群 @DS bot 汇报本轮进度、证据与下一步，并把动作摘要写入 `reports/<date>.actions.md`；不 @ Codex 或 Muse。');
  line(L, '');
  return L.join('\n');
}
