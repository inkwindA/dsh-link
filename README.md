# 远程工作区互联（DSH Link）

DSH Link 把一个 DSH 实例变成可被另一台 DSH 安全访问的“工作区端”，让控制端的 Agent 在本地会话里直接浏览、读写、同步对端工作区，并把有边界的任务交给对端 DSH 执行。

## 它能做什么

- **文件访问**：列目录、读文本、全量写、字面量替换、删除单个文件；全部限制在配置的工作区根目录内。
- **双向同步**：按内容哈希做差异计划，默认先 dry-run；冲突默认不覆盖；删除默认不传播。
- **远程任务**：在被控端创建一个普通 DSH 会话，在强制 `workspace-write` 沙箱、`approval: never`、工具白名单下执行任务，返回摘要和会话 id。
- **受限命令执行**：默认关闭；开启后每次都要被控端 `/link approve`，并强制工作区沙箱。
- **审计**：所有请求、配对、拒绝、审批都写入本地 JSONL 审计日志。
- **设置页**：Web GUI 的 Settings → 远程互联，集中完成配对、peer、审批、配置和审计；工作区根支持系统目录对话框或内嵌目录浏览器选择。
- **一键配对**：被控端复制 `dshlink://pair?...` 配对信息，控制端粘贴即可；也保留手动地址/码/指纹。
- **远程对话**：侧栏“远程对话”面板列出对端工作区内的会话，可查看记录并继续发消息；已保存的会话会在发送时按记录恢复。
- **一键共享会话**：被控端会话标题栏的“共享”按钮生成只针对该会话的临时链接；控制端在“远程对话”里粘贴打开，不需要扩大全局会话授予。

## 它不做什么

- 不是远程桌面：不转发 GUI，也不替代 `dsh web --host`。
- 不共享会话历史：只共享工作区文件；任务会话留在被控端。
- 不支持二进制同步：DSH 的 `ctx.fs` 只有文本写入，v1 会跳过二进制文件并报告。
- 不内置公网穿透：网络层交给 ZeroTier / WireGuard / 局域网。

## 文档

- [标准部署流程](docs/DEPLOY.zh.md)
- [中文使用手册](docs/MANUAL.zh.md)
- [另一台机器安装流程](docs/INSTALL.zh.md)
- [安装与操作提示词](docs/PROMPTS.zh.md)
- [发布流程](docs/RELEASE.zh.md)
- [变更记录](CHANGELOG.md)
- [安全模型与运维](SECURITY.md)
- [插件详情](docs/DETAIL.zh.md)

## 标准部署（其他用户）

要求 DSH `>= 0.2.2-rc.5`（`engines.dsh` 已声明）。固定目录安装，避免后续找不到插件源：

```sh
git clone --depth 1 --branch v0.3.0 \
  https://github.com/inkwindA/dsh-link.git \
  ~/.dsh/plugins/dsh-link
```

然后打开 DSH Web GUI → **Plugins → Add plugin**，选择该目录。Windows、无 git、升级、卸载和故障排查见 [docs/DEPLOY.zh.md](docs/DEPLOY.zh.md)。

安装后不要移动或删除该目录：它是 profile 的 link 源。

## 本地安装（开发 / 离线）

也可以直接使用当前目录：

- Web UI：**Plugins → Add plugin**，选择本目录；
- 或用 `plugin_manager` 工具执行 `install_bundle`，目标为本目录的绝对路径。

安装后默认是 `role: client`（不监听、不授予任何写权限）。按下面的配置修改 profile 里的 `dsh-link` 行。改动会作用于整个 profile；新代码通常需要重启 DSH 才会加载。

## 快速开始

1. **被控端**：把本 bundle 安装进 profile，然后把配置改成：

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
          mode: self-signed
        workspaceRoots:
          - /Users/you/project
        grants:
          default: [read, write, sync, session, session.send]
          requireApproval: [exec]
```

2. **被控端运行** `/link pair`，记下配对码和证书指纹。

> `session` 允许控制端查看对端工作区内的会话，`session.send` 允许继续对话；只读时去掉 `session.send`。两者都在配对时固化。

3. **控制端**（本机）保持 `role: client`，运行：

```
/link probe 10.147.20.5:47821
/link add 10.147.20.5:47821 --code <配对码> --pin <指纹> --name office-mac
```

4. 控制端 Agent 便可以使用 `link_peers`、`link_read`、`link_sync_plan` 等工具。

## 安全默认值

| 项 | 默认 |
|---|---|
| 角色 | `client`（不监听） |
| 监听地址 | `127.0.0.1`；拒绝 `0.0.0.0`/`::` |
| 非 loopback 无 TLS | 拒绝启动，除非显式 `allowInsecure: true` |
| 工作区根 | 空；host 必须显式配置 |
| 授予 | 仅 `read` |
| 删除传播 | 关 |
| 命令执行 | 关 |
| 远程任务 | 开，并发 1、最长 30 分钟、每日 20 次 |

## 局限

- 被控端 DSH 必须保持运行；睡眠、退出、ZeroTier 断线都会让远程不可用。
- 同步不识别重命名，不删除空目录。
- 文本按 UTF-8 校验；遇到二进制文件会跳过。
- `exec` 本质上是远程代码执行；沙箱只约束文件效果，不约束网络。

## 状态

v0.3.0：client/host 双角色、TLS 配对、HMAC 认证、文件访问、双向同步、远程任务、受限执行、`/link` 命令和审计。Web GUI 的 **Settings → 远程互联** 提供配对、peer、审批、配置和审计页面；无界面环境仍可用 `/link`。

已知未验证项：本仓库的测试覆盖协议、路径限制、配对、同步、任务和审批，但尚未在真实 DSH profile 中安装并做交互式验证；插件管理页的标题、描述、图标和详情页需要在安装后确认。

## 开发

```sh
npm test        # 纯函数、任务、审批和 TLS 端到端测试，不需要 DSH 运行时
npm run check   # node --check 全部模块
```

测试使用 Node 内置的 `node:test`，不依赖第三方库。

## 许可

MIT，见 [LICENSE](LICENSE)。
