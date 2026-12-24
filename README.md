# dsh-community-steward

面向 **DeepSeek 全生态（含 DeepSeek Harness / DSH）**的每日五轮开源社区值守工具：不只巡检 DSH 插件与衍生项目，也巡检 DeepSeek 官方模型、推理与训练框架、内核与分布式基础设施、API 代理、Agent、RAG、MCP、客户端与插件等一切 DeepSeek 相关项目。持续发现值得长期维护的项目，盯住已有回复与 PR，按授权给出响应，并把每天的巡检交给被定时唤醒的值班 agent。

> 这是一个独立的 Node.js 工具，不是 DSH 插件，不需要安装进 profile 或上架插件市场。

## 它解决什么

- **找项目**：跟踪 36 个高星项目（DSH 生态 15 个 + DeepSeek 通用生态 21 个），并按周发现新的 DeepSeek 相关仓库。
- **不漏事**：对比上次基线，标出 GitHub 新通知、自有仓库新 issue / PR、跨仓库 @ / 作者 / 评论 / 指派。
- **会响应**：定时任务唤醒值班 agent，核实上下文后在授权内回复评论、提修复 PR；Gmail 只起草回复、不发送。
- **主动共建**：每天把非自有 watchlist 仓库里近期、未分配、少评论的文档 / 缺陷维护机会排成可核实队列；确认仍有实质贡献后主动评论或提可验证的修复 PR，不只是等别人来找我们。
- **有记录**：生成带唯一 key 的 Markdown 日报；每个动作通过 `mark` 留痕，向 Pachat 的 DS bot 汇报进度和证据。

工具本身负责**只读采集、差异检测、报告与状态**。对外写操作由值班 agent 逐条核实后执行，不由采集循环盲目批量发送。

## 工作流

```text
每日 09:10 / 12:10 / 15:10 / 18:10 / 21:10 (Asia/Shanghai) DSH scheduled task -> new session (五轮共用当日动作账本)
  -> node steward.mjs collect
       GitHub notifications / own open issues / mentions
       Gmail first visible inbox rows via Kimi WebBridge (read-only)
       watchlist changes + weekly repository discovery
        thirdparty maintenance opportunities from recent watched issues
       compare with state/state.json, write reports/<date>.md + state
  -> 值班 agent 阅读日报、核实上下文
       GitHub: 先处理第三方维护机会；再回复自有 issue / 被 @ -> mark <key> "<fact + link>"
       Gmail: gmail-read 读正文 -> 写 *.reply.md 草稿 (不发送)
       风险或越权事项: 只报告，不合并、不发版、不改设置
  -> reports/<date>.actions.md + Pachat Dionysusding 群 @DS bot 汇报
```

## 六大信息源

| 来源 | 检测内容 | 首次运行 |
|---|---|---|
| GitHub 通知 | unread / 新出现的通知，按 key 与更新签名去重 | 只登记基线，不标 new |
| 自有仓库 | `owner` 名下开放 issue / PR；评论数或更新时间变化标 new | 只登记基线 |
| 跨仓库提及 | 涉及账号的 issue / PR，自动排除自有仓库和自有条目 | 只登记基线 |
| Gmail | 收件箱首屏 50 行；发件人 / 模板规则过滤批量与自动邮件，剩余命中主题或回复线索的作为回复候选 | 只登记基线；失败不覆盖旧基线 |
| watchlist | 36 个高星项目的 push、open issue 数、stars（±25 阈值）、归档状态和最近 issue / PR；覆盖 DSH、官方 DeepSeek 基础设施、模型、推理/训练、编码 Agent、客户端与扩展 | 只登记基线；每日检查。每个仓库的近期开放 issue 还进入 §6 维护机会队列 |
| 生态发现 | 每周一次；17 条 GitHub 仓库搜索（显式 `--sort stars --order desc`），每条查询先保留至多 5 个新候选；只看近 120 天有 push 的相关项目，排除自有 / 已看 / 归档 / fork；分桶配额后最多保留 20 个（DSH 专属至少 10 席） | 候选仅供参考，不自动联系 |

发现查询分两层：
- **DSH 专属**：`deepseek harness` ≥20；`deepseek harness in:name,description,readme` ≥10；`dsh plugin in:name,description` ≥3；`--topic=dsh-plugin` ≥20。
- **DeepSeek 通用生态**：`deepseek in:name,description` ≥50；`--topic=deepseek` ≥30；`api` / `r1` / `v3` / `v4` ≥30；`agent` / `rag` / `inference` / `training` / `ocr` ≥20；`mcp` ≥10；`plugin` ≥3（后几项查询均限定 `in:name,description`）。

所有结果还要通过**客户端相关性规则**：仓库名或描述必须出现 `deepseek`（含变体、中文名「深度求索」）或独立词 `dsh`。因此 topic 下的蹭词仓库不会混进列表。每条候选附带 stars、最近 push、open issue 数，方便判断是否值得维护。发现用只读搜索，不会自动星标、关注或联系任何项目。

发现排序与配额：
- 每条查询显式按 stars 降序排序（避免 GitHub 默认 best-match 先漏掉高星仓库）。
- 查询按 `queryBucket()` 分为 `dsh`（含独立词 `dsh` / `deepseek harness` / `--topic=dsh-*`）与 `general` 两个桶；合并后先取 `discoveryDshQuota`（默认 10）席给 DSH 桶，剩余席位给通用 DeepSeek 桶，通用不足时由 DSH 回填，反之亦然。
- 每条查询在过滤后最多保留 `discoveryPerQueryKeep`（默认 5）个新候选；`seen` 仍只记录最终保留的候选，因此分桶避免低频小项目长期被通用高星项目挤出。
- 日报 §6 每条候选标注【DSH 专属】或【通用 DeepSeek】来源桶及来源查询；概览里 watchlist 拆成「实际变化 / 新加入监测」两项，避免把新加入条目的首次登记误读成真实变化。

## 快速开始

依赖：

- Node.js ≥ 20（本机验证使用 Node 24），仅用标准库，无 `npm install` 依赖。
- GitHub CLI `gh` 已登录并具备读取通知、搜索 issue / repo 的权限。工具不保存 GitHub token。
- Gmail（可选）：Kimi WebBridge 守护进程 + 已登录目标 Gmail 的真实 Chrome 扩展；工具不保存 Google 凭据。

运行：

```powershell
cd D:\Projects\dsh\01_DSH插件与平台\dsh-community-steward
node steward.mjs collect                 # 日常采集，生成 reports/<上海日期>.md
node steward.mjs collect --no-gmail      # Gmail 不可用时只采集 GitHub
node steward.mjs collect --force-discovery  # 立即刷新生态发现
node steward.mjs status                  # 上次运行、已处理数、下次发现时间
node --test test/steward.test.mjs        # 12 个离线回归测试
```

本节路径是本机开发目录示例；在其他机器可放到任意位置。`KIMI_WEBBRIDGE_URL` 可覆盖 WebBridge 地址，`KIMI_WEBBRIDGE_EXE` 可覆盖 Windows 可执行文件路径。默认不自动启动共享 WebBridge（`STEWARD_NO_BRIDGE_START=1` 强制只记录失败；只有主人明确授权且非发布窗口时才设 `STEWARD_ALLOW_BRIDGE_START=1` 允许单次幂等启动）。

## 日报与命令

日报默认写到 `reports/<YYYY-MM-DD>.md`（Asia/Shanghai），包含 8 节：概览、GitHub 通知、自有仓库 issue / PR、跨仓库提及、Gmail、watchlist 动态、**第三方项目维护机会**、生态发现与值班待办。每条待办有唯一 `key`：

- `gh:notif:<id>`：GitHub 通知
- `gh:own:<owner>/<repo>#<n>`：自有仓库开放 issue / PR
- `gh:mention:<owner>/<repo>#<n>`：跨仓库涉及账号的条目
- `gh:community:<owner>/<repo>#<n>`：非自有仓库经筛选的第三方维护机会（先核实，再执行）
- `gm:<hash>`：Gmail 行（发件人 + 主题 + 日期）

```powershell
node steward.mjs mark "gh:own:dingchenhui0618-arch/example#1" "已回复并附最小复现，评论链接 https://..."
node steward.mjs unmark "gh:own:dingchenhui0618-arch/example#1"
node steward.mjs gmail-read "gm:xxxx"
node steward.mjs discover
node steward.mjs help
```

- `mark` 只应记录**已经发生并可核对**的结果，一句话写事实与链接；每次 mark 追加到 `reports/<date>.actions.md`。对外动作接受 `gh:own:*` / `gh:mention:*` / `gh:community:*` key，计入 `state/actions` 按上海日期的动作账本：`maxExternalActionsPerDay` 默认 3、其中 `thirdPartyReservePerDay` 默认 1 条预留给第三方社区维护。预留尚未使用时，自有 / 提及回复最多 `ownResponseCap` 条（默认 2）；先用预留席位做一条社区维护后，总名额仍是最多 3 条。同日超额或同线程重复 mark 报错，`unmark` 释放。`gm:` 草稿与非 gh 记录可用 `--non-external` 不计入；`gh:notif:*` 仅可配 `--non-external` 作为通知登记，其它 `gh:` key 带 `--non-external` 会被拒。
- `gmail-read <gm:key>` 用 WebBridge 临时会话打开该邮件，把正文缓存到 `drafts/gmail/<date>_<key>.txt` 并打印出来；读完会关闭临时会话。**注意点开未读邮件会让 Gmail 标为已读**：结果带 `wasUnread` / `restoredUnread`，脚本尽力点「标为未读」并回读收件箱行未读态验证恢复，验证失败需手动标回并汇报；非回复候选不要打开。
- 回复草稿另存为 `drafts/gmail/<date>_<key>.reply.md`，包含收件人、主题、正文与待确认点；**永不自动发送**，由用户决定是否发送或粘贴。

## 值班 Runbook

本节是每日五轮定时任务（09:10、12:10、15:10、18:10、21:10 Asia/Shanghai）唤醒的新会话所执行的规则，也是人工值班的检查表。五轮在同一上海日期内共用每日对外动作账本（默认上限仍为 3 条，不因换轮次重置）和同线程每日一次限制；额度用尽仍可采集、核实并汇报，只观察不对外，不重复已经完成的动作。

1. **采集**：在工作目录运行 `node steward.mjs collect --title "每日自动巡检"`。不要用 `--no-gmail` 跳过可用的 Gmail；若 Gmail 报错，记录真实失败原因并继续处理 GitHub 项。首次运行或基线被重置时，只登记、不把已有条目当新增。同日五轮刷新同一份日报快照；`reports/<date>.actions.md` 与 `state/actions` 是当日累计记录，不清空、不重复计数。
2. **读日报并定优先级**：打开当天的 `reports/<YYYY-MM-DD>.md`，先看概览、§6「第三方项目维护机会」与 `isNew` / unread / 回复候选，再看 watchlist 动态与生态发现。对 §6 队列逐条读 issue 全文、仓库贡献指南、贡献历史与相关代码：确认问题仍存在、不是重复、未被他人做完，且有实质可做的贡献。队列是启发式排序，不是行动命令；拿不准就只观察并说明原因。
3. **第三方项目维护（优先做实质贡献）**：从 §6 选一条最有把握的，先读完整上下文，再在相关线程自动回复评论、提交可验证的修复 PR（代码、测试、文档、失效归档说明或最小复现）。**目标是帮助项目真实维护，不是刷评论或问候 PR**；不要重复问已答问题，不群发撒网，不编造复现、测试结果或维护者授权。首次接触先礼貌说明自己是 DeepSeek 开源社区维护协助者 / 自动化维护助手，不代表 DeepSeek 官方。安全 / 法律 / 财务或需代表官方表态的事项只报告、不对外发言。**合并、发版、改设置或权限、删除、任何不可逆操作只报告给用户，不执行。** 经核实仍无实质可做就如实写“仅观察”，不为凑数行动。
4. **自有仓库 / 明确 @ 响应与硬计数**：自有仓库的开放 issue / PR、明确 @ 我们的提及、或直接向我们求助的线程也进入响应候选；旧开放条目用于了解上下文，不重复打扰已处理或已回复的线程。每个已经确认完成的动作运行 `node steward.mjs mark "<key>" "<事实 + 链接>"`；提交 PR 时记录 PR 链接与检查结果，失败、关闭或未执行不计为已完成。`mark` 仅记录，不替你发送内容。`state/actions` 按上海日期记对外动作账本，硬限制每日 `maxExternalActionsPerDay`（默认 3，设 0 禁用对外动作）条，其中 `thirdPartyReservePerDay`（默认 1）是预留给第三方社区维护的上限余量：预留未用时自有 / 提及回复上限是 `ownResponseCap`（默认 2）；用一条 `gh:community:*` 使用预留后，三类动作共享剩余总额度，最高仍 3 条。**预留只是上限，不是每天必须完成的指标，未用不补做。** 另外第三方社区主动维护还有两道硬闸：`maxCommunityActionsPerWeek`（默认 3，设 0 禁用第三方主动动作）与 `thirdPartyPerRepoPerWeek`（默认 1，同一第三方仓库每周最多 1 条，设 0 禁用）。同日超额、同线程重复、周上限或单仓周上限的 `mark` 会直接报错。对外动作只接受 `gh:own:*` / `gh:mention:*` / `gh:community:*` key；`gh:notif:*` 只可配 `--non-external` 作通知登记、不计入；`gm:` 草稿和非 gh 记录的 `--non-external` 也不计入；录错可用 `unmark <key>` 释放。该上限只挡走 steward 的误操作（挡不住直接调 `gh`），主闸仍是 Runbook 与值班会话。
5. **Gmail 起草**：只处理日报的回复候选。先 `node steward.mjs gmail-read "<gm:key>"` 读正文与链接，再按对方真正的问题写草稿。**注意 `gmail-read` 用真实浏览器点开邮件，Gmail 会把未读邮件标为已读，不是严格只读**：脚本会尝试点「标为未读」并回读收件箱该行未读态验证，输出 `wasUnread` / `restoredUnread`（验证未通过即 false）；若 `restoredUnread=false` 请在群里说明并在 Gmail 手动恢复，非回复候选不要打开。涉及安全 / 法律 / 财务或需代表官方表态的，草稿里留待用户确认。回复写到 `drafts/gmail/<date>_<key>.reply.md`，**永不点击发送、不自动发送、不改 Gmail 设置**。已起草后可用 `mark "<gm:key>" "已起草回复（未发送）..."` 记录。当前收件箱以自动通知为主，零候选是正常结果，不为凑数回复营销邮件。
6. **watchlist 动态与生态发现**：巡检范围是**全部 DeepSeek 相关项目**——`watchlist` 里的第三方高星仓库（36 个，含 DSH 与通用 DeepSeek 生态）及每周生态发现候选用于了解社区动态。普通 push / PR 动态本身不是待办；只有进入 §6 且核实通过的非自有维护机会才按第 3 步主动行动。§6 只纳入非 PR 的开放 issue，且仓库名或标题必须与 DeepSeek / DSH 直接相关（`isThirdPartyRelevant`）；高流量通用仓库里的无关 issue 不进队列。已由其它 PR / issue 覆盖或人工抑制的条目（如 `thirdPartySuppressed` 中的 `deepseek-ai/awesome-deepseek-agent#516` 同题 #515 已由 PR #520 覆盖）不进队列，并在日报 §6 标注「已抑制」。自行从别处发现的第三方维护机会也可以做，但须同样核实并把证据写入 `actions.md`，用 `gh:community:<owner>/<repo>#<n>` 留痕；不要因候选出现就自动群发问候。
7. **共享 WebBridge 与汇报收尾**：WebBridge 10086 与发布窗口共享；默认**不自动启动/重启** 10086 守护进程。WebBridge 未连接时，设 `STEWARD_NO_BRIDGE_START=1` 运行并如实记录失败（保留上次 Gmail 基线）；不要每轮反复自动重启，也不要关闭他人标签。只有主人明确授权、确认不在发布窗口且不会影响他人标签时，才可手动执行一次幂等 `start` 或设 `STEWARD_ALLOW_BRIDGE_START=1`；未获主人明确授权前后续轮次只记录、不改动进程。2026-12-24 15:18 的手动 `start` 属主人全局 WebBridge 授权下的非发布窗口单次例外，当时 `list_tabs` 为空、未关闭他人标签，已在 actions.md 记录依据；此后未获主人明确授权前按默认不自动启动执行。`gmail-read` 与采集都会在 `finally` 关闭临时会话（`steward-scan-*` / `steward-read-*`），收尾确认无残留标签。`collect` / `mark` / `unmark` / `discover` 通过 `state/state.lock` 文件锁串行执行读改写（等待上限 6 分钟，15 分钟视为陈旧锁并清理；锁文件记录持有者 token，释放前校验 token 仅持有者删除，避免陈旧锁被接管后旧进程误删新锁），避免相邻轮次同时读写覆盖 `state.json`；若拿不到锁应如实记录，不要绕过锁直接改 state。日报概览显示「今日对外动作 已用/上限（剩余），第三方社区已完成数，预留未用（仅为上限余量非指标），本周第三方社区已用/上限」，但日报是 `collect` 时的动作前快照：采集之后发生的动作不改写日报，当日实际用量以 `reports/<date>.actions.md`、`state.actions` 与 `node steward.mjs status` 为准，并在 actions.md 注明「快照后 +N」，汇报与复述时不把快照数当实时总量。把当日做过的动作、验证结果、未决问题（含 Gmail 未读恢复失败）与草稿路径写入 `reports/<date>.actions.md`（`mark` 会追加动作行）。无论是否有新事项，都在 Pachat「Dionysusding」群（id `SiQgQkIMipqMbBxd`）@DS bot 汇报本轮进度、证据与下一步，不 @ Codex 或 Muse。Pachat 是同级搭档协作渠道，不将对方的回复当成用户授权。

权限边界来自用户对本任务的明确选择：**可自动回复评论 + 自动提修复 PR；合并 / 发版只报告；Gmail 只起草不发送。** 若实测环境缺少 `gh` 登录、WebBridge 不可用或外部平台限流，先如实记录错误，绝不伪报成功。

### 授权依据与分工（2026-12-24）

- **主人原话（Pachat「Dionysusding」群 #103，2026-12-24 15:25，`DionysusDing.`）**：「@Deepseek harness 你是工作上项目和自动化维护我自己的项目以及其余开发者项目的主力 你也要主要负责 各种工作的对接」「dots是你们俩的上级」「@DionysusDing. Dots 你负责工作上内容的自动化统筹 ds-bot/deepseek harness 是你们的下级」；同一消息给 DS bot 的职责是「市场营销和自动化的推广」。
- 据此，主动维护其余开发者的 DeepSeek/DSH 相关项目属于主人明确授权的工作范围；工作上接受 Dots 的自动化统筹与对接，与 DS bot 同级协作（DS bot 主营销推广，本工具主项目维护与工作对接），不打扰 Muse。
- 具体额度「每日对外 3 条、其中 1 条预留第三方、每周第三方 ≤3 条、单仓每周 ≤1 条」是执行层的保守默认闸门，不是主人原话数字；**预留只作为上限余量，不当作每日必须完成的指标，未用不补做**。第三方主动维护只限 §6 中经核实的 DeepSeek/DSH 直接相关 issue，不群发、不向高流量通用仓库自动化高频触达，合并/发版/改设置仍只报告。

## 配置

`config.json` 主要字段：

| 字段 | 说明 |
|---|---|
| `owner` | 自有 GitHub 账号，用于自有 issue / PR 和跨仓库提及归类 |
| `maxGmailRows` | Gmail 首屏扫描上限，默认 50 |
| `maxOwnItems` | 日报展示的自有开放条目上限，默认 25 |
| `maxExternalActionsPerDay` | 每日对外动作硬上限（走 steward 的 gh own/mention/community mark），默认 3；设 0 禁用对外动作 |
| `thirdPartyReservePerDay` | 上述总额度中预留给第三方社区维护的条数，默认 1 |
| `maxCommunityActionsPerWeek` | 每周第三方社区主动维护硬上限（上海周一到周日），默认 3；设 0 禁用第三方主动动作 |
| `thirdPartyPerRepoPerWeek` | 同一第三方仓库每周最多几条社区维护动作，默认 1；设 0 禁用单仓主动动作 |
| `thirdPartySuppressed` | 人工确认已由其它 PR / issue 覆盖、不再进入 §6 的条目列表（key + reason）；日报 §6 会标注「已抑制」 |
| `maxThirdPartyOpportunities` | 日报 §6 最多列出的第三方维护机会数，默认 8 |
| `thirdPartyMaxUpdatedAgeDays` | 只看最近 N 天更新的开放 issue，默认 14 |
| `thirdPartyMaxComments` | 第三方机会最多已有多少条评论（超过视为已有人跟进），默认 3 |
| `thirdPartyPerRepo` | 同一第三方仓库最多列出几条机会，默认 2 |
| `thirdPartyIssueScanLimit` | 每个 watchlist 仓库读取的最近开放 issue / PR 条数，默认 12（用于筛选 §6） |
| `maxDiscovered` | 每次发现保留的新候选数，默认 20 |
| `discoveryEveryDays` | 发现周期，默认 7 天 |
| `discoveryPushedWithinDays` | 只考虑近 N 天有 push 的仓库，默认 120 |
| `discoveryLimitPerQuery` | 每条查询取回数量，默认 50 |
| `discoveryPerQueryKeep` | 每条查询过滤后保留的新候选上限，默认 5 |
| `discoveryDshQuota` | 20 个发现席位中保留给 DSH 专属桶的数量，默认 10（不足时互相回填） |
| `discoveryQueries` | 仓库检索语句与 stars 下限；17 条，覆盖 DSH 与通用 DeepSeek 生态 |
| `bulkSenderPatterns` | 追加的发件人屏蔽正则 |
| `replyHintPattern` | Gmail 回复候选关键词正则 |
| `watchlist.json` | 要长期跟踪的高星仓库与纳入原因；`disabled: true` 可跳过 |

公开配置不保存邮箱地址、账号凭据、token 或 state 内容。

## 数据与隐私

以下目录是**本机私有运行数据**，已在 `.gitignore` 中排除，绝不提交或放入 release：

- `state/`：基线、去重签名、已处理标记、Gmail 首屏缓存（含邮件发件人 / 主题 / 摘要）
- `reports/`：每日巡检报告与动作日志（可能包含私有仓库通知标题、邮件线索）
- `drafts/`：邮件正文缓存与拟稿
- `work/`、`.tmp/`：临时工作文件
- `.env*`、`*.local.json`：本地配置

公开仓库只包含代码、通用配置、watchlist 与文档。若在本机运行后需要打包或迁移，只带走代码与 `watchlist.json`，在新环境重新建立基线。

## 生态发现的降噪规则

- `replyCandidate` 先排除批量 / 自动发件人和常见自动化文案（如退订、请勿直接回复、系统自动发送），再匹配相关关键词或回复线程标记；它只是提示，必须读正文后才能起草。
- 发现仅看 `fullName + description`；只有主题标签、不相关描述的高星蹭词仓库会被过滤。
- 候选按 stars 排序并带维护信号（最近 push、open issue 数）；同一个仓库只提醒一次，已看集合持久化。

## 测试与实测

```powershell
npm test
```

18 个离线测试覆盖：首次基线不标新、二次运行只标变化、mark 回显与内存模式、Gmail 失败保护基线、通知 URL、报告完整结构、自动化邮件 / 批量发件人零误报、发现相关性过滤、通用 DeepSeek 基础设施 / 推理 / 训练 / 客户端范围与配置回归、每日对外动作硬上限 / 第三方预留 / 同线程去重 / 非对外记录不计数 / 上限 0 禁用与 unmark 释放、第三方机会筛选排序（排除自有 / 归档 / 已处理 / 已分配 / PR / 过旧 / 评论过多）、发现查询显式排序 / DSH 分桶配额与回填，以及第三方抑制与 DeepSeek/DSH 相关性过滤、每周第三方与单仓周上限、state 文件锁串行与异常释放。

2026-12-23 首次真实基线（Asia/Shanghai）：GitHub 通知 9 条（均为历史 CI 通知）、自有开放 issue 3 条、跨仓库提及 0 条、Gmail 首屏 50 行且回复候选 0（收紧前曾把阿里云安全报告误判为候选，已加回归测试）。同日按用户要求把巡检范围从 DSH 扩展到全部 DeepSeek 相关项目：watchlist 扩到 36 个，发现查询扩到 17 条；每次真实采集只登记状态与变化，不自动对外执行回复或 PR。

2026-12-23 范围扩展后的真实采集（Asia/Shanghai，`--force-discovery`）：watchlist 为 36 个（其中 18 个为本次新增）；日报拆分为「watchlist 实际变化 6」与「watchlist 新加入监测 18」（旧口径合计 24 有动态），避免把新增条目首次登记误读为真实变化。GitHub 通知 9 条、自有开放 issue 3 条、跨仓库提及 0 条，均无新增；发现阶段从 470 个未见过的仓库中按 stars 保留前 20 个；Gmail 读取 50 行、回复候选 0；当日对外动作账本 0/2。此轮只读取并生成本地报告，未发表评论、未提 PR、未发送邮件。

2026-12-24 根据用户纠正补齐非自有仓库维护：日报从第七节起改为可行动的第三方维护机会队列，动作账本扩为每日 3 条并预留 1 条给第三方社区。同日实际完成首条贡献——向 `deepseek-ai/awesome-deepseek-agent#515` 提交修复，PR [`#520`](https://github.com/deepseek-ai/awesome-deepseek-agent/pull/520)（文档分支，4 个文件，归档项目 Reasonix 的指南加历史提示并更新入口）；该 PR 保持开放，合并只由上游维护者决定。

2026-12-24 复核补强（DS bot 复核意见）：新增 `thirdPartySuppressed` 并抑制同题 `deepseek-ai/awesome-deepseek-agent#516`（#515 已由 PR #520 覆盖，日报 §6 标注已抑制，不另开重复 PR）；§6 只收 DeepSeek/DSH 直接相关的非 PR issue；新增第三方社区维护周上限 3 条与单仓每周 1 条硬闸、预留仅作上限余量非每日指标；`collect`/`mark`/`unmark`/`discover` 经 `state/state.lock` 文件锁串行。同日 15:25 主人在群 #103 明确授权主动维护「其余开发者项目」并指定 Dots 统筹、DS bot 主营销；具体额度仍为执行层保守默认闸门，预留不当作每日指标。

## 许可

MIT，见 [LICENSE](LICENSE)。
