# 另一台机器安装流程（被控端）

目标：在第二台电脑上安装 DSH Link，把它配置成**被控端（host）**，然后从当前这台 Mac 配对过去。

插件仓库：https://github.com/inkwindA/dsh-link.git（Public）

通用部署流程见 [DEPLOY.zh.md](DEPLOY.zh.md)。

> 当前这台 Mac 已经是控制端（`role: client`）。下面的步骤都在**第二台机器**上执行，最后两步回到这台 Mac。

---

## 0. 前置条件

- 第二台机器已安装并能正常启动 **DeepSeek Harness**（建议使用标准 Desktop profile，与当前机器版本一致）。
- 两台机器都已加入同一个 **ZeroTier Private 网络**，并且第二台已在 ZeroTier Central 里 **Authorize**。
- 记下第二台机器的 **ZeroTier managed IP**，例如 `10.147.20.7`。
- 第二台机器的防火墙只放行 ZeroTier 接口上的 `47821/tcp`。

---

## 1. 把插件代码放到第二台机器

插件是一个本地目录，安装时会被 **link** 进 DSH profile，所以目录之后不能随便移动或删除。

任选一种方式：

### 方式 A：直接拷贝目录（最简单，不需要 GitHub 登录）

当前 Mac 上执行：

```sh
cd /path/to/dsh-link
git archive --format=tar.gz -o /tmp/dsh-link.tgz HEAD
```

然后把 `/tmp/dsh-link.tgz` 用 AirDrop、U 盘或局域网共享拷到第二台机器，解压到稳定位置：

```sh
mkdir -p ~/dsh-link
tar -xzf /tmp/dsh-link.tgz -C ~/dsh-link
```

Windows 上可以用资源管理器解压到例如 `C:\Users\you\dsh-link`。最终目录里应能看到 `package.json`。

### 方式 B：从 GitHub clone（Public）

```sh
git clone --depth 1 --branch v0.1.0 \
  https://github.com/inkwindA/dsh-link.git ~/dsh-link
```

仓库是 Public，不需要 GitHub 登录。

### 方式 C：从当前 Mac scp（两台机器都开了 SSH 时）

```sh
# 当前 Mac
git archive --format=tar.gz -o /tmp/dsh-link.tgz HEAD
scp /tmp/dsh-link.tgz you@10.147.20.7:/tmp/
# 第二台机器
mkdir -p ~/dsh-link && tar -xzf /tmp/dsh-link.tgz -C ~/dsh-link
```

> 不要把目录放在临时目录（`/tmp`、下载目录）里；DSH 安装的是指向该目录的链接，清理临时目录会让插件失效。

---

## 2. 安装到 DSH

在第二台机器的 DSH Web GUI：

1. 打开 **Plugins**（插件）页面；
2. 点 **Add plugin**（添加插件）；
3. 选择 `dsh-link` 目录（包含 `package.json` 的那一层）；
4. 确认 `@local/dsh-link` 行出现并处于启用状态。

如果页面没有安装入口，也可以在第二台机器的 DSH 会话里让 Agent 执行：

```
plugin_manager install_bundle target=/绝对路径/dsh-link
```

安装后插件默认是 `role: client`（不监听）。接着改配置。

> 新安装或更新代码后，如果 Plugins 页面或设置页没有立刻变化，刷新页面；仍没有就重启 DSH。

---

## 3. 配置成被控端

在第二台机器：

1. **Settings → 远程互联 → 配置**
2. 选择 **被控端** 卡片
3. **添加目录…** 选择要共享的工作区（例如项目目录）
4. 在 **监听地址** 下拉里选择这台机器的 **ZeroTier IP**（例如 `10.147.20.7`）
5. 点 **保存并应用**

端口 `47821`、TLS 自签名、默认授予 `read/write/sync`、任务开启、执行关闭都是默认值。

保存后插件会重启；回到 **概览** 确认：

- `listener` 是 **listening**
- 有证书指纹
- 工作区根显示为 available

如果监听地址下拉里没有 ZeroTier 地址：先确认 ZeroTier 已连接，然后刷新设置页。

---

## 4. 配对（回到当前 Mac）

1. 在第二台机器：**远程互联 → 被控端 → 生成配对码 → 复制配对信息**
2. 在当前这台 Mac：**远程互联 → Peer → 配对信息** 粘贴 → **配对**
3. 回到当前 Mac 的 **概览** 或 **Peer**，确认 peer 在线。

也可以用命令行：第二台机器 `/link pair`，当前 Mac `/link probe` + `/link add`。

---

## 5. 验证

在当前 Mac 的 Agent 里：

```
link_peers        # 应该看到第二台机器在线
link_roots        # 应显示它的工作区
link_list         # 列目录
link_read         # 读一个文件
```

先只读验证，再逐步放开 `write` / `sync` / `task`；`exec` 保持关闭，除非确实需要。

---

## 6. 安全清单

- ZeroTier 网络必须是 **Private**，只授权已知设备；
- 防火墙 / ZeroTier Flow Rules 只放行控制端到第二台机器的 `47821/tcp`；
- `listen.host` 只绑 ZeroTier 地址，**不要**用 `0.0.0.0` 或公网地址；
- 默认授予从 `[read]` 或 `[read, write, sync]` 开始，不要一开始给 `exec`；
- 配对信息包含一次性码，只通过可信渠道传给控制端；
- 设备丢失时：ZeroTier 移除设备 + 第二台机器 `/link revoke <peer>`。

---

## 7. 升级与卸载

**升级**

```sh
cd ~/dsh-link
git pull            # 或重新拷贝一份新目录
```

然后在 Plugins 里把 `@local/dsh-link` 关闭再开启，或重启 DSH。已配对 peer 和状态文件保留。

**卸载**

1. 当前 Mac 对第二台机器 `/link remove <peer> --yes`；
2. 第二台机器对控制端 `/link revoke <peer>`；
3. Plugins 里移除 `@local/dsh-link`；
4. 需要时删除 `~/.dsh/dsh-link/`（状态与审计）。

---

## 8. 常见问题

| 现象 | 处理 |
|---|---|
| Plugins 里没有 Add plugin | 用 Agent 的 `plugin_manager install_bundle`，或确认 DSH 版本支持本地插件 |
| 安装后设置页没有“远程互联” | 刷新页面；仍没有就重启 DSH |
| listener 显示 degraded / `EADDRNOTAVAIL` | 监听地址不是本机当前地址；确认 ZeroTier 已连接并在下拉里重选 |
| `EADDRINUSE` | 47821 被占用；在高级设置里换端口 |
| 配对码无效 / 过期 | 配对码 10 分钟有效且一次性；重新生成并重新复制配对信息 |
| 指纹不匹配 | 被控端证书变了；重新 probe / 重新配对 |
| peer 一直离线 | 第二台 DSH 是否在运行；ZeroTier 是否在线；防火墙是否放行 47821 |
| 控制端没有权限写 | 被控端配对时的 `grants.default` 不含 `write`；撤销后按新授予重新配对 |

---

## 9. 最短路径

```text
第二台机器：
  拷入 dsh-link 目录
  → Plugins → Add plugin → 选目录
  → Settings → 远程互联 → 配置 → 被控端
  → 添加目录 → 选 ZeroTier 地址 → 保存并应用
  → 被控端 → 生成配对码 → 复制配对信息

当前 Mac：
  Settings → 远程互联 → Peer → 粘贴配对信息 → 配对
  → link_roots / link_list 验证
```
