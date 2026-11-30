# 远程工作区互联（DSH Link）

DSH Link 把一台 DSH 变成可被另一台 DSH 安全访问的“工作区端”。

完整的分步使用手册见 [MANUAL.zh.md](MANUAL.zh.md)。Web GUI 的 **Settings → 远程互联** 提供配对、审批、配置和审计页面。控制端（`role: client`）不监听任何端口；工作区端（`role: host`）只绑定一个明确的 IP 地址，并在本机执行路径限制、授权、审批和审计。

## 功能

### 文件访问

`link_list`、`link_read`、`link_write`、`link_edit`、`link_delete`。所有路径先经 `ctx.fs` 解析，再用 `ctx.fs.contains` 校验是否仍在配置的工作区根内；写操作还会拒绝最终组件是符号链接的路径，并把 `workspace-write` 沙箱策略传给文件后端。只支持 UTF-8 文本；二进制文件会被明确拒绝。

### 双向同步

`link_sync_plan` 生成清单和差异，不写任何文件；`link_sync_apply` 才执行。默认冲突策略是 `fail`，冲突文件保持原样；`keep-both` 会在两边各留一份 `.conflict-<时间戳>` 副本；也可以选 `prefer-local` / `prefer-remote`。删除默认不传播，开启后也需要计划里显式确认。

### 远程任务

`link_task_start` 在被控端创建一个普通 DSH 会话：强制 `workspace-write`、审批策略设为 `never`、禁用交互式和元工具（`ask_user_question`、`exit_plan_mode`、`plugin_manager`、`schedule_*`、`subagent`、`workflow`、全部 `link_*`），并限制并发、时长、每日次数和单次输出 token。任务会话出现在被控端自己的会话列表里，消耗被控端模型额度；`link_task_poll` / `link_task_cancel` 读取进度或取消。

### 受限命令执行

默认关闭。开启后 `link_exec` 仍然要求 `exec` 授权；默认还需要被控端用 `/link approve <id>` 批准，审批只对“方法 + 路径 + 参数摘要”完全一致的请求生效，且只能用一次。执行走 `ctx.shell` 的 `workspace-write` 沙箱，有超时和输出上限；没有沙箱后端时拒绝执行。

## 配对

1. 被控端 `/link pair` 生成一次性码（10 分钟有效）和证书指纹。
2. 控制端 `/link probe <ip:port>` 查看对端指纹，线下比对。
3. `/link add <ip:port> --code <码> --pin <指纹> --name <名字>`。

配对使用临时 X25519 + HKDF（配对码作 salt）+ AES-256-GCM 封装长期密钥；长期密钥存入 `ctx.credentials`，不写进配置。配对码一次性、绑定首次来源 IP、限速。

## 传输与认证

- 非 loopback 必须有 TLS；自签证书由 `openssl` 生成（RSA-2048），控制端固定证书指纹，不依赖域名或公共 CA，所以直接用 IP 即可。
- 每个请求都签名：`HMAC-SHA256(secret, "DSHLink/1\nMETHOD\nPATH\nTIMESTAMP\nNONCE\nSHA256(body)")`。服务端校验 ±90 秒时间窗、per-peer nonce 缓存、常量时间比较、per-peer 限速和全局并发上限。
- 支持 IPv4 与 IPv6 字面量。

## 命令

| 命令 | 端 | 作用 |
|---|---|---|
| `/link status` | 两端 | 角色、监听状态、指纹、peer、待审数量 |
| `/link pair` | host | 生成一次性配对码 |
| `/link probe <ip:port>` | client | 查看对端证书指纹 |
| `/link add ...` | client | 配对 |
| `/link peers` / `/link use` / `/link remove` | client | 管理 peer |
| `/link set-address <peer> <ip:port>` | client | ZeroTier IP 变化后更新地址 |
| `/link pending` / `/link approve` / `/link deny` | host | 审批队列 |
| `/link revoke <peer>` | host | 撤销已配对控制端 |
| `/link roots` | host | 列出允许的工作区根 |
| `/link audit [n]` | 两端 | 查看本地审计 |

## 配置

```yaml
- insert:
    - id: dsh-link
      name: '@local/dsh-link'
      config:
        role: host
        deviceName: office-mac
        listen: { host: 10.147.20.5, port: 47821 }
        tls: { mode: self-signed }
        workspaceRoots: ['/Users/you/project']
        grants:
          default: [read, write, sync]
          requireApproval: [exec]
        sync:
          verify: auto
          allowDelete: false
        task: { enabled: true, maxConcurrent: 1, maxDurationMs: 1800000, dailyTaskLimit: 20 }
        exec: { enabled: false }
```

`stateFile` 默认 `~/.dsh/dsh-link/state.json`；审计默认 `~/.dsh/dsh-link/audit.jsonl`。两者都不含 peer 密钥。

## ZeroTier

建一个 **Private** 网络并授权设备；被控端把 `listen.host` 设成自己的 managed IP，控制端直接连 `https://<zt-ip>:47821`。ZeroTier 负责可达性和链路加密，DSH Link 仍会验证证书指纹和每个请求的签名。可以用 Flow Rules 只放行控制端到各主机 `47821/tcp`。

## 限制

- 被控端 DSH 必须保持运行；睡眠、退出、ZeroTier 断线都会让 peer 不可用。
- 只同步 UTF-8 文本；二进制文件报告为跳过。
- 不识别重命名，不删除空目录。
- `exec` 本质是远程代码执行；沙箱只约束文件效果，不约束网络。
- 被控端如果无法强制 `workspace-write`，远程任务会被拒绝。
