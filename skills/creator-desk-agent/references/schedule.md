# 平台原生定时

仅 `result.schedule` 对象含有效北京时间 `at`（`YYYY-MM-DDTHH:mm`）及 `state` 为 `requested`、`filled` 或 `confirmed` 时执行定时流程。计划日期、备注、用户回复和 `scheduledAt` 均不能开启定时。`requested` 表示请求定时，`filled` 表示表单回读一致，`confirmed` 表示平台已接受定时。三者都不代表已发布。若 `preflight` 报 `invalid_schedule`，停止并核对原任务。定时提交和最终点击必须由用户在平台完成。

1. 接单、恢复及选文件上传前再次 `show` 和 `preflight`，用 `Date.parse(result.schedule.at + '+08:00') > Date.now()` 检查目标仍在未来。过期立即停止，禁止上传。已上传的草稿沿用原件。
   自动准备定时任务时，实际看到上传开始才用 `node $cli schedule-phase <taskId> uploading`。确认上传完成并开始设置平台定时后用 `node $cli schedule-phase <taskId> setting`。复用已上传素材直接报告 setting。只在已观察到对应阶段时报告，不能凭任务启动、登录或页面登记推断。进度回报不代替回读或预约凭证。
2. 上传后选择平台原生定时模式，选择北京时间（Asia/Shanghai，UTC+08:00）。平台固定其他时区时核实目标日期的实际偏移并换算。回读定时模式、日期、分钟、时区，转回北京时间须与 `at` 完全一致。保持在最终提交前，不点预约、定时发布或立即发布。
3. 过期、平台不支持、时区不明、回读失败或时间不符时保留原页，按[等待登录与继续](recovery.md)的交还顺序运行 `node $cli await-login <taskId> --reason schedule --space <原空间ID> --page <原标签> --message "<阻点和实读时间>"` 暂停。禁止降级成立即发布，禁止用 `--reason upload` 表示定时问题。没有原页时不得虚构页签或为此发起上传。
4. 回读一致再按[主流程](../SKILL.md)交还，运行 `node $cli await-user <taskId> --space <空间ID> --page <标签> --schedule-readback <实读北京时间> --account "<页面实读账号>"`。**未绑定账号且 `details.channel.configuredAccount` 与 `result.expectedAccount` 均为空时必须传 `--account`**，供工作台冻结实际账号。其他情况可省略该参数。无法核实账号就暂停。顶层 `scheduleReadback` 是北京时间字符串，`scheduleAccount` 是实读账号。视频号视频同时附 `--message "微信视频号 $account 的发布页已填好。请核对后手动提交定时。"`，账号名与实读值一致。图文、文章、公众号贴图在同一命令附 `--image-readback`。
5. 到点前按[主流程](../SKILL.md)的独立空间规则只读核对。`wait_schedule` 直接退出。仅当 `route=confirm_schedule`、`state=filled`、`readback` 与 `at` 一致，且平台作品管理页明确显示相同账号、唯一作品已接受定时，平台时间经时区换算与目标一致，才运行 `node $cli confirm-schedule <taskId> --at <实读北京时间> --account "<实读账号>" --evidence "<来源、账号、唯一作品、平台接受状态、时间和时区>"`。绑定账号必须附 `--native-type <实读类型> --native-id <实读账号ID> --profile-id <实际环境ID>`。YouTube `botBinding` 还必须附 `--video-id <实读作品ID> --channel-id <实读频道ID>`，逐项匹配 `result.checkpoint.videoId`、`result.checkpoint.channelId` 和 `result.botBinding.channelId`。不能从表单、草稿或用户回复推断平台已接受。已确认不重复登记，未证实不写入。均保留原任务 `awaiting_user`，退出等待到点核对，禁止 `complete`。
6. 到点后核实同账号同作品已经实际公开和平台实际发布时间，时间不得早于目标。仅可用 `complete --status published` 写回真实公开回执。`confirmedAt`、目标时间和当前时间均不能替代平台发布时间。仍定时、审核中、私享或证据不足时退出并保留核对，禁止用 `queued` 结束。
