# 发布流程（维护者）

## 版本约定

- 语义化版本：`MAJOR.MINOR.PATCH`；当前处于 `0.x`，不兼容变更也可以升 `MINOR`。
- `package.json` 的 `version` 与 git tag 必须一致：`0.1.0` ↔ `v0.1.0`。
- 每个 release 对应 `CHANGELOG.md` 的一条记录。
- 安装文档和 `scripts/install.sh` / `scripts/install.ps1` 的默认版本要同步更新。

## 发布前检查

1. 工作树干净：`git status --short` 为空。
2. 测试通过：`node --test`（当前 49 个）。
3. 语法检查：`node --check index.js client.js lib/*.js`。
4. 隐私扫描：
   - 工作区：`git grep -n -I -E '真实用户名|真实主目录|token|PRIVATE KEY'`
   - 历史：`git log -S '<真实标识>' --oneline --all`
   - 确认没有把 `~/.dsh/dsh-link/state.json`、`audit.jsonl`、TLS 私钥、deploy key 提交进去。
5. 更新：
   - `package.json` `version`
   - `CHANGELOG.md`
   - `scripts/install.sh` / `scripts/install.ps1` 的默认 `vX.Y.Z`
   - `docs/DEPLOY.zh.md` 中的 tag 压缩包 URL
6. 如果协议、授予、审批或配置字段有不兼容变更，在 CHANGELOG 写升级说明。

## 发布步骤

```sh
# 1. 提交版本变更
git add -A
git commit -m "release: v0.3.0"

# 2. 打 tag
git tag -a v0.3.0 -m "DSH Link v0.3.0"

# 3. 推送 main 和 tag
git push origin main
git push origin v0.3.0
```

4. 打开 https://github.com/inkwindA/dsh-link/releases/new
   - 选择刚推的 tag；
   - 标题 `v0.3.0`；
   - 内容直接粘贴 CHANGELOG 对应条目；
   - 发布（公开仓库的 Release 会附带源码 zip/tar.gz）。

## 发布后验证

1. tag 压缩包可下载：
   `https://github.com/inkwindA/dsh-link/archive/refs/tags/v0.3.0.tar.gz`
2. 在一个**干净 profile** 里按 [DEPLOY.zh.md](DEPLOY.zh.md) 安装：
   - `plugin_manager install_bundle` 返回 `application: applied`；
   - Settings → 远程互联 出现；
   - `link_peers` 正常。
3. CI 绿：https://github.com/inkwindA/dsh-link/actions
4. 隐私复查：tag 对应提交里没有真实路径/密钥。

## 回滚

- tag 不移动、不覆盖；发布错了就发新的 patch 版本。
- 严重安全问题：先把 Release 标记为 pre-release 或删除 Release，再发修复版本；必要时在 SECURITY.md 发公告。

## 兼容性

- `package.json` 的 `engines.dsh` 声明最低 DSH 版本；升级 DSH API 依赖时同步修改。
- 当前最低：`>= 0.2.2-rc.5`。
