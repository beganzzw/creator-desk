# 微信表情开放平台

按[主流程](../SKILL.md)核对 `platform=stickers`、艺术家账号和唯一专辑名。按审核定稿核对表情、横幅、图标与介绍。没有视频或双封面不构成缺件。平台不支持原生定时，出现定时目标时停止并报告。提审和最终确认留给用户。

回执阶段只在独立空间读取同一专辑的实际状态与时间。平台明确显示审核中记 `queued`，确认已上架记 `listed`。审核通过待上架不能记为已上架，最近更新日期不能代替上架时间。缺少实证时保留待核对。

```powershell
node $cli complete $taskId --status listed --time $time --account $account --message $evidence
```

只在平台明确显示上架时间时执行。若有绑定，按主流程补全实读原生身份和登录环境。
