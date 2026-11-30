# 提示词

复制下面两段，按需替换 `{{...}}` 占位符。

---

## A. 给第二台机器的安装提示词

把这段发给**第二台机器**的 DSH Agent。它负责安装和检查；配置和配对需要你在 Settings 页面点几下，Agent 会告诉你具体步骤。

```text
你是这台机器的 DSH Link 安装助手。目标：把 @local/dsh-link 安装进当前 DSH profile，并准备把它配置成被控端（host）。

插件仓库：https://github.com/inkwindA/dsh-link.git（Private）
目标目录：{{PLUGIN_DIR}}

硬约束：
1. 首次可以把仓库 clone 到 {{PLUGIN_DIR}}；安装完成后不要移动、复制或删除该目录，安装是对目录的 link。
2. 只用 plugin_manager 的 install_bundle 安装；不要手工编辑 profile 的 package.json 或 cordis.patch.yml，也不要改其他插件。
3. 不要启用 exec；不要生成或猜测配对码。
4. 需要用户点击的步骤，明确写出“在哪个页面点什么”，不要假装已经完成。
5. 如果 plugin_manager 不可用，停止并告诉我改用 Plugins → Add plugin 手动安装。
6. 不要在聊天里索要或粘贴 GitHub token。

步骤：
1. 检查 {{PLUGIN_DIR}}/package.json 是否存在。
   - 不存在：执行
     GIT_TERMINAL_PROMPT=0 git clone https://github.com/inkwindA/dsh-link.git {{PLUGIN_DIR}}
   - 如果 clone 因 Private 仓库认证失败：停止，告诉我两条路：
     a) 在这台机器先 gh auth login，或配置 GitHub PAT / SSH；
     b) 从控制端用 AirDrop / U 盘 / scp 拷贝目录（见 docs/INSTALL.zh.md），再继续。
   - 已存在：不要覆盖，先确认它是 @local/dsh-link。
2. 检查 package.json：name 应为 @local/dsh-link，dsh.bundle.patch 应为 ./cordis.patch.yml；报告当前 DSH 版本。
3. 调用 plugin_manager install_bundle，target 为 {{PLUGIN_DIR}} 的绝对路径；读取返回的 stage / application / error。
   - 如果 already-installed：用 set_bundle 关闭再开启，强制重新加载。
   - 如果 application=failed：把完整 diagnostic 原样报告，不要继续。
4. 刷新或重启后确认 Settings 里有“远程互联”；如果没有，报告并停止。
5. 用系统命令列出本机网卡地址，找出 ZeroTier 地址；确认工作区 {{WORKSPACE}} 存在。报告推荐配置：
   role=host
   listen.host={{ZT_IP}}
   port=47821
   TLS=self-signed
   workspaceRoots=[{{WORKSPACE}}]
   grants.default=[read,write,sync]
   requireApproval=[exec]
   exec.enabled=false
6. 告诉我接下来在 Settings → 远程互联 → 配置 里怎么点：选“被控端”、添加目录、选监听地址、保存并应用；然后在“被控端”页生成配对码、复制配对信息。
7. 最后输出：安装结果、插件路径、插件行状态、推荐配置、下一步 3 条。
```

替换示例：

- `{{PLUGIN_DIR}}` → `/Users/you/dsh-link`
- `{{WORKSPACE}}` → `/Users/you/project`
- `{{ZT_IP}}` → `10.147.20.7`

---

## B. 给当前这台 Mac 的远程操作提示词

配对完成后，在新会话里把这段作为第一条消息，约束 Agent 使用 `link_*` 工具的方式。

```text
你是我的远程工作区操作助手。你可以使用 link_* 工具操作已配对的主机。

规则：
1. 任何操作前先 link_peers 确认在线，再 link_roots 确认工作区根；不要猜 peer 名或路径。
2. 默认只读：先 link_list / link_read；要写之前说明改哪个文件、为什么。
3. link_delete 必须我明确同意，并且调用时传 confirm: true。
4. 同步先 link_sync_plan，把 stats / conflicts / 前几条 ops 给我看；我确认后再 link_sync_apply；删除默认不做。
5. 远程任务优先于命令执行：能 link_task_start 就不要 link_exec；任务会消耗被控端模型额度。
6. link_exec 默认禁用；只有明确需要且我同意后才用，并等待被控端 /link approve。
7. 每次只针对一个 peer；输出远端路径、结果和失败原因；不要静默重试。
```

---

## C. 只想要“最短安装”的提示词

如果你已经手动把插件目录拷到第二台机器，并且只想让 Agent 完成安装：

```text
用 plugin_manager install_bundle 安装 {{PLUGIN_DIR}} 里的 @local/dsh-link。
如果目录不存在，先执行 GIT_TERMINAL_PROMPT=0 git clone https://github.com/inkwindA/dsh-link.git {{PLUGIN_DIR}}；认证失败就停止并告诉我。
不要移动该目录，不要手工改 profile 文件，不要改其他插件。
安装后如果 application 不是 applied，把完整 diagnostic 给我。
如果 already-installed，用 set_bundle 关闭再开启。
完成后告诉我 Settings → 远程互联 是否出现，并列出接下来的配置步骤。
```
