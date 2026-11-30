# Changelog

## 0.1.0 — 2026-11-30

首个公开版本。

### Added

- `client` / `host` / `both` 双角色插件，默认 `client`（不监听）。
- TLS 监听、自签名证书、证书指纹固定；IPv4/IPv6 字面量。
- 一次性配对码 + X25519 + HKDF + AES-256-GCM 的配对流程。
- 每请求 HMAC-SHA256 签名、±90 秒时间窗、nonce 防重放、per-peer 限流。
- 工作区根路径限制、`ctx.fs` 包含校验、符号链接拒绝、`workspace-write` 沙箱。
- 文件工具：`link_list`、`link_read`、`link_write`、`link_edit`、`link_delete`。
- 双向同步：`link_sync_plan` / `link_sync_apply`，冲突策略、删除保护、dry-run。
- 远程任务：`link_task_start` / `link_task_poll` / `link_task_cancel`，强制沙箱、审批 `never`、工具禁用。
- 受限执行：`link_exec`，默认关闭，逐条审批，参数绑定。
- 本地 audit JSONL，10 MB × 5 轮转。
- Web GUI 设置页：Settings → 远程互联（概览、Peer、被控端、审批、配置、审计）。
- 一键配对信息 `dshlink://pair?...`。
- 工作区目录选择：系统目录对话框或内嵌目录浏览器。
- 简化配置流程：角色卡片、工作区列表、监听地址下拉、高级设置折叠。
- 安装脚本：`scripts/install.sh`、`scripts/install.ps1`。
- 中文使用手册、部署指南、第二台机器安装流程、安装/操作提示词。

### Security

- 非 loopback 监听未配 TLS 时拒绝启动（除非显式 `allowInsecure`）。
- 通配监听地址、缺失工作区根、非法授予在加载时拒绝。
- `exec` 默认关闭；开启后仍要求 `exec` 授予和被控端审批。
- 目录移动/符号链接逃逸、路径穿越、重放、限流、body/文件大小上限均有防护。

### Notes

- 只同步 UTF-8 文本；二进制文件跳过。
- 不识别重命名，不删除空目录。
- 被控端 DSH 必须保持运行。
- 授予在配对时固化；改权限需要撤销后重新配对。
