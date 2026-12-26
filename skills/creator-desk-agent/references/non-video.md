# 非视频内容 · 图文与文章

按[主流程](../SKILL.md)运行 `show` 和 `preflight`，确认 `content=non_video`。`task.platform` 是逻辑 key，`details.platform.id` 是基础平台。`accounts --platform` 可用两者，`enqueue --platforms xhs__article --accounts xhs__article=<bindingId>` 的绑定来自基础平台。`wechat__image_set` 及历史 `wechat` 贴图走[公众号贴图](wechat-image.md)。其余 `image_set` 和 `article` 只走本节和适用的[定时规则](schedule.md)。核实逻辑 key、`details.contentType`、`result.contentType`、`result.imageSet` 和冻结账号一致。冲突、未绑定或不支持即停，不能退回视频流程。包括 YouTube 图片帖子在内，统一用 `checkpoint-page`，不用视频 ID。

在工作台目录读 `agent/content-proof.mjs` 的 `contentRoutes[task.platform]`，按域名、编辑入口、管理分类、原生类型核实页面。入口为导航线索，实际没有对应功能就暂停。小红书上传图文与写长文、B站图片动态与专栏、知乎想法与文章、微信贴图与文章分别核对。不得根据任务标签、图片数量或同名标题推断平台类型。用 Pi 和 Ego 原生工具查看实际页面和操作控件。Ego nodejs 中导入工作台的 `scripts/content-editor.mjs`，`task` 取最新 show 的完整对象。以下 `page`、`row` 都是从实际页面提取的对象，禁止复制任务冒充页面证据。

1. `running` 时检查 `details.blocked`、审核、已发、定时和草稿。仅在原空间首次确认空编辑器后执行 `node $cli checkpoint-page $taskId --space $space --page $label`。重新 show。`page` 传 `{platform,contentType,nativeType,accountIdentity,spaceId,label,empty:true}`。`platform` 是基础平台，`nativeType` 为实际分类对应的入口表第 4 项，`accountIdentity` 为实读 `{nativeType,nativeId,profileId}`，其中 nativeType 是账号类型。`await contentFiles(task,page)` 返回按顺序验证的原图路径。只选一次，空数组不选。会话开始时已有登记或处于[恢复](recovery.md)时仅复用原页原稿，任何部分上传、无法排除重复或身份不明都停下。定时按[定时规则](schedule.md)先验未来时间，实报上传与设置阶段。
2. 按 `details.materials` 填完整标题、正文。只有一个文本框的图文用标题、两个换行、正文。文章按 Markdown 图片引用的位置插入对应原图，不公开本地路径。核实独立声明和可见范围。回读的 `page` 补 `{title,body,images,declaration,platformWorkId?}`。单框改传 `singleText`。有插图的文章改用 `bodyParts` 传按实际插图切开的全部文字段，保留空段。`images` 为页面按顺序读取的作品图片字节数组（每项 Uint8Array，排除头像和界面装饰），无图文章传 `[]`。用 `await collectContentReadback(task,page)` 生成回读。`platformWorkId` 仅填稳定作品 ID，不用临时草稿号。定时另附 `--schedule-readback`。保持 Agent 控制，由工作台交还，最终发布或定时提交由用户点击。受阻按 `await-login --reason images` 或 `--reason schedule` 保留原页。
3. `awaiting_user` 时按绑定 Profile 创建独立 `receipt <taskId>` 空间，仅读一次，finally 关闭本次空间。到点前仅按[定时规则](schedule.md) `confirm-schedule`。核实唯一管理记录 `row` 和对应公开详情 `page`，两者各自实读 `{platform,contentType,nativeType,accountIdentity,platformWorkId,account,status}`，须均公开 `published`。`row.submittedAt` 为实际发表的北京时间分钟，详情页有时间也传入核对。`page` 另按第 2 步提供完整文字和图片字节。`await collectContentProof(task,row,page)` 返回 `{contentType,platformWorkId,imageProof}`。证据不足、身份冲突或 CLI 拒绝时直接退出待核对，禁止替代提交。

将各步返回对象分别用 `writeFile` 以 UTF-8 JSON 保存到本任务本次尝试的新文件，按当前阶段选择一条命令。定时交还时在同一条命令追加定时参数。仅有实读公开链接时附 `--url`。

```powershell
node $cli await-user $taskId --space $space --page $label --image-readback $readbackFile
node $cli complete $taskId --image-proof $proofFile --status published --time $time --account $account --native-type $nativeType --native-id $nativeId --profile-id $profileId --message $evidence
```
