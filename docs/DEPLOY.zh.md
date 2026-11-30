# 部署指南（其他用户）

面向第一次部署 DSH Link 的用户。目标：用固定目录、固定版本、固定步骤安装，避免“能跑但下次找不到目录”的问题。

## 1. 适用范围与兼容性

| 项 | 要求 |
|---|---|
| DSH | `>= 0.2.2-rc.5`（`engines.dsh` 已声明） |
| Node | `>= 20`（DSH 自带，无需单独安装） |
| 操作系统 | macOS / Windows / Linux |
| 网络 | ZeroTier / WireGuard / 可信局域网；插件不自带公网穿透 |
| 安装方式 | 本地目录 + DSH Plugins → Add plugin；不走 npm 发布 |
| 运行时依赖 | 无第三方依赖，只用 Node 内置模块 |

> 插件目录会被 link 进 DSH profile。**安装后不要移动、重命名或删除该目录**，否则插件失效。

## 2. 标准安装（推荐）

### 2.1 放到稳定目录

macOS / Linux：

```sh
git clone --depth 1 --branch v0.3.0 \
  https://github.com/inkwindA/dsh-link.git \
  ~/.dsh/plugins/dsh-link
```

也可以使用仓库自带脚本：

```sh
curl -fsSL https://raw.githubusercontent.com/inkwindA/dsh-link/main/scripts/install.sh \
  -o /tmp/dsh-link-install.sh
sh /tmp/dsh-link-install.sh
```

Windows PowerShell：

```powershell
git clone --depth 1 --branch v0.3.0 `
  https://github.com/inkwindA/dsh-link.git `
  "$HOME\.dsh\plugins\dsh-link"
```

或：

```powershell
irm https://raw.githubusercontent.com/inkwindA/dsh-link/main/scripts/install.ps1 `
  -OutFile "$env:TEMP\dsh-link-install.ps1"
& "$env:TEMP\dsh-link-install.ps1"
```

没有 git 时，用 tag 压缩包：

```sh
mkdir -p ~/.dsh/plugins
curl -L https://github.com/inkwindA/dsh-link/archive/refs/tags/v0.3.0.tar.gz -o /tmp/dsh-link.tgz
tar -xzf /tmp/dsh-link.tgz -C ~/.dsh/plugins
mv ~/.dsh/plugins/dsh-link-0.1.0 ~/.dsh/plugins/dsh-link
```

Windows 下载 `https://github.com/inkwindA/dsh-link/archive/refs/tags/v0.3.0.zip`，解压后重命名为 `dsh-link`，放到 `%USERPROFILE%\.dsh\plugins\dsh-link`。

**不要**放在 `/tmp`、下载目录或桌面临时位置。

### 2.2 安装进 DSH

1. 打开 DSH Web GUI → **Plugins**
2. 点 **Add plugin**
3. 选择 `dsh-link` 目录（包含 `package.json` 的那一层）
4. 确认 `@local/dsh-link` 行出现并启用

如果当前 DSH 没有 Add plugin 入口，让 Agent 执行：

```
plugin_manager install_bundle target=/绝对路径/dsh-link
```

不要手工编辑 profile 的 `package.json` 或 `cordis.patch.yml`；`install_bundle` 会处理。

### 2.3 验证

- Plugins 里 `@local/dsh-link` 状态为启用；
- Settings 里出现 **远程互联**；
- 新会话里 `link_peers` 返回 “No peers are paired”（默认是控制端，正常）。

安装/更新后如果界面没变化，刷新页面；仍没有就重启 DSH。

## 3. 配置

### 3.1 控制端（推荐用设置页）

Settings → **远程互联** → **配置** → 选 **控制端** → 保存并应用。

控制端不需要监听。到 **Peer** 页配对：

- 被控端复制 `dshlink://pair?...` 配对信息；
- 控制端粘贴 → **配对**。

### 3.2 被控端（推荐用设置页）

Settings → **远程互联** → **配置** → 选 **被控端**：

1. **添加目录…** 选工作区；
2. **监听地址** 选 ZeroTier / WireGuard / 局域网地址；
3. **保存并应用**；
4. 回 **概览** 确认 listener = listening，并有证书指纹；
5. 到 **被控端** 页生成配对码 → **复制配对信息**，交给控制端。

默认值：端口 `47821`、TLS 自签名、授予 `read/write/sync`、任务开启、执行关闭。

### 3.3 无界面 / 自定义 profile（YAML）

```yaml
- insert:
    - id: dsh-link
      name: '@local/dsh-link'
      config:
        role: host
        deviceName: office-mac
        listen:
          host: 10.147.20.7
          port: 47821
        tls:
          mode: self-signed
        workspaceRoots:
          - /path/to/project
        grants:
          default: [read, write, sync, session, session.send]
          requireApproval: [exec]
        exec:
          enabled: false
```

- `listen.host` 必须是本机一个具体 IP，不能是 `0.0.0.0`；
- 非 loopback + `tls.mode: off` 会被拒绝，除非显式 `allowInsecure: true`（不推荐）；
- `grants` 在配对时固化；改权限要先 `/link revoke` 再重新配对。

### 3.4 远程对话（0.2.0+）

侧栏会出现全局 **远程对话** 面板：选主机 → 选会话 → 查看记录 → 继续发消息。

- Host 的 `grants.default` 必须包含 `session`（列会话/读记录）和 `session.send`（发消息）；这两个授予在**配对时固化**。
- 已有 peer：先在被控端 `/link revoke <peer>`，改授予后重新配对。
- 只列出 cwd 位于 `workspaceRoots` 内的顶层会话；子代理会话不暴露。
- 打开已保存（cold）的会话时，Host 的 session controller 会按记录恢复它；工具审批仍留在被控端，控制端不能审批。
- 只读：只给 `session`，不要给 `session.send`；发送会被拒绝。
- 读取对端对话是敏感权限；只给可信控制端。

### 3.5 一键共享单条会话（0.3.0+）

不想开放整个工作区的会话列表时，用单条共享：

1. 被控端打开要共享的会话，点标题栏的 **共享**；
2. 插件生成并复制 `dshlink://session?peer=...&token=...`，默认 **可继续 / 24 小时**；
3. 控制端点侧栏 **远程对话**，把链接粘贴到输入框，点 **打开**；
4. 只读或可写由共享时的模式决定；控制端不能越过该模式。

安全边界：

- 令牌只对一条会话生效，并绑定到创建时选择的控制端；其他 peer 不能兑换。
- 令牌在 `shares.json` 里只存哈希；链接本身是 bearer secret，只通过可信渠道传递。
- 默认 24 小时过期；被控端 Settings → 远程互联 → **共享** 可撤销。
- 不需要给控制端 `session` / `session.send` 全局授予；单条共享独立于宽授予。
- 被控端标题栏的“共享”使用最近配对的控制端；多控制端场景请先在设置里确认信任列表。
- 工具审批仍在被控端完成；控制端不能代批。
- 默认模式与 TTL 可在配置里改：

```yaml
share:
  defaultMode: write   # 或 read
  ttlMs: 86400000      # 24h
```

## 4. 安全基线

- ZeroTier 使用 **Private** 网络，只授权已知设备；
- 防火墙 / Flow Rules 只放行控制端到被控端的 `47821/tcp`；
- 被控端 `listen.host` 只绑 ZeroTier/WireGuard 地址；
- 从 `read` 或 `read/write/sync` 开始，不要默认给 `exec`；
- 配对信息包含一次性码，只通过可信渠道传递；
- 被控端 DSH 必须保持运行；睡眠/退出/断网会让 peer 离线；
- 设备丢失：ZeroTier 移除设备 + 被控端 `/link revoke <peer>`。

## 5. 升级

```sh
cd ~/.dsh/plugins/dsh-link
git fetch --tags
git checkout v0.3.0        # 换成目标版本
```

然后在 Plugins 里把 `@local/dsh-link` 关闭再开启，或重启 DSH。配置和已配对 peer 保留；协议有不兼容变更时按 release note 重新配对。

版本记录见 [CHANGELOG.md](../CHANGELOG.md)。

## 6. 卸载

1. 控制端对每个被控端 `/link remove <peer> --yes`；
2. 被控端对每个控制端 `/link revoke <peer>`；
3. Plugins 里移除 `@local/dsh-link`；
4. 删除 `~/.dsh/plugins/dsh-link` 和 `~/.dsh/dsh-link/`（状态/审计）。

## 7. 故障排查

| 现象 | 处理 |
|---|---|
| Plugins 里没有 Add plugin | 用 Agent 的 `plugin_manager install_bundle`；仍不行则当前 profile 不支持本地插件 |
| 安装被 `engines.dsh` 阻止 | 升级 DSH 到 `>= 0.2.2-rc.5` |
| 设置页没有“远程互联” | 刷新页面；再不行重启 DSH |
| listener degraded / `EADDRNOTAVAIL` | 监听地址不是本机当前地址；确认 ZeroTier 已连接并重选 |
| `EADDRINUSE` | 47821 被占用；高级设置里换端口 |
| 配对码无效 / 过期 | 10 分钟一次性；重新生成并复制配对信息 |
| 指纹不匹配 | 被控端证书变了；重新 probe / 重新配对 |
| 控制端没有写权限 | 配对时的 `grants.default` 不含 `write`；撤销后重新配对 |
| peer 离线 | 被控端 DSH 是否运行、ZeroTier 是否在线、47821 是否放行 |
| 移动目录后插件失效 | 目录是 link 安装源；移回原路径或重新安装 |

## 8. 相关文档

- [另一台机器安装流程](INSTALL.zh.md)
- [中文使用手册](MANUAL.zh.md)
- [安全模型](../SECURITY.md)
- [发布流程](RELEASE.zh.md)
