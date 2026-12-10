---
name: creator-desk-agent
description: 处理本机「洞察」工作台的待发任务。用 ego-browser 填好发布页，交还给用户提交，随后在独立页面核对平台回执。
---

# 洞察工作台 Agent

使用本技能同目录的 `scripts/desk_queue.mjs` 读写任务。工作台启动的会话会设置 `CREATOR_DESK_SKILL_DIR` 和 `CREATOR_DESK_URL`。手动会话中按实际加载的 `SKILL.md` 所在目录定位脚本，在作品工作区运行 `creator-desk start --no-open` 可启动服务。

```powershell
$skillDir = $env:CREATOR_DESK_SKILL_DIR
if (!$skillDir) { $skillDir = Read-Host '输入当前 SKILL.md 所在目录的完整路径' }
$cli = Join-Path $skillDir 'scripts/desk_queue.mjs'
```

## 读取任务

- 自动会话执行 `node $cli show $env:CREATOR_DESK_TASK`。只处理分配的任务。`CREATOR_DESK_PHASE=receipt` 时直接进入回执核对。
- 手动会话执行 `node $cli list --active`，用 `node $cli show <taskId>` 核对指定任务。根据用户要求可用 `enqueue --work <workId> --platforms <p1,p2>` 入队，对准备处理的 `queued` 任务执行 `claim <taskId>`。
- 准备表单前确认任务为 `running`。读取 `details.blocked`、平台账号和作品管理页，已有发布或审核记录时停止。读取 `details.platform.upload`、`details.assets[].path`、`details.materials` 以及任务备注，确认素材齐全后执行下列发布前检查。

## Pi 发布 Bot 的 YouTube 草稿交接

任务有 `result.botBinding` 时，先核对当前 Studio 频道 ID。首次到达已核对的上传页面后，在选文件前执行 `node $cli checkpoint <taskId> --space <空间ID> --page <标签> --channel <频道ID>`。YouTube 显示作品 ID 后，立即用同一命令加 `--video <作品ID>` 更新记录，再继续填写。交还前确认登记的作品 ID 和当前页面一致。

接单时已存在 `result.checkpoint` 表示继续原上传。回到其中记录的页签核实上传或转码状态。已登记作品 ID 且原页丢失时，可在同一频道打开该 ID 的 Studio 编辑页，再登记新页签。原页无法确认且作品 ID 未取得时，保留页面，用 `fail` 说明情况，等待用户确认。继续原草稿期间不再次选择或上传成片。

## 发布前检查成片和公开文案

所有系列的视频任务都执行本节。自动派发、手动接单、登录后恢复均适用。完成任务与素材核对后，在上传成片或填写文案前检查，交还前再回读。回执核对沿用只读流程。

1. **片头**。查看本次实际要上传的成片，从开头看到正片开始，确认画面默认省略「AI 画面演绎」等制作提示。用户明确要求或平台明确规定显示时，按该次要求保留。发现旧提示时，若当前任务素材中已有同一作品、同一平台版本并经核对的更新成片，使用该成片。否则用 `fail <taskId> --message` 记录具体素材、字样和出现时间，等更新素材后重新派发。恢复任务遇到平台草稿已上传旧版时，从实际预览确认版本。有可用的更新成片且平台提供替换入口时，替换后重新回读。旧版仍在草稿且无法替换时，回写 `fail` 说明情况，避免把旧成片交给用户提交。
2. **文案**。核对 `details.materials.title`、`body`、`topics` 和本次准备使用的首评。默认省略纯制作说明，例如「AI 画面演绎」「使用 AI 生成画面或配音」。若旧文案带有明确独立的制作说明，在本次平台填表时去掉该说明，保留已经确定的标题、正文含义、话题与史料出处。作品以 AI 为主题时保留相关内容。用户明确要求或平台明确规定公开标注时，按该次要求填写。
3. **平台声明和回读**。根据素材事实和平台要求，填写发布页上独立的合成内容声明。填好后核对平台草稿预览、公开文案和声明状态。登录恢复时用最新任务素材重新核对，避免把已去掉的说明从旧草稿带回来。

## 填写与交还

1. 阅读当前安装的 `ego-browser` 技能。首次执行时打开任务给出的上传入口。若 `result.resumeAfterLogin=true`，先用 `result.taskSpaceId` 取回原空间，定位 `result.pageLabel`，核对平台、账号、作品、已填字段和上传进度，按发布前检查结果更新旧草稿。
2. 遇到登录、扫码或验证码时记录当前空间 ID 和原标签，执行 `await task.handOff()`。交还成功后用 `await-login <taskId> --space <spaceId> --page <label> --message "请在原页面完成验证，然后回工作台继续"` 回写并退出。
3. 确认目标账号后，按平台要求补齐成片、封面、标题、正文、话题，以及用户指定的合集、可见范围和 AI 声明。等待已有上传或转码完成，逐项回读核对。无法确认账号、原页、素材或填写结果时，用 `fail <taskId> --message "具体原因"` 回写并退出。
4. 保留页面并执行 `await task.handOff()`，用 `await-user <taskId> --space <spaceId> --page <label> --message "已核对的内容和待用户确认事项"` 回写。最终的发布、投稿、发表或预约发布均由用户操作。

视频号任务的 `await-user --message` 以 `微信视频号 <账号名> 的发布页已填好。` 开头，账号名取自本次填写时已核对的账号。回执核对会将它与视频号助手的身份信息比对，草稿中没有预填账号时也能定位。

## 核对回执

手动打开平台发布页也会创建只读回执任务（`mode=receipt`）。直接核对作品管理列表；若任务提供 `result.expectedAccount`，应与平台当前账号及作品所属账号一致。当前仍在编辑、尚无唯一作品记录时，保留任务供下次自动核对。

1. 用 `show <taskId>` 确认状态仍是 `awaiting_user`。在同一登录配置中新开独立核对页，只读查看作品管理列表或公开作品页（新建空间名须包含 `receipt <taskId>`，并在 `try { ... } finally { await space.finish({ keep: [] }) }` 中关闭）。保留用户已有标签与编辑内容。
2. 核对平台、账号、唯一匹配的作品内容、平台状态及实际提交或发布时间。视频号可使用 `scripts/channels_receipt.mjs`，按任务提示在独立页读取账号及作品行。比对该行的独有正文、话题、管理动作与平台时间，区分审核、草稿、定时和已发表作品。
3. 证据齐全时使用 `complete <taskId> --status <published|listed|queued> --time "YYYY-MM-DDTHH:mm" --account "平台显示的账号" --message "核对页、作品匹配依据、平台状态和实际时间"`。时间换算为北京时间。有可见的公开作品链接时加 `--url`。写回成功后，工作台会自动关闭原 Agent 创建的发布空间（保留用户自建标签页）。
4. 证据不足、需登录或任务状态已变化时退出，交由工作台稍后调度。只关闭本次新开的核对页。所有写回均使用本技能 CLI。
