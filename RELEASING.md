# 发布更新

GitHub `main` 保存源码。npm 的 `latest` 指向用户执行 `npm install -g creator-desk` 时得到的版本。每次公开更新，使用同一份源码构建、验证和发布 `.tgz`，并用 Git 标签标记对应提交。

## 准备版本

在源码目录使用 Node.js 24 或更新版本。兼容的新功能升级次版本，兼容的修复升级补丁版本。维护者先更新 `package.json` 和 `package-lock.json` 的版本号，可用 `npm version minor --no-git-tag-version` 或 `npm version patch --no-git-tag-version`。同一版本只需升级一次。

```sh
npm ci
npm run release:check
```

检查会核对压缩包的完整文件清单，在临时全局前缀安装该包，并用空工作区、独立数据库、缓存和端口实测首次构建、启动、API 和停止。成功后会输出 `dist/creator-desk-<版本>.tgz` 的路径及 SHA-512 integrity。发布前另行核对此次改动涉及的平台或交互行为。审核 `git diff` 和暂存文件，只提交公开代码与说明。

## 发布到 npm 和 GitHub

以下以 `1.1.0` 为例。先提交已验证的源码，确认 `git status --short` 为空。重新运行 `npm run release:check` 可从该提交生成最终压缩包。确认 npm 和 GitHub 登录的身份后执行公开发布。若 npm 要求二次验证，按官方页面完成授权。

```sh
npm whoami --registry=https://registry.npmjs.org/
npm publish ./dist/creator-desk-1.1.0.tgz --access public --registry=https://registry.npmjs.org/
npm view creator-desk@latest version dist.integrity --prefer-online --registry=https://registry.npmjs.org/
```

等到 `latest` 等于目标版本，并将远端 `dist.integrity` 与本地检查输出逐字比对。npm 已接受请求但 `latest` 仍显示旧版时，稍后重新查询。中断后先检查目标版本是否已经公开，避免重复发布同一版本。

```sh
git tag -a v1.1.0 -m "creator-desk 1.1.0"
git push --atomic origin main v1.1.0
gh release create v1.1.0 --verify-tag --title "creator-desk 1.1.0" --generate-notes
```

最后核对 GitHub Release、标签对应的提交和 npm 官方安装。用一个新的临时前缀验证安装时，可以执行 `npm install -g --prefix <临时前缀> creator-desk@1.1.0 --registry=https://registry.npmjs.org/`，再运行该前缀内的 `creator-desk --help`。

## 已安装用户更新

```sh
creator-desk status
creator-desk stop
npm install -g creator-desk@latest --registry=https://registry.npmjs.org/
creator-desk
```

等活动任务结束、服务成功停止后再更新。沿用原工作区与数据库即可保留作品、计划和回执。使用其他工作目录启动时，可通过 `CREATOR_DESK_WORKSPACE` 指定原工作区。

### 本地开发与部署：临时目录和备份轮换（Python 3.13）

在源码根目录执行，不需要安装后台任务。只管理通过该入口运行的前台命令，不扫描其他临时目录。

```powershell
python -B scripts/local-maintenance.py status
python -B tests/local-maintenance.py
python -B scripts/local-maintenance.py test node --test tests/frontend-cache.test.mjs
```

`test` 将临时目录、预览库和前端缓存放到本次专属目录，正常退出（含测试失败）后自动清理。测试命令必须自行使用隔离端口、等待子进程结束，不能连接正式服务写入；报告和截图先导出到 `data/qa`。这不是权限沙箱。

正式部署前检查空闲、备份要替换的程序文件，准备一个已审核的前台部署及验收脚本。用 `python -B scripts/local-maintenance.py deploy pwsh -NoProfile -File $验收部署脚本` 执行。入口为本仓库 `data/desk.sqlite` 创建在线快照，传递 `DESK_BACKUP`（只读使用）和 `DESK_RUN_DIR`（仅临时文件）。脚本必须复核服务空闲与数据库身份，保护回滚文件、比对数据、验证正式页面，未通过时以非零退出。成功才清理暂存并将 `data/deployment-backups/managed.json` 中的受管快照轮换至最近三份；不删除手工文件。失败保留现场和额外快照，异常锁与未登记文件需人工核对，不批量删除。前端沿用原有租约回收，运行、预备更新、保护期内构建和上一可用版本均受保护。
