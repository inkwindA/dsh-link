# DSH Link 使用手册

适用版本：`@local/dsh-link 0.1.0`  
对应安装：DeepSeek Harness `0.2.2-rc.5`  
最后更新：2026-11-30

DSH Link 把一台 DSH 变成可被另一台 DSH 安全访问的“工作区端”。控制端（`role: client`）不监听端口；工作区端（`role: host`）只绑定一个明确的 IP，并在本机执行路径限制、授权、审批和审计。

> 本手册描述的是当前已实现的行为。常用操作可以在 DSH Web GUI 的 **Settings → 远程互联** 里完成（见附录 A）；`/link` 命令仍然适用于无界面环境和自动化。

---

## 0. 5 分钟快速开始

### 0.1 角色

| 机器 | 角色 | 是否监听 | 作用 |
|---|---|---|---|
| 你的主力 Mac | `client` | 否 | 用 `link_*` 工具操作远端 |
| 被控电脑 | `host` | 是，一个 IP + 端口 | 提供工作区、执行任务、审计 |

同一个 bundle 两端都装，只是配置不同。

### 0.2 安装

**Web UI**：Plugins → **Add plugin** → 选择本目录。  
**工具安装**：`plugin_manager` 的 `install_bundle`，target 为本目录绝对路径。

安装后默认是 `role: client`，不会监听端口，也不会授予任何写权限。

### 0.3 被控端最小配置

```yaml
- insert:
    - id: dsh-link
      name: '@local/dsh-link'
      config:
        role: host
        deviceName: office-mac
        listen:
          host: 10.147.20.5     # 这台机器的 ZeroTier / WireGuard / 局域网 IP
          port: 47821
        tls:
          mode: self-signed
        workspaceRoots:
          - /Users/you/project
        grants:
          default: [read, write, sync]
          requireApproval: [exec]
```

### 0.4 配对

被控端输入：

```
/link pair
```

它会显示一次性码、地址和证书指纹。控制端接着执行：

```
/link probe 10.147.20.5:47821
/link add 10.147.20.5:47821 --code <配对码> --pin <指纹> --name office-mac
```

### 0.5 第一次只读验证

在控制端对 Agent 说：

> 用 link_roots 看一下 office-mac 暴露了哪些工作区，然后 link_list 列出根目录。

确认能列目录、读文件后，再逐步放开写、同步、任务和执行。

### 0.6 设置页

如果你在用 DSH Web GUI，打开 **Settings → 远程互联** 可以直接完成配对、peer 管理、审批、配置和审计，不必记命令。详见附录 A。

---

## 1. 概念

### 1.1 peer

一次配对产生一个 peer。控制端保存 `peerId / keyId / 地址 / 指纹 / 授予`，被控端保存 `peerId / keyId / 授予 / 来源 IP`。密钥不写在配置里，而是存进凭据服务（`dsh-link/peer-<id>` 的 `grant` 记录）。

### 1.2 授予（grant）

五个能力：

| 能力 | 允许的 RPC |
|---|---|
| `read` | `hello`、`ping`、`roots.list`、`fs.stat`、`fs.list`、`fs.read`、`approval.status`、`audit.tail` |
| `write` | `fs.write`、`fs.edit`、`fs.delete` |
| `sync` | `sync.manifest`；实际同步还需要 `write` 才能落盘 |
| `task` | `task.start`、`task.poll`、`task.cancel` |
| `exec` | `exec` |

默认只给 `read`。**授予在配对时写入**；之后修改 `grants.default` 不会自动更新已配对的 peer。要调整已有 peer 的权限，先 `/link revoke`，再重新配对。

### 1.3 审批（approval）

`grants.requireApproval` 默认是 `[exec]`。命中审批的能力不会立即执行，而是返回 `pending: true` 和一个 `approvalId`；被控端执行 `/link approve <id>` 后，控制端用同一个 `approvalId` 重试。审批与“方法 + 路径 + 参数摘要”绑定，只能用一次，5 分钟过期。

### 1.4 工作区根（workspace root）

被控端 `workspaceRoots` 里的绝对路径。所有远程路径都相对于其中一个根解析，解析后必须仍在根内；写操作还会拒绝最终组件是符号链接的路径。

### 1.5 状态与审计

| 内容 | 默认位置 | 说明 |
|---|---|---|
| 状态 | `~/.dsh/dsh-link/state.json` | peer 元数据、同步基线、任务计数；0600，不含密钥 |
| 审计 | `~/.dsh/dsh-link/audit.jsonl` | 请求、拒绝、配对、审批、任务、执行；0600，10 MB × 5 轮转 |
| 凭据 | `~/.dsh/.credentials.yaml` | `dsh-link/peer-<id>` 的 grant 记录，由凭据服务管理 |
| TLS | `~/.dsh/dsh-link/tls/` | 自签证书和私钥；0600 |

---

## 2. 安装、升级、卸载

通用部署流程见 [DEPLOY.zh.md](DEPLOY.zh.md)；第二台机器的分步安装见 [INSTALL.zh.md](INSTALL.zh.md)；发布规范见 [RELEASE.zh.md](RELEASE.zh.md)。想让 Agent 代装/代配时，用 [PROMPTS.zh.md](PROMPTS.zh.md) 里的安装提示词。

### 2.1 安装

- Web UI：Plugins → **Add plugin** → 选择插件目录。
- 或 `plugin_manager` 工具：`install_bundle`，target 为目录绝对路径。
- 安装会把包 link 进 profile；**不要移动或删除源目录**，否则插件失效。
- 安装后到 Plugins 里确认 `@local/dsh-link` 行是启用状态。

### 2.2 应用配置

配置写在 profile 的 `cordis.patch.yml` 里，按行 id `dsh-link` 覆盖。注意：**patch 会整块替换 `config`**，不是深合并；没写的字段回到插件默认值。

改完配置：

- 有 HMR：保存后自动重载；
- 没有 HMR：重启 DSH；
- 如果行状态是 failed，先看诊断（常见是配置值非法、端口被占、非 loopback 未配 TLS）。

### 2.3 升级

用新版本目录替换旧目录后，在 Plugins 里对该 bundle 关闭再开启，或重启 DSH。已配对的 peer 和状态文件保留；如果代码改了协议，按 release note 重新配对。

### 2.4 卸载

1. 控制端对每个 peer 执行 `/link remove <peer> --yes`；
2. 被控端对每个控制端执行 `/link revoke <peer>`；
3. Plugins 里移除 `@local/dsh-link`；
4. 需要的话删除 `~/.dsh/dsh-link/`（状态与审计）和对应的凭据记录。

---

## 3. 配置参考

### 3.1 控制端（client）

```yaml
- insert:
    - id: dsh-link
      name: '@local/dsh-link'
      config:
        role: client
        deviceName: my-mac
        defaultPeer: office-mac      # 可选；只有一个 peer 时可省
        localRoots:                  # 可选；同步源白名单
          - /Users/you/project
        limits:
          maxConcurrent: 8
          requestTimeoutMs: 30000
        sync:
          verify: auto
          allowDelete: false
          conflictPolicy: fail
        tools:
          enabled: true
```

### 3.2 被控端（host）

```yaml
- insert:
    - id: dsh-link
      name: '@local/dsh-link'
      config:
        role: host
        deviceName: office-mac
        listen:
          host: 10.147.20.5
          port: 47821
        tls:
          mode: self-signed        # self-signed | files | off
          # certFile: /path/cert.pem
          # keyFile:  /path/key.pem
        allowInsecure: false
        workspaceRoots:
          - /Users/you/project
        grants:
          default: [read, write, sync]
          requireApproval: [exec]
        limits:
          maxBodyBytes: 8388608
          maxFileBytes: 4194304
          maxConcurrent: 8
          maxManifestEntries: 50000
          maxDepth: 32
          requestTimeoutMs: 30000
          ratePerMinute: 600
          pairingTtlMs: 600000
          approvalTtlMs: 300000
        sync:
          verify: auto
          allowDelete: false
          exclude:
            - '**/.git/**'
            - '**/node_modules/**'
            - '**/.DS_Store'
            - '**/.dsh-link/**'
        task:
          enabled: true
          maxConcurrent: 1
          maxDurationMs: 1800000
          dailyTaskLimit: 20
          maxTokens: 32768
        exec:
          enabled: false
          allowUnsandboxed: false
          timeoutMs: 120000
          maxOutputBytes: 262144
        audit:
          path: ~/.dsh/dsh-link/audit.jsonl
          maxBytes: 10485760
          keep: 5
```

### 3.3 字段说明

| 字段 | 默认 | 说明 |
|---|---|---|
| `role` | `client` | `client` / `host` / `both` / `off` |
| `deviceName` | 主机名 | 展示名，出现在 hello 和配对信息里 |
| `stateFile` | `~/.dsh/dsh-link/state.json` | 状态文件，0600 |
| `listen.host` | `127.0.0.1` | 必须是**一个具体 IP 字面量**；拒绝 `0.0.0.0` / `::` |
| `listen.port` | `47821` | 1–65535 |
| `tls.mode` | `self-signed` | `self-signed` 用 openssl 生成 RSA-2048；`files` 用现有证书；`off` 仅 loopback 或显式 `allowInsecure` |
| `allowInsecure` | `false` | 允许非 loopback 且无 TLS；会写警告并在状态里标出 |
| `workspaceRoots` | `[]` | 被控端根目录；`host`/`both` 至少一个，绝对路径 |
| `localRoots` | `[]` | 控制端同步源白名单；不给时只允许当前会话工作区 |
| `grants.default` | `[read]` | 新 peer 的授予；配对时固化 |
| `grants.requireApproval` | `[exec]` | 需要 `/link approve` 的能力 |
| `limits.maxBodyBytes` | 8 MiB | JSON 请求体上限 |
| `limits.maxFileBytes` | 4 MiB | 单文件读写/哈希上限 |
| `limits.maxConcurrent` | 8 | 并发请求上限 |
| `limits.maxManifestEntries` | 50000 | 清单条目上限，超出标记 truncated |
| `limits.maxDepth` | 32 | 清单递归深度 |
| `limits.requestTimeoutMs` | 30000 | 单请求超时 |
| `limits.ratePerMinute` | 600 | 每 peer 令牌桶速率与突发 |
| `limits.pairingTtlMs` | 10 分钟 | 配对码有效期 |
| `limits.approvalTtlMs` | 5 分钟 | 审批有效期 |
| `sync.verify` | `auto` | `auto` 用版本+大小复用基线；`hash` 每次重算 |
| `sync.allowDelete` | `false` | 是否规划删除 |
| `sync.conflictPolicy` | `fail` | `fail` / `keep-both` / `prefer-local` / `prefer-remote` |
| `sync.exclude` | 见上 | 简单 glob，`**` 跨目录 |
| `task.enabled` | `true` | 是否允许远程任务 |
| `task.maxConcurrent` | 1 | 每控制端并发任务数 |
| `task.maxDurationMs` | 30 分钟 | 单任务硬超时 |
| `task.dailyTaskLimit` | 20 | 每 peer 每日任务数 |
| `task.maxTokens` | 32768 | 每次模型请求输出上限 |
| `exec.enabled` | `false` | 是否允许命令执行 |
| `exec.allowUnsandboxed` | `false` | 无沙箱后端时是否仍允许执行 |
| `exec.timeoutMs` | 120000 | 执行默认/最大超时 |
| `exec.maxOutputBytes` | 262144 | 单流输出上限 |
| `tools.enabled` | `true` | 是否注册 `link_*` 工具 |
| `audit.path` | `~/.dsh/dsh-link/audit.jsonl` | 审计文件 |
| `audit.maxBytes` / `audit.keep` | 10 MiB / 5 | 轮转参数 |

### 3.4 安全校验

以下情况会直接拒绝启动（插件行失败），而不是降级：

- `listen.host` 是通配地址；
- `role: host` 但没有 `workspaceRoots`；
- 非 loopback + `tls.mode: off` + `allowInsecure: false`；
- `tls.mode: files` 缺少证书或私钥；
- 非法的 `grants` 能力名、非法 `sync.verify`、非绝对根路径。

---

## 4. ZeroTier 组网

1. ZeroTier Central 创建 **Private** 网络，所有设备加入并逐个 Authorize。
2. 每台被控机把自己的 **managed IP** 填进 `listen.host`。
3. 控制端用 `https://<managed-ip>:47821` 配对。
4. 防火墙只放行 ZeroTier 接口上的 47821。
5. 推荐用 Flow Rules 只允许控制端访问各主机的 47821/tcp。

Flow Rules 示意（不同 ZT 版本语法略有差异）：

```
accept ipdest 10.147.20.5/32 and ipprotocol tcp and dport 47821;
accept ipdest 10.147.20.7/32 and ipprotocol tcp and dport 47821;
drop;
```

注意：`drop;` 对全网生效。多主机建议用 `capability` / `tags` 而不是逐 IP 写死，避免把 DSH GUI 或 SSH 一起挡掉。

ZeroTier 负责可达性和链路加密；DSH Link 仍会验证证书指纹和每个请求的签名，所以网络配错不会自动获得工作区权限。

**IP 变化**：被控端改 `listen.host` 并重启；控制端执行

```
/link set-address <peer> <new-ip:port>
```

如果证书也重新生成，指纹会变，必须重新配对。

---

## 5. 配对、撤销、轮换

### 5.1 配对

**Web GUI 一键配对（推荐）**

1. 被控端：Settings → 远程互联 → **被控端** → 生成配对码 → **复制配对信息**。
2. 控制端：Settings → 远程互联 → **Peer** → 粘贴到 **配对信息** → **配对**。

配对信息是一个 `dshlink://pair?...` 串，包含地址、一次性码和证书指纹；不需要再手动 probe。它包含一次性码，请勿分享。

**命令行配对**

被控端：

```
/link pair
```

输出包含：

- 一次性码（16 位，10 分钟有效，绑定首次来源 IP，最多 5 次尝试）；
- 地址与证书指纹；
- 控制端可直接复制的 `/link add` 命令。

控制端：

```
/link probe 10.147.20.5:47821
/link add 10.147.20.5:47821 --code ABCD-EFGH-JKMN-PQRS --pin <指纹> --name office-mac
```

`--pin` 必须与 probe 显示的指纹一致。配对请求用临时 X25519 + HKDF（配对码作 salt）+ AES-256-GCM 封装长期密钥，长期密钥随后写入凭据服务。

**纯 HTTP（`tls.mode: off`）**：配对时需要显式 `--allow-any-cert`；不推荐，除非你只走 ZeroTier 并且接受没有应用层加密。

### 5.2 撤销

被控端：

```
/link revoke <peer-id-or-name>
```

会删除该 peer 的记录与密钥，清空限流和 nonce，立即拒绝后续请求。

控制端：

```
/link remove <peer> --yes
```

删除本地 peer 和凭据记录。

### 5.3 轮换证书

删除 `~/.dsh/dsh-link/tls/cert.pem` 和 `key.pem`，重启被控端，会生成新证书。所有控制端必须重新 `/link probe` 并重新配对；旧 pin 会报指纹不匹配。

---

### 5.4 远程对话

要求 0.2.0+，且被控端配对时的 `grants.default` 包含 `session` 和 `session.send`。

1. 侧栏点 **远程对话**；
2. 选主机；
3. 左侧选会话，右侧查看用户/助手/工具消息；
4. 在底部输入框继续发消息；已保存的会话会在发送时由对端恢复。

只列出 `workspaceRoots` 内的顶层会话；子代理会话不显示。工具审批仍在被控端完成，控制端不能代批。只读访问只给 `session`，不要给 `session.send`。

### 5.5 共享单条会话

0.3.0+。被控端在会话标题栏点 **共享**，会复制一条只针对该会话的 `dshlink://session?...` 链接；控制端在 **远程对话** 里粘贴并打开。

- 默认 **可继续**、24 小时；只读可在配置 `share.defaultMode: read` 设置。
- 链接绑定创建时的控制端；其他 peer 不能兑换。
- 被控端 **Settings → 远程互联 → 共享** 可撤销。
- 不需要 `session` / `session.send` 全局授予；共享令牌只覆盖这一条会话。
- 工具审批仍在被控端。

## 6. `/link` 命令参考

| 命令 | 端 | 说明 |
|---|---|---|
| `/link status` | 两端 | 角色、监听状态、指纹、peer 数、默认 peer、待审数量、根目录 |
| `/link pair` | host | 生成一次性配对码 |
| `/link probe <ip:port>` | client | 显示对端证书指纹，不建立信任 |
| `/link add <ip:port> --code <c> --pin <fp> [--name <n>]` | client | 配对 |
| `/link peers` | client | 列出 peer、地址、授予 |
| `/link use <peer>` | client | 设置默认 peer |
| `/link remove <peer> --yes` | client | 删除 peer 与本地密钥 |
| `/link set-address <peer> <ip:port>` | client | 更新地址；指纹变化会拒绝 |
| `/link roots` | host | 列出工作区根 |
| `/link pending` | host | 列出待审请求 |
| `/link approve <id>` / `/link deny <id>` | host | 审批 |
| `/link revoke <peer>` | host | 撤销控制端 |
| `/link audit [n]` | 两端 | 查看最近审计 |
| `/link help` | 两端 | 用法 |

示例输出（`/link status`，控制端）：

```
role: client
device: my-mac (d_04ec...)
peers: 1
default peer: office-mac (p_ab12...)
state: /Users/you/.dsh/dsh-link/state.json
```

---

## 7. 工具参考

工具只在 `role: client|both` 且 `tools.enabled: true` 时注册。所有工具都接受 `peer`（id 或名字）；只有一个 peer 时可省略。

| 工具 | 主要参数 | 返回 |
|---|---|---|
| `link_peers` | `probe?` | peer 列表、地址、授予、在线状态 |
| `link_roots` | — | 远端根目录名与可用性 |
| `link_list` | `root?`, `path?` | 目录直接子项（type/size/name），最多 300 条 |
| `link_read` | `root?`, `path`, `offset?`, `limit?` | 行窗口，最多 2000 行 |
| `link_write` | `root?`, `path`, `content`, `expectedVersion?`, `create?` | 创建/更新结果与版本 |
| `link_edit` | `root?`, `path`, `oldString`, `newString`, `replaceAll?`, `expectedVersion?` | 编辑结果与版本 |
| `link_delete` | `root?`, `path`, `expectedVersion?`, `confirm: true` | 删除结果 |
| `link_sync_plan` | `peer?`, `localRoot?`, `remoteRoot?`, `direction?`, `allowDelete?`, `conflictPolicy?` | `planId`、统计、冲突、前 200 条 ops |
| `link_sync_apply` | `planId`, `confirm?` | 成功/失败数、字节数 |
| `link_task_start` | `root?`, `prompt`, `timeoutMs?` | `taskId`、`sessionId` |
| `link_task_poll` | `taskId` | 新消息、状态、最终结果、usage |
| `link_task_cancel` | `taskId` | 状态 |
| `link_exec` | `root?`, `command`, `workdir?`, `timeoutMs?`, `approvalId?` | 退出码、stdout/stderr、超时/截断；或 pending 审批 |
| `link_audit` | `count?` | 属于本控制端的审计条目 |

### 7.1 典型 Agent 工作流

**浏览与阅读**

```
link_roots
link_list   { path: "." }
link_read   { path: "README.md", offset: 1, limit: 80 }
```

**改一个文件**

```
link_read   { path: "src/app.ts", limit: 200 }
link_edit   { path: "src/app.ts", oldString: "old", newString: "new", expectedVersion: "<read 返回的版本>" }
```

**同步**

```
link_sync_plan  { localRoot: ".", remoteRoot: ".", direction: "both" }
# 审阅返回的 stats / conflicts / ops
link_sync_apply { planId: "<planId>" }
```

**远程任务**

```
link_task_start { prompt: "跑测试并总结失败原因", timeoutMs: 900000 }
link_task_poll  { taskId: "<taskId>" }
```

**命令执行**

```
link_exec { command: "npm test", workdir: "." }
# 若返回 pending：
# 被控端 /link approve <approvalId>
link_exec { command: "npm test", workdir: ".", approvalId: "<approvalId>" }
```

---

## 8. 文件操作语义

- 路径相对工作区根；绝对路径也必须在根内。
- 读之前会 `lstat` 最终组件：符号链接会被拒绝；目录不能当文件读。
- `link_read` 按行窗口返回，`totalLines` 是总行数；二进制（非 UTF-8）报 `not_text`。
- `link_write` 是全量覆盖；`create: true` 时已存在会失败；`expectedVersion` 不匹配会报 `stale_version`。
- `link_edit` 默认要求 `oldString` 只出现一次；多次出现需 `replaceAll: true`。
- `link_delete` 必须 `confirm: true`；只删普通文件，不删目录。
- 写入走 `workspace-write` 沙箱策略；父目录会自动创建。

---

## 9. 双向同步

### 9.1 流程

1. `link_sync_plan` 在本地和远端各建清单；
2. 控制端用上次成功的基线判断“哪边改了什么”；
3. 返回 `add / update / delete / conflict / skipped` 和 ops；
4. 审阅后 `link_sync_apply`；
5. 成功的文件写回基线，失败的保留旧基线，下次重试。

### 9.2 方向

- `both`（默认）：双向，冲突按策略处理；
- `push`：只把本地同步到远端；
- `pull`：只把远端同步到本地。

### 9.3 冲突

| 策略 | 行为 |
|---|---|
| `fail`（默认） | 冲突不写，报告路径 |
| `keep-both` | 两边各写一份 `<path>.conflict-<时间戳>`，目标文件不动 |
| `prefer-local` | 本地覆盖远端 |
| `prefer-remote` | 远端覆盖本地 |

“冲突”指两边都相对基线改过且内容不同，或者无基线时两边都有且不同。

### 9.4 删除

默认 `allowDelete: false`，删除只会出现在 `skipped` 里。开启后仍需 `link_sync_apply` 带 `confirm: true`（计划里有删除时）。

### 9.5 限制

- 只同步 UTF-8 文本；二进制报告 `skipped: too_large` 或读取失败。
- 不识别重命名，按删除 + 新增处理。
- 不删除空目录。
- `verify: auto` 会在版本和大小都匹配时复用基线哈希；对“mtime 不变但内容变了”的极端情况，改用 `verify: hash`。
- 同步源必须是当前会话工作区或 `localRoots` 里的目录。
- 计划 15 分钟内有效；过期后重新 plan。

---

## 10. 远程任务

`link_task_start` 在被控端创建一个**普通 DSH 会话**，并：

- 强制 `sandbox/mode = workspace-write`；无法强制则拒绝任务；
- 审批策略设为 `never`，禁止交互式提权；
- 禁用 `ask_user_question`、`exit_plan_mode`、`plugin_manager`、`schedule_*`、`subagent`、`workflow` 和全部 `link_*`；
- 限制并发、时长、每日次数和 `maxTokens`。

任务会消耗**被控端**的模型额度，并出现在被控端的会话列表里；控制端只拿到进度和摘要。

```
link_task_start { prompt: "检查测试失败原因并给出修复建议" }
link_task_poll  { taskId: "..." }
link_task_cancel{ taskId: "..." }
```

任务完成后句柄保留约 6 小时再释放；历史以被控端会话持久化为准。

---

## 11. 受限命令执行

默认关闭。开启条件：

```yaml
exec:
  enabled: true
grants:
  requireApproval: [exec]    # 默认
```

流程：

1. 控制端 `link_exec`；
2. 被控端 `/link pending` 看到摘要；
3. `/link approve <id>`；
4. 控制端带 `approvalId` 重试。

执行走 `ctx.shell` 的 `workspace-write` 沙箱、超时和输出上限；工作目录必须在工作区内。若安装的 shell 没有沙箱后端，除非 `exec.allowUnsandboxed: true`，否则拒绝。

**这是远程代码执行**：沙箱只约束文件效果，不约束网络。不要把 `exec` 当作“安全沙箱”。

---

## 12. 安全模型与运维

### 12.1 关键机制

- 配对码一次性、10 分钟、绑定首次来源 IP、限速；
- 长期密钥 32 字节，存凭据服务，不进配置；
- 每请求 HMAC-SHA256，绑定 method/path/时间戳/nonce/body 哈希；
- ±90 秒时间窗 + per-peer nonce 缓存防重放；
- TLS 证书指纹固定，纯 IP 即可，不需要域名或公共 CA；
- 路径解析 + 根包含校验 + 符号链接拒绝 + `workspace-write` 沙箱；
- 请求体、文件、清单、并发、速率、任务、输出全部有上限；
- 所有请求和决策写 JSONL 审计。

### 12.2 运维清单

1. ZeroTier 用 Private 网络，只授权已知设备；
2. 防火墙/Flow Rules 只放行控制端到 47821；
3. 被控端 `listen.host` 只绑 ZeroTier 地址；
4. 控制端保持 `role: client`，不监听；
5. 从 `default: [read]` 开始，按需加 `write`/`sync`；
6. `exec` 保持关闭，除非确实需要；
7. 定期看 `/link pending` 和 `/link audit`；
8. 设备丢失：ZeroTier 移除设备 + 被控端 `/link revoke`。

### 12.3 事件响应

- 怀疑控制端密钥泄露：被控端 `/link revoke <peer>`，控制端重新配对；
- 怀疑被控端被冒充：重新 `/link probe` 核对指纹；不一致不要 `add`；
- 证书轮换后：所有控制端重新配对；
- 审计排查：`/link audit 200`，或直接读 `~/.dsh/dsh-link/audit.jsonl`（0600）。

---

## 13. 故障排查

| 现象 | 常见原因 | 处理 |
|---|---|---|
| `/link` 命令不存在 | 插件未激活 / 新会话未加载 | Plugins 里确认行状态 `applied`；新建会话或刷新 |
| `link_*` 工具不存在 | `role` 不是 client/both，或 `tools.enabled: false` | 改配置；新会话 |
| listener `degraded`，`EADDRNOTAVAIL` | ZeroTier 未起 / `listen.host` 不是本机地址 | 确认接口和 IP；插件会退避重试 |
| `EADDRINUSE` | 端口被占用 | 换 `listen.port` |
| `certificate fingerprint mismatch` | 对端证书变了 | `/link probe` 重新核对；必要时重新配对 |
| `unknown or revoked peer` | 被 `/link revoke` 或密钥丢失 | 重新配对 |
| `capability_denied` | peer 没有该授予 | 被控端 `/link revoke` 后按新 `grants.default` 重新配对 |
| `path_outside_root` | 路径逃出根，或最终组件是符号链接 | 用根内相对路径；不要通过链接写 |
| `stale_version` | 文件在计划/读取后被改 | 重新读或重新 plan |
| `not_text` | 二进制或非 UTF-8 | v1 不支持；改用其他方式 |
| `too_large` | 超过 `maxFileBytes` / `maxBodyBytes` | 调大限制，或分块处理 |
| `rate_limited` / `busy` | 速率、并发、任务数超限 | 等待；调 `ratePerMinute` / `task.*` |
| `approval_required` | 命中审批 | 被控端 `/link approve <id>` 后用同一 id 重试 |
| `sandbox_unavailable` | shell 无沙箱后端 / 无法强制 workspace-write | 安装沙箱后端；或明确接受 `allowUnsandboxed`（不推荐） |
| `agents_unavailable` | 该 profile 没有 agent 服务 | 用带 agent 的 profile（Desktop / 完整 base） |
| `credentials_unavailable` | 没有凭据服务 | 用带 credentials 的 profile；否则无法保存 peer 密钥 |
| `unreachable` | ZT/防火墙/端口/对端未运行 | 先 `ping`/`probe`，检查被控端 DSH 是否常驻 |
| `protocol` / `tls_error` | 版本不匹配、pin 不对、纯 HTTP 配了 pin | 对齐版本；重新 probe；纯 HTTP 用 `--allow-any-cert` |
| `root_unavailable` | 工作区根被移动/删除 | 恢复目录或改 `workspaceRoots` |
| 状态文件损坏 | 异常退出/手工编辑 | 插件会把损坏文件改名为 `state.json.corrupt-*`，重新配对 |

---

## 14. 已知限制与后续

- 设置页覆盖常用操作；批量/自动化仍用 `/link`。设置页依赖 Web GUI 的本地设置 API，Electron `file://` 模式下不可用。
- 只支持 UTF-8 文本；二进制不同步。
- 不识别重命名，不删除空目录。
- 没有文件监听/实时推送，只有轮询。
- 授予在配对时固化；改权限需要撤销重配。
- 远程任务消耗被控端模型额度。
- `exec` 是远程代码执行；沙箱不管网络。
- 被控端 DSH 必须常驻；睡眠、退出、ZeroTier 断线都会让 peer 不可用。
- 控制端本机同步源限制在会话工作区 + `localRoots`。

后续可以做的方向：设置面板/审批 UI、二进制分块传输、重命名检测、文件监听、按 peer 动态改授予、mTLS。

---

## 附录 A：设置页（Web GUI）

打开 **Settings → 远程互联**。页面和 `/link` 命令操作的是同一份状态，二者可以混用。

| 标签 | 作用 |
|---|---|
| 概览 | 角色、设备、监听状态、证书指纹、peer 数、待审数、默认 peer |
| Peer | 控制端：粘贴配对信息一键配对；手动地址/配对码/指纹在“手动填写”里；设默认、移除 |
| 被控端 | 生成一次性配对码、复制配对信息、复制 `/link add` 命令、查看/撤销受信任控制端 |
| 审批 | 批准或拒绝 `exec` 等需要审批的请求 |
| 配置 | 角色卡片、工作区目录选择、监听地址下拉；端口/TLS/授予/同步/任务/执行在“高级设置”里 |
| 审计 | 当前 profile 的 dsh-link 审计日志最近 50 条 |

### A.1 选择工作区目录

“工作区根”和“本地同步源”旁边都有 **选择目录…**：

- 本机 Desktop / 本地 Web：适配器会选择 **native**，弹出操作系统文件夹对话框，选中后把绝对路径追加到文本框。
- 远程浏览器：适配器会选择 **browse**，页面里出现内嵌目录浏览器：面包屑跳转、显示/隐藏隐藏目录、选择当前目录。
- 选中的路径会按“一行一个”追加，自动去重；点 **保存配置** 后才写入 profile。

目录选择只作用于当前打开设置页的这台机器。要改被控端的工作区根，请在被控端自己的 Settings → 远程互联 里选择。

### A.2 简化配置流程

1. **配置** → 选择这台机器的角色：控制端 / 被控端 / 两者。
2. **被控端 / 两者**：点 **添加目录…** 选择工作区，再在 **监听地址** 里选 ZeroTier / WireGuard / 局域网地址；端口 47821 和自签名 TLS 是默认值。
3. **控制端**：不需要监听；到 **Peer** 页粘贴被控端复制的 **配对信息**，点 **配对**。
4. 需要改端口、TLS、授予、同步策略或任务/执行开关时，展开 **高级设置**。
5. 点 **保存并应用**。

### A.3 保存配置

保存后插件会重启以应用 `role` / `listen` / `tls` / `workspaceRoots` 等字段。页面可能短暂断开，刷新即可。高级限制（`limits`）、TLS 证书路径（`tls.certFile` / `tls.keyFile`）和任务/执行的细粒度超时仍请在 profile 的 `cordis.patch.yml` 中配置。

如果保存的是 `role: host` 但没有工作区根，或者 `listen.host` 是通配地址，服务端会拒绝并在页面上显示原因。

### A.4 安全边界

- 设置 API 挂在 GUI 自己的 `ctx.webServer` 上，路径 `/dsh-link/ui`，不在远程监听端口上。
- 每个请求都经过 `ctx.connection.admit`，与 Host `/api` 使用同一套浏览器会话、Host/Origin 检查；未登录请求返回 401/403。
- 页面返回的状态只含 peer 元数据和配置，不含任何长期密钥或配对码以外的秘密；配对码只返回给当前已认证的本地浏览器。
- 页面不提供跨域访问，也没有把 `link_*` 工具或审批接口暴露给远程 peer。

### A.5 页面不出现或不可用

- 安装/更新后先刷新页面；Client 模块清单可能需要重新加载。
- 仍然看不到 **远程互联**：重启 DSH（新的 `dsh.client` 清单需要重新扫描），然后打开 Settings。
- 页面显示 “设置 API 不可用”：确认你通过 Web GUI（`http://...`）打开，而不是 Electron 的 `file://` 页面；确认插件行是 `applied`。
- 页面返回 401/403：刷新页面重新建立浏览器会话。
- Host 路由存在但页面请求 404：检查是否把 GUI 挂在了反向代理的子路径下；设置页使用相对路径 `dsh-link/ui`，代理需要正确剥离挂载前缀。

### A.6 远程对话面板

- 位置：侧栏全局 **远程对话**（0.2.0+），不是 Settings 里的页面。
- 选择主机后，左侧列出该主机 `workspaceRoots` 内的顶层会话；子代理会话不显示。
- 右侧读取用户/助手/工具消息；底部输入框发送新消息。
- 已保存（cold）的会话会在发送时由对端 session controller 按记录恢复。
- 需要 Host 配对授予包含 `session`（读）和 `session.send`（发）；两者在配对时固化，已有 peer 要撤销后重新配对。
- 工具审批仍在被控端完成；控制端不能代批。
- 只读访问只给 `session`，不要给 `session.send`。

---

## 15. 快速参考卡

```
# 被控端
/link pair
/link roots
/link pending
/link approve <id>
/link revoke <peer>
/link audit 50

# 控制端
/link probe <ip:port>
/link add <ip:port> --code <code> --pin <fingerprint> --name <name>
/link peers
/link use <peer>
/link remove <peer> --yes
/link set-address <peer> <ip:port>
/link audit 50
```

```
link_roots
link_list   { path: "." }
link_read   { path: "README.md", limit: 80 }
link_write  { path: "notes.md", content: "..." }
link_edit   { path: "src/app.ts", oldString: "a", newString: "b" }
link_delete { path: "tmp.txt", confirm: true }
link_sync_plan  { localRoot: ".", remoteRoot: "." }
link_sync_apply { planId: "<id>" }
link_task_start { prompt: "跑测试并总结" }
link_task_poll  { taskId: "<id>" }
link_exec       { command: "npm test" }
```
