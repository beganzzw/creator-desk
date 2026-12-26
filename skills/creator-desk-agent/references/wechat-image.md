# 微信公众号纯图片任务

自动准备、手动接单、恢复及回执都按[主流程](../SKILL.md)先运行 `show` 和 `preflight`，确认 `content=wechat_image_set`。仅 `wechat__image_set` 或历史 `wechat` 贴图走本节，必须有冻结的 `result.accountBinding`、`result.contentType=image_set` 及 `result.imageSet`。禁止套用视频准备、首次上传特例、恢复及通用回执流程。无绑定或类型冲突即停止。历史视频任务沿用原任务类型。

## 准备与原页恢复

1. 仅在 `running` 时使用工作台核验的 `result.taskSpaceId`、`pageLabel` 和绑定 Profile，实读原生身份。核对 `details.blocked` 为空、`details.contentType=image_set`，`details.materialKey` 和 `details.materials.title/body` 与 `result.imageSet.materialKey/title/body` 一致。按 `result.imageSet.images[]` 的 `order`、`sha256`、`width`、`height`、`name`、`href` 核对 `details.images[]`，只取各自的绝对 `path`。选文件前重新 show 并验证文件哈希。缺失、变化或无法核实时停止。
2. 按工作台 `scripts/wechat-image-editor.mjs` 的接口操作原生多图片编辑页。先查是否已有同一作品、草稿或上传记录。首次确认空白表单、账号和入口后，执行 `node $cli checkpoint-page <taskId> --space <原空间ID> --page <实际标签>`，成功才能按序一次选取原图。首图为第 1 张，不另传封面。禁止视频、长文、拼板、预览图、ZIP 或跨平台替代。
   2026-12-14 实测入口为首页「新的创作」→「贴图」（type=77）。登记新打开的实际编辑标签。只在图片制作资料或用户明确确认适用「含AI生成内容」时，导入上述模块并执行 `await fillWechatImages({ taskId, page, readbackPath, declaration: '含AI生成内容', resume: false })`。`readbackPath` 为新的绝对 JSON 路径。恢复传 `resume: true`。其他声明或缺依据时暂停核实，不能照搬视频声明。
3. [恢复](recovery.md)、重试或会话开始时已有 `pageCheckpoint` 时先只读核对同一原页、草稿和已有图片。仅复用可确认的完整图片组，禁止重新选图、追加或重建。等上传完成，按实际页面核实数量、首图和每张顺序，乱序仅可在可确定对应关系时原地调整并重新核对。回读完整标题、分段正文和适用的独立 AI 声明。任何失败、部分上传、状态不明或回读被拒均保留原页并暂停。无原页不得编造空间或标签。
4. 回读文件为 UTF-8 JSON 对象，包含 `materialKey`、`title`、`body`、`orderedHashes`、`declaration`，可附实际 `platformWorkId`。`declaration` 是实读的非空声明文本（最多 200 字符）。`orderedHashes` 是按实际页面顺序对应的原图 SHA-256 数组，禁止照抄任务冒充页面回读。成功和受阻分别选择下列一条命令。定时任务按[定时规则](schedule.md)核验，交还附 `--schedule-readback`，定时受阻用 `--reason schedule`。保持 Agent 控制，交由工作台核验后交还，立即退出。最终发表由用户操作。

```powershell
node $cli await-user $taskId --space $space --page $page --image-readback $readbackFile
node $cli await-login $taskId --space $space --page $page --reason images --message $reason
```

## 用户发表后只读核对

仅 `awaiting_user` 时按绑定账号规则在独立 `receipt <taskId>` 空间核对一次，结束时在 `finally` 关闭本次空间。切勿接管原编辑页。核实原生账号和已发表记录，读取唯一作品 ID、平台实际发表时间、原生图片组类型、完整标题正文、张数、首图与各图顺序。在已核验的独立空间打开已发表管理页和对应公开页，调用工作台 `scripts/wechat-image-receipt.mjs` 导出的 `await collectImageProofFromPages(task.result, managementPage, publicPage)`，把返回值保存为含 `platformWorkId` 和 `imageProof` 的 UTF-8 JSON 文件。平台压缩图不能直接与本地原图比较 SHA。禁止凭标题、同名视频、长文插图、预定时间或用户回复结案。

证据齐全才执行以下命令，`$time` 取 `imageProof.submittedAt` 的北京时间分钟。实读到公开链接可附 `--url`，不得传后台链接、凭据或推测链接。定时到点前只按[定时规则](schedule.md)核对预约，禁止完成。缺证、冲突、脚本失败或 CLI 拒绝时直接退出，保留原任务待核对。

```powershell
node $cli complete $taskId --image-proof $proofFile --status published --time $time --account $account --native-type $nativeType --native-id $nativeId --profile-id $profileId --message $evidence
```
