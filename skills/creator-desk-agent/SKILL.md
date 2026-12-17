---
name: creator-desk-agent
description: 连接本地「洞察」工作台（http://127.0.0.1:8789）的 Agent 待发任务队列，读取待发作品的各平台图文、文章或视频成片、封面、标题、正文与话题，调用 ego-browser 自动填好各平台发布页（含封面、AI 生成声明、合集等复杂表单）并回读核对，停在最终「发布」按钮前交给用户确认；用户发完后自动核对公开页并回写回执。触发：处理工作台待发任务、跑一下 Agent 任务队列、帮我把工作台里的作品自动填好、检查待发队列、回写工作台回执。
---

# 洞察 · Agent 自动发布准备

本技能用于让本地 Agent 对接 `D:\自媒体\自媒体工作台` 的任务队列（默认 `http://127.0.0.1:8789`），通过 `ego-browser` 把用户在工作台勾选的待发作品逐平台自动填好。

工作台导航「Bot」打开统一的 Bot 工作台（旧入口为 Agent 队列，`#agent` 链接仍可用）。本技能处理其中的发布准备与回执任务；素材质检和其他 Bot 的交接任务保留各自执行与验收流程。

工作台的 Bot 页是三栏会话台：左侧列出 Bot 会话及状态，中间按时间显示这条任务的每一步（入队、填写、回执、核对尝试、质检、修复与人工回复），右侧按「待接单 / 执行中 / 需人工处理 / 待验收 / 已结束」分组。中间底部的回复框用于把已改动的素材、平台状态或下一步告诉 Bot。失败或已取消的任务可选择按回复新建任务；其他任务只把回复记录进会话，不重新派发。任务带入 `result.userReply` 时按其说明调整，相同回复不会重复触发同一失败。

## 发布准备前的版本核对

参照[洞察交付与版本核对](https://github.com/beganzzw/simon-skills/blob/ad472e8a94f542b806626045433310044f0c23e3/skills/video-common/references/desk-delivery.md)。新任务如有制作端 `交付版本.json`，按作品 ID、逻辑渠道、内容类型和账号核对版本与任务冻结素材。按渠道检查本期计划、文件哈希、图序、标题、正文、话题及声明。使用工作区提供的 `check-delivery.py 交付版本.json --channel <渠道> --against <备稿核对记录>` 时，另对照任务的 `materialKey`。脚本只读当前草稿，不能替代任务快照。遇到本期不做、版本冲突或共用成片错误回退，停止该渠道的上传并报告。旧作无清单时沿用原核验流程。对已上传、在审或待核对的任务，继续按原任务和原页面只读核对，不因新清单而重传或取消。发布后区分备稿、用户登记与平台实证，未核实的版本和声明可见性留空。

## 安全红线（必须遵守）

1. **绝不代点最终「发布 / 发表 / 投稿 / Publish」按钮**（除非用户在当前轮对话里明确逐条书面要求代点发布）。默认动作永远停在「全部填完、回读无误、等你点发布」。
2. **绝不重复提交**：接单前先核对 `details.blocked` 字段和平台作品管理页，若已有同标题已发布/审核中记录，立刻停止并回报用户。
3. **登录与人工验证由用户完成**：通过 `ego-browser` 复用用户本机登录态。任何阶段遇到平台登录、扫码、二次验证或验证码，按下文「等待登录与继续」交还浏览器并结束本次会话。
4. **绝不编造发布时间或链接**：回写回执时，时间、状态与公开链接必须来自平台页面实际读取到的内容。

## 并行执行

工作台默认并行处理 3 个任务。自动执行时仅处理环境变量 `CREATOR_DESK_TASK` 指定的任务，严禁领取队列中的其他任务。沿用该任务已登记的空间和页签。仅在允许新建且未登记时创建名称含当前完整任务 ID 的独立空间。临时文件也按任务 ID 和本次尝试隔离，不得操作、关闭或交还其他任务的空间。不同平台可以共用登录环境，不能切换账号。等待人工操作时按原流程交还并结束进程。

## 指定账号与登录环境

任务含 `result.accountProtocol=1` 时，`result.accountBinding` 是接单时冻结的真实账号与 Ego Lite Profile，不随账号管理后续修改而改变。新协议记录不完整、环境不存在、原空间不属于该 Profile 或原生账号 ID 不符时停止；不得退回默认环境，也不重新绑定原任务。

- 准备前工作台已按明确的 `profileId` 创建并核对 `result.taskSpaceId / result.pageLabel`。先重新 show，沿用这一个空间进入上传入口，不能另建空间。首次选文件前，YouTube 继续用 `checkpoint --channel`；其他平台用 `checkpoint-page <taskId> --space <空间ID> --page <实际上传页标签>`。服务端重新核对空间和原生账号身份，成功后才能选文件。
- 交接顺序：指定账号任务保持原空间处于 Agent 控制，先调用 CLI `await-login` 或 `await-user`，由服务端核验后交还。CLI 成功即结束，不提前调用 `handOff()`，也不在成功后重复交还。已经交还时无法枚举原页签，须在用户从工作台继续后恢复。
- 继续原页时保留同一个 Profile、空间、作品和上传；不能用新上传解决原页丢失。交还前再核对实际账号。服务器拒绝其他空间的交接及未经核实的完成状态。
- 回执在 `taskSpace('receipt <taskId>', {profileId: result.accountBinding.profileId})` 的独立只读空间进行。读取实际原生身份，不能用昵称、作品 ID 或当前账号表替代。`complete` 附 `--native-type <实读身份类型> --native-id <实读账号ID> --profile-id <实际环境ID>`。原生 ID 相同的昵称变更可以接受，昵称相同而 ID 不同必须停止。
- 没有新协议标记的旧任务沿用原有记录，不补当前绑定、不迁移原页。手工登记不能代替新协议任务的核对完成。

这套约束保护任务选择、交接和回执；通用浏览器工具本身仍可访问其他空间，执行者必须遵守任务授权范围。

## 配套 CLI 脚本

所有队列读写使用本技能自带脚本（零依赖，需 Node.js 24，可通过环境变量 `CREATOR_DESK_URL` 覆盖地址）：

```powershell
$cli = "D:/自媒体/.pi/skills/creator-desk-agent/scripts/desk_queue.mjs"
node $cli list --active          # 查看待接单 / 填写中 / 待用户点发布的任务
node $cli accounts --platform douyin --json  # 查看已核实的账号绑定及 binding ID
node $cli show <taskId>          # 查看单条任务的完整素材、本地文件路径与文案
node $cli claim <taskId> --message "开始在 ego-browser 中打开上传页"
node $cli await-login <taskId> --space <spaceId> --page <label> --message "请在原页面完成扫码登录，然后回工作台继续"
node $cli await-user <taskId> --space <spaceId> --page <label> --message "成片、双封面、文案与声明已填好，请核对后点发布"
node $cli complete <taskId> --status published --time "2026-12-04T20:30" --url "https://..." --account "账号名"
node $cli fail <taskId> --message "具体受阻原因"
```

## 非视频内容（先按逻辑平台分流）

先 `node $cli show $taskId`。`task.platform` 是逻辑 key，`details.platform.id` 是基础平台。`accounts --platform` 可用两者，`enqueue --platforms xhs__article --accounts xhs__article=<bindingId>` 的绑定来自基础平台。`wechat__image_set` 及历史 `wechat` 贴图走下一节。其余 `image_set` 和 `article` 只走本节及定时规则。核实逻辑 key、`details.contentType`、`result.contentType`、`result.imageSet` 和冻结账号一致。冲突、未绑定或不支持即停，不能退回视频流程。包括 YouTube 图片帖子在内，统一用 `checkpoint-page`，不用视频 ID。

在工作台目录读 `agent/content-proof.mjs` 的 `contentRoutes[task.platform]`，按域名、编辑入口、管理分类、原生类型核实页面。入口为导航线索，实际没有对应功能就暂停。小红书上传图文与写长文、B站图片动态与专栏、知乎想法与文章、微信贴图与文章分别核对。不得根据任务标签、图片数量或同名标题推断平台类型。用 Pi 和 Ego 原生工具查看实际页面和操作控件。Ego nodejs 中导入 `scripts/content-editor.mjs`，`task` 取最新 show 的完整对象。以下 `page`、`row` 都是从实际页面提取的对象，禁止复制任务冒充页面证据。

1. `running` 时检查 `details.blocked`、审核、已发、定时和草稿。仅在原空间首次确认空编辑器后执行 `node $cli checkpoint-page $taskId --space $space --page $label`。重新 show。`page` 传 `{platform,contentType,nativeType,accountIdentity,spaceId,label,empty:true}`。`platform` 是基础平台，`nativeType` 为实际分类对应的入口表第 4 项，`accountIdentity` 为实读 `{nativeType,nativeId,profileId}`，其中 nativeType 是账号类型。`await contentFiles(task,page)` 返回按顺序验证的原图路径。只选一次，空数组不选。恢复或已有登记时仅复用原页原稿，任何部分上传、无法排除重复或身份不明都停下。定时按下节规则先验未来时间，实报上传与设置阶段。
2. 按 `details.materials` 填完整标题、正文。只有一个文本框的图文用标题、两个换行、正文。文章按 Markdown 图片引用的位置插入对应原图，不公开本地路径。核实独立声明和可见范围。回读的 `page` 补 `{title,body,images,declaration,platformWorkId?}`。单框改传 `singleText`；有插图的文章改用 `bodyParts` 传按实际插图切开的全部文字段，保留空段。`images` 为页面按顺序读取的作品图片字节数组（每项 Uint8Array，排除头像和界面装饰），无图文章传 `[]`。用 `await collectContentReadback(task,page)` 生成回读。`platformWorkId` 仅填稳定作品 ID，不用临时草稿号。定时另附 `--schedule-readback`。保持 Agent 控制，由工作台交还，最终发布或定时提交由用户点击。受阻按 `await-login --reason images` 或 `--reason schedule` 保留原页。
3. `awaiting_user` 时按绑定 Profile 创建独立 `receipt <taskId>` 空间，仅读一次，finally 关闭本次空间。到点前仅按定时规则 `confirm-schedule`。核实唯一管理记录 `row` 和对应公开详情 `page`，两者各自实读 `{platform,contentType,nativeType,accountIdentity,platformWorkId,account,status}`，须均公开 `published`。`row.submittedAt` 为实际发表的北京时间分钟，详情页有时间也传入核对。`page` 另按第 2 步提供完整文字和图片字节。`await collectContentProof(task,row,page)` 返回 `{contentType,platformWorkId,imageProof}`。证据不足、身份冲突或 CLI 拒绝时直接退出待核对，禁止替代提交。

将各步返回对象分别用 `writeFile` 以 UTF-8 JSON 保存到本任务本次尝试的新文件，按当前阶段选择一条命令。仅有实读公开链接时附 `--url`。

```powershell
node $cli await-user $taskId --space $space --page $label --image-readback $readbackFile
node $cli complete $taskId --image-proof $proofFile --status published --time $time --account $account --native-type $nativeType --native-id $nativeId --profile-id $profileId --message $evidence
```

## 微信公众号纯图片任务（优先分流）

自动准备、手动接单、恢复及回执都先 `node $cli show <taskId>`。仅 `wechat__image_set` 或历史 `wechat` 贴图走本节，必须有冻结的 `result.accountBinding`、`result.contentType=image_set` 及 `result.imageSet`。禁止套用下方视频准备、首次上传特例、恢复及通用回执流程。无绑定或类型冲突即停止。历史视频任务沿用原任务类型。

### 准备与原页恢复

1. 仅在 `running` 时使用工作台核验的 `result.taskSpaceId`、`pageLabel` 和绑定 Profile，实读原生身份。核对 `details.blocked` 为空、`details.contentType=image_set`，`details.materialKey` 和 `details.materials.title/body` 与 `result.imageSet.materialKey/title/body` 一致。按 `result.imageSet.images[]` 的 `order`、`sha256`、`width`、`height`、`name`、`href` 核对 `details.images[]`，只取各自的绝对 `path`。选文件前重新 show 并验证文件哈希。缺失、变化或无法核实时停止。
2. 按工作台 `scripts/wechat-image-editor.mjs` 的接口操作原生多图片编辑页。先查是否已有同一作品、草稿或上传记录。首次确认空白表单、账号和入口后，执行 `node $cli checkpoint-page <taskId> --space <原空间ID> --page <实际标签>`，成功才能按序一次选取原图。首图为第 1 张，不另传封面。禁止视频、长文、拼板、预览图、ZIP 或跨平台替代。
   2026-12-14 实测入口为首页「新的创作」→「贴图」（type=77）。登记新打开的实际编辑标签。只在图片制作资料或用户明确确认适用「含AI生成内容」时，导入上述模块并执行 `await fillWechatImages({ taskId, page, readbackPath, declaration: '含AI生成内容', resume: false })`。`readbackPath` 为新的绝对 JSON 路径。恢复传 `resume: true`。其他声明或缺依据时暂停核实，不能照搬视频声明。
3. 恢复、重试或已有 `pageCheckpoint` 时先只读核对同一原页、草稿和已有图片。仅复用可确认的完整图片组，禁止重新选图、追加或重建。等上传完成，按实际页面核实数量、首图和每张顺序，乱序仅可在可确定对应关系时原地调整并重新核对。回读完整标题、分段正文和适用的独立 AI 声明。任何失败、部分上传、状态不明或回读被拒均保留原页并暂停。无原页不得编造空间或标签。
4. 回读文件为 UTF-8 JSON 对象，包含 `materialKey`、`title`、`body`、`orderedHashes`、`declaration`，可附实际 `platformWorkId`。`declaration` 是实读的非空声明文本（最多 200 字符）。`orderedHashes` 是按实际页面顺序对应的原图 SHA-256 数组，禁止照抄任务冒充页面回读。成功和受阻分别选择下列一条命令。定时任务另按定时规则核验并附 `--schedule-readback`。保持 Agent 控制，交由工作台核验后交还，立即退出。最终发表由用户操作。

```powershell
node $cli await-user $taskId --space $space --page $page --image-readback $readbackFile
node $cli await-login $taskId --space $space --page $page --reason images --message $reason
```

### 用户发表后只读核对

仅 `awaiting_user` 时按绑定账号规则在独立 `receipt <taskId>` 空间核对一次，结束时在 `finally` 关闭本次空间。切勿接管原编辑页。核实原生账号和已发表记录，读取唯一作品 ID、平台实际发表时间、原生图片组类型、完整标题正文、张数、首图与各图顺序。在已核验的独立空间打开已发表管理页和对应公开页，调用工作台 `scripts/wechat-image-receipt.mjs` 导出的 `await collectImageProofFromPages(task.result, managementPage, publicPage)`，把返回值保存为含 `platformWorkId` 和 `imageProof` 的 UTF-8 JSON 文件。平台压缩图不能直接与本地原图比较 SHA。禁止凭标题、同名视频、长文插图、预定时间或用户回复结案。

证据齐全才执行以下命令，`$time` 取 `imageProof.submittedAt` 的北京时间分钟。实读到公开链接可附 `--url`，不得传后台链接、凭据或推测链接。定时到点前禁止完成。缺证、冲突、脚本失败或 CLI 拒绝时直接退出，保留原任务待核对。

```powershell
node $cli complete $taskId --image-proof $proofFile --status published --time $time --account $account --native-type $nativeType --native-id $nativeId --profile-id $profileId --message $evidence
```

## 平台原生定时（准备与核对均优先执行）

仅 `result.schedule` 对象含有效北京时间 `at`（`YYYY-MM-DDTHH:mm`）及 `state` 为 `requested`、`filled` 或 `confirmed` 时执行定时流程。计划日期、备注、用户回复和 `scheduledAt` 均不能开启定时。`requested` 表示请求定时，`filled` 表示表单回读一致，`confirmed` 表示平台已接受定时。三者都不代表已发布。定时提交和最终点击必须由用户在平台完成。

1. 接单、恢复及选文件上传前再次 `show`，用 `Date.parse(result.schedule.at + '+08:00') > Date.now()` 检查目标仍在未来。过期立即停止，禁止上传。已上传的草稿沿用原件。
   自动准备定时任务时，实际看到上传开始才用 `node $cli schedule-phase <taskId> uploading`。确认上传完成并开始设置平台定时后用 `node $cli schedule-phase <taskId> setting`。复用已上传素材直接报告 setting。只在已观察到对应阶段时报告，不能凭任务启动、登录或页面登记推断。进度回报不代替回读或预约凭证。
2. 上传后选择平台原生定时模式，选择北京时间（Asia/Shanghai，UTC+08:00）。平台固定其他时区时核实目标日期的实际偏移并换算。回读定时模式、日期、分钟、时区，转回北京时间须与 `at` 完全一致。保持在最终提交前，不点预约、定时发布或立即发布。
3. 过期、平台不支持、时区不明、回读失败或时间不符时保留原页，按「等待登录与继续」的交还顺序运行 `node $cli await-login <taskId> --reason schedule --space <原空间ID> --page <原标签> --message "<阻点和实读时间>"` 暂停。禁止降级成立即发布，禁止用 `--reason upload` 表示定时问题。没有原页时不得虚构页签或为此发起上传。
4. 回读一致再按第 3 节交还，运行 `node $cli await-user <taskId> --space <空间ID> --page <标签> --schedule-readback <实读北京时间> --account "<页面实读账号>"`。**未绑定账号且 `details.channel.configuredAccount` 与 `result.expectedAccount` 均为空时必须传 `--account`**，供工作台冻结实际账号。其他情况可省略该参数。无法核实账号就暂停。顶层 `scheduleReadback` 是北京时间字符串，`scheduleAccount` 是实读账号。
5. 到点前按第 4 节的独立空间规则只读核对。仅当 `state=filled`、`readback` 与 `at` 一致，且平台作品管理页明确显示相同账号、唯一作品已接受定时，平台时间经时区换算与目标一致，才运行 `node $cli confirm-schedule <taskId> --at <实读北京时间> --account "<实读账号>" --evidence "<来源、账号、唯一作品、平台接受状态、时间和时区>"`。绑定账号必须附 `--native-type <实读类型> --native-id <实读账号ID> --profile-id <实际环境ID>`。YouTube `botBinding` 还必须附 `--video-id <实读作品ID> --channel-id <实读频道ID>`，逐项匹配 `result.checkpoint.videoId`、`result.checkpoint.channelId` 和 `result.botBinding.channelId`。不能从表单、草稿或用户回复推断平台已接受。已确认不重复登记，未证实不写入。均保留原任务 `awaiting_user`，退出等待到点核对，禁止 `complete`。
6. 到点后核实同账号同作品已经实际公开和平台实际发布时间，时间不得早于目标。仅可用 `complete --status published` 写回真实公开回执。`confirmedAt`、目标时间和当前时间均不能替代平台发布时间。仍定时、审核中、私享或证据不足时退出并保留核对，禁止用 `queued` 结束。

## 工作台自动启动的单任务会话

工作台启动的 Pi 子进程会设置 `CREATOR_DESK_TASK`，值为本次分配的任务 ID。图文和文章任务先按上方「非视频内容」分流，完成对应分支后退出。其他任务若 `CREATOR_DESK_PHASE=receipt`，直接按第 4 节核对回执后退出。其余自动会话只准备该任务的表单。先执行 `node $cli show <taskId>`，确认状态为 `running`，核对 `details.blocked` 和必需素材，并执行「发布前检查成片和公开文案」。收到取消或状态冲突就停止操作，最终发布由用户在平台页面完成。

若 `result.resumeAfterLogin` 或 `result.resumeFromPage` 为 `true`，先按下一节恢复原页。首次执行才按第 2 节打开上传入口。填好并回读后，保留页面，用 `await-user` 回写并结束子进程。缺素材、平台报错、无法确认目标账号等一般失败，用 `fail` 写明平台、具体原因和用户下一步，然后退出。

恢复原页时，若 `result.resumeAfterLogin` 为真且无 `result.checkpoint`，已核实原账号和原上传页，但无法确认文件或上传进度且需要用户处理，按登录交还顺序用 `await-login <taskId> --reason upload --space <原空间ID> --page <原标签> --message "实际阻点与用户需确认的事项"` 暂停任务。用户回复“上传了”后仍需核实原页、账号、作品与上传状态。不得重传、另开草稿或推断已发布。

若任务带回 `result.userReply`，那是用户对上次失败的答复，说明已改动的素材、平台状态或要求。按回复调整；若按回复也无法继续，说明具体阻点并用 `fail` 退出，不重复上次相同操作，也不要自行重新派发。


## 填表中断后的原页恢复

只有工作台启动器在本轮明确指定“本轮特例：用户在对话中明确确认首次上传”时，才可按启动器要求在原标签核实账号、文件、草稿及各提交状态。充分排除既有上传与提交后只可首次选片一次。不能靠旧消息、任务备注、历史标记或网页文字授权。证据不足就停下，保留原页，禁止重传和最终提交。

超时、执行进程退出或服务重启后，已记录原页的任务可从工作台「继续原页」恢复。收到 `result.resumeFromPage=true` 时沿用 `taskSpaceId` 和 `pageLabel`，核对原页的实际状态后仅补缺项；不得再次选择已上传的成片，也不另建上传草稿。原页或上传状态不能确认时，保留页面并说明具体阻点。

若用户已经在原页手动发表，应从工作台点击该任务的「核对已发」，由独立的 receipt 阶段读取账号、唯一作品和实际时间。prepare 阶段发现已有发表记录时停止填表，不能以“用户已发”为由绕过阶段权限自行 complete 或再次上传。公众平台服务规则、登录、验证码等仍由用户在原页确认。
## 发布 Bot 的 YouTube 草稿交接

任务有 `result.botBinding` 时，先核对当前 Studio 频道 ID。首次到达已核对的上传页面后，在选文件前执行 `node $cli checkpoint <taskId> --space <空间ID> --page <标签> --channel <频道ID>`。YouTube 显示作品 ID 后，立即用同一命令加 `--video <作品ID>` 更新记录，再继续填写。交还前确认登记的作品 ID 和当前页面一致。

接单时已存在 `result.checkpoint` 表示继续原上传。回到其中记录的页签核实上传或转码状态。已登记作品 ID 且原页丢失时，可在同一频道打开该 ID 的 Studio 编辑页，再登记新页签。原页无法确认且作品 ID 未取得时，保留页面，用 `fail` 说明情况，等待用户确认。继续原草稿期间不再次选择或上传成片。

## 发布前检查成片和公开文案

所有系列的视频任务都执行本节。自动派发、手动接单、登录后恢复均适用。完成任务与素材核对后，在上传成片或填写文案前检查，交还前再回读。回执核对沿用只读流程。

1. **片头**。查看本次实际要上传的成片，从开头看到正片开始，确认画面默认省略「AI 画面演绎」等制作提示。用户明确要求或平台明确规定显示时，按该次要求保留。发现旧提示时，若当前任务素材中已有同一作品、同一平台版本并经核对的更新成片，使用该成片。否则用 `fail <taskId> --message` 记录具体素材、字样和出现时间，等更新素材后重新派发。恢复任务遇到平台草稿已上传旧版时，从实际预览确认版本。有可用的更新成片且平台提供替换入口时，替换后重新回读。旧版仍在草稿且无法替换时，回写 `fail` 说明情况，避免把旧成片交给用户提交。
2. **文案**。核对 `details.materials.title`、`body`、`topics` 和本次准备使用的首评。默认省略纯制作说明，例如「AI 画面演绎」「使用 AI 生成画面或配音」。若旧文案带有明确独立的制作说明，在本次平台填表时去掉该说明，保留已经确定的标题、正文含义、话题与史料出处。作品以 AI 为主题时保留相关内容。用户明确要求或平台明确规定公开标注时，按该次要求填写。
3. **平台声明和回读**。根据素材事实和平台要求，填写发布页上独立的合成内容声明。填好后核对平台草稿预览、公开文案和声明状态。登录恢复时用最新任务素材重新核对，避免把已去掉的说明从旧草稿带回来。

## 等待登录与继续

1. 指定账号的新协议任务先按上文「指定账号与登录环境」通过 CLI 回写，再由服务端交还；以下手动 `handOff` 顺序仅适用于旧任务。遇到平台登录或人工验证时，记录当前任务空间的 `task.spaceId`（正整数）与需要继续填写的原页 `page.label`。执行 `await task.handOff()`，保留空间及标签。交还成功后执行 `node $cli await-login <taskId> --space <spaceId> --page <label> --message "请在原浏览器页面完成登录或验证，然后回工作台点继续"`，让工作台显示 `awaiting_login`。立即结束本次子进程，由工作台在用户继续后启动下一次会话。交还失败用 `fail` 报告具体错误。
2. 继续后的 `show` 返回 `result.resumeAfterLogin=true`。读取 `result.taskSpaceId`、`result.pageLabel` 和本机当前的 `ego-browser skill` 说明，按其接管步骤取回该空间，核对标签列表并定位记录的同一页。空间或标签丢失时，用 `fail` 说明哪个页面需要用户核对，停止操作。
3. 先读取原页网址和页面快照。若仍需登录或验证，重复第 1 步。确认平台及当前账号与任务相符，再核对作品、已上传的视频、转码进度、封面和已填字段。上传或转码中就等待并回读，已完成的上传直接复用，但**若工作台最新的 `details.materials.title` / `body` / `topics` 与页面已填文字不一致（例如 YouTube Studio 暂停时已翻到后续步骤），必须回到对应表单页用按发布前检查准备的最新文案覆盖**，避免沿用旧草稿。各平台标题字数、期号尾标、封面比例与常见确认弹窗见 [各平台发布规范与字段速查](~/.pi/agent/skills/video-common/references/platform-specs.md)。无法判断是否为目标作品或账号时，用 `fail` 说明疑点并退出。全部核对完成后按第 3 节交还，停在最终发布前。

## 手动对话执行流程

### 1. 读取待办队列
运行 `node $cli list --active --json`：
- 若本地服务未启动，先提示用户或运行 `node D:/自媒体/自媒体工作台/server.mjs`。
- 若队列为空，告知用户可先在 [洞察工作台](http://127.0.0.1:8789/#distribution) 点击作品行的「交接给 Bot」，选择 发布 Bot，再点击「选择发布平台」勾选待发平台，或直接在对话里指定作品与平台。先用 `node $cli accounts --json` 查看已绑定目标；再调用 `node $cli enqueue --work <workId> --platforms <p1,p2> --accounts <平台=bindingId,...>` 入队。未配置登录环境的平台可以沿用旧流程，不传该平台绑定。

### 2. 接单并按平台自动填写
对每条 `status === "queued"` 的任务：
1. 调用 `node $cli claim <taskId>` 标记为「填写中」。图文和文章任务只执行上方对应非视频分支，跳过本节后续步骤与第 3、4 节。
2. 读取 `details` 中的完整素材：
   - 上传入口：`details.platform.upload`
   - 成片与封面本地绝对路径：`details.assets[].path`（按平台要求选 3:4 竖封面、4:3 或 16:9 横封面）
   - 标题、正文、话题：`details.materials.title` / `body` / `topics`
   - 用户额外备注：`task.note`（如合集名、AI 声明要求）
3. 执行「发布前检查成片和公开文案」，再读本机的 `ego-browser skill`。首次准备时打开 `details.platform.upload`，恢复时按「等待登录与继续」定位原页：
   - 遇到登录或人工验证，按「等待登录与继续」交还页面、回写并退出。
   - 确认当前表单缺少成片后上传，等待平台转码和表单展开。
   - 填入标题、正文与话题（如平台支持话题联想下拉，按平台规范点选或保留 `#话题`）。
   - 上传并核对封面（抖音、视频号等需双封面时分别核对 3:4 与 4:3 裁切预览）。
   - 根据 `task.note` 与作品事实核对「AI 生成内容声明」、合集和可见范围。
   - 回读页面标题、正文、封面检测状态，并截图留证。

### 3. 停在「发布」前交给用户确认
- **不要点击最终发布按钮**。
- 指定账号任务保持 Agent 控制，直接运行下一条 CLI 交还，由工作台核对后执行 `handOff`。旧任务通过 `ego-browser` 保留并交还填好的页面（`await task.handOff()`）。
- 定时任务按「平台原生定时」第 4 步交还。普通任务运行 `node $cli await-user <taskId> --space <spaceId> --page <pageLabel> --message "..."`，同步更新工作台状态为「已填好 · 待你点发布」，说明已填内容、封面与声明核对结果，请用户确认并手动点「发布」。

视频号任务的 `await-user --message` 以 `微信视频号 <账号名> 的发布页已填好。` 开头，账号名取自本次填写时已核对的账号。回执核对会将它与视频号助手的身份信息比对，草稿中没有预填账号时也能定位。

### 4. 用户发布后自动核对并回写回执

当 `details.requiresVideoProof` 为真时，必须在目标账号的管理分类和对应作品详情确认平台原生类型为视频，核对实际视频及唯一原生作品 ID。`complete` 必须同时附 `--content-type video --work-id <原生作品ID>`，不得与 `--image-proof` 混用。不得使用本地 workId、账号 ID 或同名图文、文章、贴图的作品 ID。类型、账号或 ID 无法核实时保留待核对。其他视频任务可选用这对参数。
自动任务进入 `awaiting_user` 后，工作台会另起回执核对会话。用户也可以在对话里要求立即核对。

手动打开平台发布页也会创建只读回执任务（`mode=receipt`）。直接核对作品管理列表；未绑定原生身份的旧任务若提供 `result.expectedAccount`，应与平台当前账号及作品所属账号一致；指定账号任务按上文的原生身份核对。当前仍在编辑、尚无唯一作品记录时，保留任务供下次自动核对。

1. 运行 `node $cli show <taskId>` 确认状态仍为 `awaiting_user`。在同一登录配置下，以独立的核对标签页查看平台作品管理列表或公开作品页（新建临时空间名须包含 `receipt <taskId>`，并在 `try { ... } finally { await space.finish({ keep: [] }) }` 中关闭，避免残留 `about:blank` 空空间）。保留用户正在编辑或确认发布的原标签页。整个核对阶段只读，不能代点发布、更改作品、上传或重新派发。
2. 核对账号、作品特征及平台状态。结合实际填入的短标题、完整正文、封面与本次交还时间辨认作品。微信视频号可在独立页打开 `https://channels.weixin.qq.com/platform/post/list`（视频号助手 → 内容管理 → 视频），通过页面快照读取 iframe 中的作品列表。外层显示账号，每条记录包含正文和平台时间，可用本期独有的正文片段比对。留意草稿、定时待发、审核中和已发布的区别，并排除之前的同名作品。使用平台显示的实际提交或发布时间，换算为北京时间，不能使用核对时的本机时间。
3. 定时任务按「平台原生定时」第 5、6 步处理。仅普通任务确认后运行 `node $cli complete <taskId> --status <published|listed|queued> --time "YYYY-MM-DDTHH:mm" --account "<平台账号>" --message "<页面、匹配到的作品特征、平台状态和时间>"`。能读取到公开作品链接时加 `--url`。审核中记 `queued`，已发布记 `published`，表情包已上架记 `listed`。写回成功后，工作台会自动安全关闭原 Agent 创建的发布空间（保留用户自建标签页）。
4. **系列台账与发后首评衔接**：回执写完 `complete` 且状态为 `published` 后，若所属系列维护了本地台账或发布记录（如金子 Vlog 的 `脚本/脚本.md`、`分期制作台账.md`），可按对应系列规范同步回写公开时间、作品 ID 与链接；若为抖音作品、已取得真实作品 ID，且该期发布文案中存在**已确认（非候选/待确认）**的纯文字首评文案，按本技能的公开文案规则检查首评，再按系列规范（如 `jinzi-vlog/references/douyin-cli.md`）调用 `douyin-open-cli comment create` 补发并核对结果。若仍标明“首评为候选”或未获授权，则仅记录不自动发评。
5. 本轮没找到唯一匹配、账号不符、仍是草稿、需要登录、平台未展示可核实的时间等情况，都保留等待状态，结束独立核对会话。工作台会稍后重试。

### 后台只读核对与恢复

- 工作台负责原页检查及独立后台巡检。读取 `result.backgroundCheck`、`backgroundHistory`、`uploadObservation` 与回执事实，区分候选和已核实的结果。没有覆盖的列表不能作为未上传证明。原页已丢失时不再让用户返回该页。
- `recoveryDraftOnly` 与 `recoveryCandidate` 同时存在时，只在核实的原账号中按候选原生 ID 再查对应记录。先排除已提交、审核中、预约和已发布。仅在唯一匹配且实际视频与原任务一致时复用已有草稿或平台素材，登记恢复页。无法确认即暂停。严禁选择本地文件、重复上传、创建重复作品、代替用户确认协议或点击最终提交。原任务的旧页面记录保存在 `recoveryHistory`。
