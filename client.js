window.__ModuleLoader__.load({
  id: '@local/dsh-link',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

    const API = 'dsh-link/ui'
    const NS = 'dsh-link'
    const CAPS = ['read', 'write', 'sync', 'task', 'exec', 'session', 'session.send']
    const MODES = [
      ['client', 'modeClientTitle', 'modeClientDesc'],
      ['host', 'modeHostTitle', 'modeHostDesc'],
      ['both', 'modeBothTitle', 'modeBothDesc'],
      ['off', 'modeOffTitle', 'modeOffDesc'],
    ]

    function parsePairLink(value) {
      try {
        const url = new URL(String(value ?? '').trim())
        if (url.protocol !== 'dshlink:') return null
        const address = url.searchParams.get('address')?.trim()
        const code = url.searchParams.get('code')?.trim()
        if (!address || !code) return null
        const pin = url.searchParams.get('pin')?.trim() ?? ''
        const allowAny = url.searchParams.get('allowAny') === '1'
        if (!pin && !allowAny) return null
        return { address, code, pin, allowAnyCertificate: allowAny }
      } catch {
        return null
      }
    }

    function buildPairingLink(pairing) {
      const params = new URLSearchParams()
      params.set('address', pairing.address)
      params.set('code', pairing.code)
      if (pairing.fingerprint) params.set('pin', pairing.fingerprint)
      else params.set('allowAny', '1')
      return `dshlink://pair?${params.toString()}`
    }

    function parseShareLink(value) {
      try {
        const url = new URL(String(value ?? '').trim())
        if (url.protocol !== 'dshlink:') return null
        if (url.hostname !== 'session') return null
        const peer = url.searchParams.get('peer')?.trim()
        const token = url.searchParams.get('token')?.trim()
        if (!peer || !token) return null
        return { peer, token }
      } catch {
        return null
      }
    }

    async function copyText(text) {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        return
      }
      const area = document.createElement('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      const ok = document.execCommand('copy')
      area.remove()
      if (!ok) throw new Error('copy failed')
    }

    const en = {
      nav: 'Remote link',
      title: 'Remote workspace link',
      subtitle: 'Pair another DSH instance, manage its workspace access, and keep this machine’s role and listener in one place.',
      sessionsPanel: 'Remote chat',
      sessionsTitle: 'Remote conversations',
      sessionsSubtitle: 'Read and continue sessions on the paired host.',
      sessionsPeer: 'Host',
      sessionsRefresh: 'Refresh',
      sessionsEmpty: 'No sessions in this workspace.',
      sessionsNoPeers: 'Pair a host first.',
      sessionsPick: 'Select a session to read it.',
      sessionsCompose: 'Message the remote DSH…',
      sessionsSend: 'Send',
      sessionsSending: 'Sending…',
      sessionsSent: 'Message accepted.',
      sessionsHint: 'Cold sessions resume on the host when you send. Tool approvals stay on the host.',
      shareSession: 'Share',
      sharing: 'Sharing…',
      shareCopied: 'Copied',
      shareFailed: 'Share failed',
      shareHint: 'Copy a link to this session for the paired controller.',
      shareLink: 'Shared session',
      shareLinkPlaceholder: 'Paste a dshlink://session link',
      shareOpen: 'Open',
      shareInvalid: 'Invalid session link.',
      sharePeerMissing: 'This link belongs to a peer that is not paired here.',
      shareReadOnly: 'read-only',
      shareWritable: 'can continue',
      shareClose: 'Close',
      shareExpires: 'expires',
      shares: 'Shares',
      sharesTitle: 'Shared sessions',
      sharesHint: 'Links are shown only when created. Expired or revoked shares cannot be redeemed.',
      noShares: 'No active shares.',
      shareRevoked: 'Share revoked.',
      sessionsLive: 'live',
      sessionsCold: 'saved',
      you: 'You',
      assistant: 'Assistant',
      tool: 'Tool',
      'cap.read': 'Read',
      'cap.write': 'Write',
      'cap.sync': 'Sync',
      'cap.task': 'Task',
      'cap.exec': 'Exec',
      capRead: 'Read',
      capWrite: 'Write',
      capSync: 'Sync',
      capTask: 'Task',
      capExec: 'Exec',
      capSession: 'Sessions',
      'cap.session': 'Sessions',
      'cap.session.send': 'Send messages',
      capSessionSend: 'Send messages',
      loading: 'Loading…',
      refresh: 'Refresh',
      close: 'Close',
      error: 'Something went wrong',
      savedRestart: 'Saved. The plugin restarts to apply this; refresh the page if it disconnects.',
      peerAdded: 'Peer paired.',
      removed: 'Removed.',
      approved: 'Approved.',
      denied: 'Denied.',
      defaultSet: 'Default peer updated.',
      copied: 'Copied.',
      copyFailed: 'Copy failed; select the text manually.',
      overview: 'Overview',
      peers: 'Peers',
      host: 'Host',
      approvals: 'Approvals',
      config: 'Configuration',
      audit: 'Audit',
      role: 'Role',
      device: 'Device',
      listener: 'Listener',
      fingerprint: 'Certificate fingerprint',
      peerCount: 'Peers',
      pendingCount: 'Pending approvals',
      defaultPeer: 'Default peer',
      none: 'none',
      status: 'Status',
      address: 'Address',
      grants: 'Grants',
      actions: 'Actions',
      addPeer: 'Pair a host',
      addressHint: 'host:port, for example 10.147.20.5:47821',
      code: 'Pairing code',
      pin: 'Certificate fingerprint',
      name: 'Display name',
      allowAny: 'Allow unpinned TLS (advanced)',
      probe: 'Probe certificate',
      pair: 'Pair',
      probeResult: 'Remote certificate',
      peerList: 'Paired hosts',
      noPeers: 'No peers yet. Pair one with the form above.',
      setDefault: 'Set default',
      remove: 'Remove',
      confirmRemove: 'Confirm remove',
      hostPairing: 'Pair a controller',
      createCode: 'Generate pairing code',
      noCode: 'Generate a one-time code, then run the matching /link add command on the controller.',
      codeExpires: 'Expires',
      copyCommand: 'Copy /link add command',
      trusted: 'Trusted controllers',
      noTrusted: 'No controllers paired yet.',
      revoke: 'Revoke',
      confirmRevoke: 'Confirm revoke',
      noPending: 'No pending approvals.',
      capability: 'Capability',
      peer: 'Peer',
      summary: 'Request',
      pendingApprovals: 'Pending approvals',
      approve: 'Approve',
      deny: 'Deny',
      configTitle: 'Local configuration',
      configHint: 'Changing role, listener, TLS, or roots restarts the plugin. Advanced limits and TLS file paths stay in the profile YAML.',
      roleClient: 'Client (controller)',
      roleHost: 'Host (workspace)',
      roleBoth: 'Both',
      roleOff: 'Off',
      listenHost: 'Listen address',
      listenPort: 'Listen port',
      tlsMode: 'TLS mode',
      allowInsecureLabel: 'Allow a non-loopback listener without TLS',
      workspaceRoots: 'Workspace roots (one per line)',
      localRoots: 'Local sync roots (one per line)',
      chooseDirectory: 'Choose directory…',
      waitingDirectory: 'Waiting for the system directory chooser…',
      browseTitle: 'Choose a directory',
      selectThisDirectory: 'Use this directory',
      showHidden: 'Show hidden folders',
      browseEmpty: 'No subfolders',
      truncatedList: 'Too many entries; the list is truncated',
      modeTitle: 'What does this machine do?',
      modeClientTitle: 'Controller',
      modeClientDesc: 'Use this DSH to operate another computer’s workspace. No listener.',
      modeHostTitle: 'Workspace host',
      modeHostDesc: 'Let another DSH operate this machine’s workspace. Opens one listener.',
      modeBothTitle: 'Both',
      modeBothDesc: 'Act as a controller and a workspace host.',
      modeOffTitle: 'Off',
      modeOffDesc: 'Stop the remote link feature on this machine.',
      workspaceTitle: 'Allowed workspaces',
      workspaceHint: 'Pick a folder to add it; add more roots when needed.',
      addDirectory: 'Add folder…',
      noRootsYet: 'No workspace folders yet.',
      listenAddress: 'Listen address',
      listenHint: 'Choose a ZeroTier, WireGuard, or LAN address. Port 47821 and a self-signed certificate are the defaults.',
      clientNoListener: 'A controller does not listen. Open the Peers tab and paste the one-time pairing information from the host.',
      goPair: 'Go to pairing',
      advanced: 'Advanced settings',
      advancedHint: 'Defaults work for most setups. Expand only to change the port, TLS, grants, or limits.',
      pairLink: 'Pairing information',
      pairLinkHint: 'Copy it from the host’s “Copy pairing information”. It contains a one-time code; do not share it.',
      oneClickPair: 'One-click pairing',
      badPairingLink: 'That pairing information is invalid. Copy it again from the host.',
      copyPairingLink: 'Copy pairing information',
      manualPair: 'Fill in manually',
      saveAndApply: 'Save and apply',
      defaultGrants: 'Default grants for new peers',
      requireApproval: 'Require approval',
      syncVerify: 'Sync verification',
      syncDelete: 'Allow sync deletions',
      syncConflict: 'Conflict policy',
      taskEnabled: 'Allow remote tasks',
      execEnabled: 'Allow command execution',
      save: 'Save configuration',
      noRootsWarning: 'Host mode requires at least one workspace root.',
      tlsFilesHint: 'To use tls.mode "files", set tls.certFile/tls.keyFile in the profile YAML.',
      auditTitle: 'Local audit',
      auditEmpty: 'No audit entries yet.',
      auditHint: 'The newest 50 entries from this profile’s dsh-link audit log.',
      time: 'Time',
      action: 'Action',
      result: 'Result',
      loadAudit: 'Load audit',
      listenerStarting: 'starting',
      listenerListening: 'listening',
      listenerDegraded: 'degraded',
      listenerError: 'error',
      listenerOff: 'off',
      listenerUnknown: 'unknown',
      openSettings: 'Remote link',
      copy: 'Copy',
      cancel: 'Cancel',
      noneYet: '—',
      defaultBadge: 'default',
      noCapabilities: 'none',
      uiUnavailable: 'The settings API is unavailable. Open this page through the DSH Web GUI, or confirm the plugin is active.',
    }

    const zh = {
      nav: '远程互联',
      title: '远程工作区互联',
      subtitle: '配对另一台 DSH，管理它的工作区访问，并在这里集中调整本机角色与监听配置。',
      sessionsPanel: '远程对话',
      sessionsTitle: '远程对话',
      sessionsSubtitle: '查看并继续已配对主机上的会话。',
      sessionsPeer: '主机',
      sessionsRefresh: '刷新',
      sessionsEmpty: '这个工作区里没有会话。',
      sessionsNoPeers: '还没有配对的主机。',
      sessionsPick: '选择一个会话查看。',
      sessionsCompose: '给对端 DSH 发消息…',
      sessionsSend: '发送',
      sessionsSending: '发送中…',
      sessionsSent: '消息已接收。',
      sessionsHint: '发送时对端会恢复已保存的会话；工具审批仍在被控端。',
      shareSession: '共享',
      sharing: '共享中…',
      shareCopied: '已复制',
      shareFailed: '共享失败',
      shareHint: '为已配对的控制端复制这条会话的临时链接。',
      shareLink: '共享会话',
      shareLinkPlaceholder: '粘贴 dshlink://session 链接',
      shareOpen: '打开',
      shareInvalid: '会话链接无效。',
      sharePeerMissing: '这个链接属于尚未配对的 peer。',
      shareReadOnly: '只读',
      shareWritable: '可继续',
      shareClose: '关闭',
      shareExpires: '到期',
      shares: '共享',
      sharesTitle: '已共享会话',
      sharesHint: '链接只在创建时显示；过期或撤销后不能使用。',
      noShares: '没有有效共享。',
      shareRevoked: '共享已撤销。',
      sessionsLive: '运行中',
      sessionsCold: '已保存',
      you: '你',
      assistant: '助手',
      tool: '工具',
      'cap.read': '读',
      'cap.write': '写',
      'cap.sync': '同步',
      'cap.task': '任务',
      'cap.exec': '执行',
      capRead: '读',
      capWrite: '写',
      capSync: '同步',
      capTask: '任务',
      capExec: '执行',
      capSession: '会话',
      'cap.session': '会话',
      'cap.session.send': '发送消息',
      capSessionSend: '发送消息',
      loading: '加载中…',
      refresh: '刷新',
      close: '关闭',
      error: '操作失败',
      savedRestart: '已保存。插件会重启以应用配置；如果页面断开，请刷新。',
      peerAdded: '已配对。',
      removed: '已移除。',
      approved: '已批准。',
      denied: '已拒绝。',
      defaultSet: '默认 peer 已更新。',
      copied: '已复制。',
      copyFailed: '复制失败，请手动选择文本。',
      overview: '概览',
      peers: 'Peer',
      host: '被控端',
      approvals: '审批',
      config: '配置',
      audit: '审计',
      role: '角色',
      device: '设备',
      listener: '监听器',
      fingerprint: '证书指纹',
      peerCount: 'Peer 数',
      pendingCount: '待审批',
      defaultPeer: '默认 peer',
      none: '无',
      status: '状态',
      address: '地址',
      grants: '授予',
      actions: '操作',
      addPeer: '配对一台主机',
      addressHint: 'host:port，例如 10.147.20.5:47821',
      code: '配对码',
      pin: '证书指纹',
      name: '显示名称',
      allowAny: '允许未固定证书的 TLS（高级）',
      probe: '探测证书',
      pair: '配对',
      probeResult: '远端证书',
      peerList: '已配对主机',
      noPeers: '还没有 peer。用上面的表单配对一台。',
      setDefault: '设为默认',
      remove: '移除',
      confirmRemove: '确认移除',
      hostPairing: '配对控制端',
      createCode: '生成配对码',
      noCode: '先生成一次性配对码，然后在控制端执行对应的 /link add 命令。',
      codeExpires: '过期时间',
      copyCommand: '复制 /link add 命令',
      trusted: '受信任控制端',
      noTrusted: '还没有已配对的控制端。',
      revoke: '撤销',
      confirmRevoke: '确认撤销',
      noPending: '没有待审批请求。',
      capability: '能力',
      peer: 'Peer',
      summary: '请求',
      pendingApprovals: '待审批',
      approve: '批准',
      deny: '拒绝',
      configTitle: '本机配置',
      configHint: '修改角色、监听、TLS 或根目录会重启插件。高级限制和 TLS 证书路径仍请在 profile YAML 中配置。',
      roleClient: '控制端（client）',
      roleHost: '工作区端（host）',
      roleBoth: '两者（both）',
      roleOff: '关闭（off）',
      listenHost: '监听地址',
      listenPort: '监听端口',
      tlsMode: 'TLS 模式',
      allowInsecureLabel: '允许非 loopback 监听且不使用 TLS',
      workspaceRoots: '工作区根（每行一个）',
      localRoots: '本地同步源（每行一个）',
      chooseDirectory: '选择目录…',
      waitingDirectory: '等待系统目录选择…',
      browseTitle: '选择目录',
      selectThisDirectory: '选择此目录',
      showHidden: '显示隐藏目录',
      browseEmpty: '没有子目录',
      truncatedList: '条目过多，已截断',
      modeTitle: '这台机器做什么？',
      modeClientTitle: '控制端',
      modeClientDesc: '用本机 DSH 操作另一台电脑的工作区，不监听端口。',
      modeHostTitle: '被控端',
      modeHostDesc: '允许另一台 DSH 操作本机工作区，会监听一个地址。',
      modeBothTitle: '两者',
      modeBothDesc: '既作为控制端，也作为被控端。',
      modeOffTitle: '关闭',
      modeOffDesc: '在本机停止远程互联功能。',
      workspaceTitle: '允许访问的工作区',
      workspaceHint: '选择目录即可加入；需要多个根时继续添加。',
      addDirectory: '添加目录…',
      noRootsYet: '还没有工作区目录。',
      listenAddress: '监听地址',
      listenHint: '选择 ZeroTier、WireGuard 或局域网地址；默认端口 47821，TLS 自签名。',
      clientNoListener: '控制端不需要监听。到 Peer 页面粘贴被控端的一次性配对信息即可。',
      goPair: '去配对',
      advanced: '高级设置',
      advancedHint: '默认值适合大多数情况；只在需要改端口、TLS、授予或限制时展开。',
      pairLink: '配对信息',
      pairLinkHint: '从被控端“复制配对信息”得到，包含一次性配对码，请勿分享。',
      oneClickPair: '一键配对',
      badPairingLink: '配对信息无效，请从被控端重新复制。',
      copyPairingLink: '复制配对信息',
      manualPair: '手动填写',
      saveAndApply: '保存并应用',
      defaultGrants: '新 peer 的默认授予',
      requireApproval: '需要审批',
      syncVerify: '同步校验',
      syncDelete: '允许同步删除',
      syncConflict: '冲突策略',
      taskEnabled: '允许远程任务',
      execEnabled: '允许命令执行',
      save: '保存配置',
      noRootsWarning: 'host 模式至少需要一个工作区根。',
      tlsFilesHint: '使用 tls.mode "files" 时，请在 profile YAML 中设置 tls.certFile / tls.keyFile。',
      auditTitle: '本机审计',
      auditEmpty: '还没有审计记录。',
      auditHint: '显示当前 profile 的 dsh-link 审计日志最近 50 条。',
      time: '时间',
      action: '动作',
      result: '结果',
      loadAudit: '加载审计',
      listenerStarting: '启动中',
      listenerListening: '监听中',
      listenerDegraded: '降级',
      listenerError: '错误',
      listenerOff: '未启用',
      listenerUnknown: '未知',
      openSettings: '远程互联',
      copy: '复制',
      cancel: '取消',
      noneYet: '—',
      defaultBadge: '默认',
      noCapabilities: '无',
      uiUnavailable: '设置 API 不可用。请通过 DSH Web GUI 打开此页，或确认插件已激活。',
    }

    const CSS = `
      .dsh-link-page{display:flex;flex-direction:column;gap:16px;padding:2px 2px 28px;max-width:920px;color:inherit;font:inherit}
      .dsh-link-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
      .dsh-link-title{margin:0;font-size:20px;line-height:1.3;font-weight:650;letter-spacing:-.01em}
      .dsh-link-sub{margin:4px 0 0;font-size:13px;line-height:1.55;opacity:.68;max-width:680px}
      .dsh-link-tabs{display:flex;flex-wrap:wrap;gap:6px;padding-bottom:8px;border-bottom:1px solid color-mix(in srgb,currentColor 14%,transparent)}
      .dsh-link-tab{font:inherit;font-size:13px;color:inherit;background:transparent;border:1px solid transparent;border-radius:8px;padding:5px 9px;cursor:pointer;opacity:.7}
      .dsh-link-tab:hover{opacity:1;background:color-mix(in srgb,currentColor 6%,transparent)}
      .dsh-link-tab[aria-pressed="true"]{opacity:1;font-weight:600;border-color:color-mix(in srgb,currentColor 22%,transparent);background:color-mix(in srgb,currentColor 6%,transparent)}
      .dsh-link-card{border:1px solid color-mix(in srgb,currentColor 16%,transparent);border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:10px;background:color-mix(in srgb,currentColor 2.5%,transparent);min-width:0}
      .dsh-link-card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
      .dsh-link-card-title{margin:0;font-size:14px;font-weight:650}
      .dsh-link-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
      .dsh-link-kv{display:grid;grid-template-columns:150px minmax(0,1fr);gap:6px 12px;margin:0;font-size:13px;line-height:1.5}
      .dsh-link-kv dt{margin:0;opacity:.62}
      .dsh-link-kv dd{margin:0;word-break:break-word;min-width:0}
      .dsh-link-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;word-break:break-all}
      .dsh-link-btn{font:inherit;font-size:13px;color:inherit;background:transparent;border:1px solid color-mix(in srgb,currentColor 24%,transparent);border-radius:8px;padding:5px 10px;cursor:pointer;line-height:1.4}
      .dsh-link-btn:hover:not(:disabled){background:color-mix(in srgb,currentColor 7%,transparent)}
      .dsh-link-btn[data-primary="true"]{font-weight:600;border-color:color-mix(in srgb,currentColor 40%,transparent)}
      .dsh-link-btn[data-danger="true"]{border-color:color-mix(in srgb,#d33 45%,transparent)}
      .dsh-link-btn:disabled{opacity:.45;cursor:not-allowed}
      .dsh-link-input,.dsh-link-select,.dsh-link-textarea{font:inherit;font-size:13px;color:inherit;background:transparent;border:1px solid color-mix(in srgb,currentColor 22%,transparent);border-radius:8px;padding:6px 8px;min-width:0;box-sizing:border-box}
      .dsh-link-textarea{width:100%;resize:vertical;min-height:64px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
      .dsh-link-input:focus,.dsh-link-select:focus,.dsh-link-textarea:focus{outline:2px solid color-mix(in srgb,currentColor 28%,transparent);outline-offset:1px}
      .dsh-link-field{display:flex;flex-direction:column;gap:4px;font-size:12px;min-width:0}
      .dsh-link-field-label{opacity:.7}
      .dsh-link-hint{font-size:11px;line-height:1.45;opacity:.55}
      .dsh-link-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 12px}
      .dsh-link-span{grid-column:1/-1}
      .dsh-link-checks{display:flex;flex-wrap:wrap;gap:8px 14px;font-size:12px}
      .dsh-link-check{display:inline-flex;align-items:center;gap:6px;cursor:pointer}
      .dsh-link-msg{font-size:12.5px;line-height:1.5;padding:8px 10px;border-radius:8px;border:1px solid color-mix(in srgb,currentColor 18%,transparent);background:color-mix(in srgb,currentColor 3%,transparent);word-break:break-word}
      .dsh-link-msg[data-kind="error"]{color:#b42318;color:light-dark(#b42318,#ffb4ab);border-color:color-mix(in srgb,#d33 40%,transparent)}
      .dsh-link-msg[data-kind="ok"]{color:#18794e;color:light-dark(#18794e,#6fdd9a);border-color:color-mix(in srgb,#1a7f4b 35%,transparent)}
      .dsh-link-list{display:flex;flex-direction:column;gap:8px}
      .dsh-link-item{border:1px solid color-mix(in srgb,currentColor 15%,transparent);border-radius:10px;padding:10px;display:flex;flex-direction:column;gap:8px;min-width:0}
      .dsh-link-item-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
      .dsh-link-badge{font-size:10.5px;line-height:1.6;border:1px solid color-mix(in srgb,currentColor 20%,transparent);border-radius:999px;padding:0 7px;opacity:.72;white-space:nowrap}
      .dsh-link-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
      .dsh-link-modes{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
      .dsh-link-mode{display:flex;gap:8px;align-items:flex-start;border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:10px;padding:10px;cursor:pointer;min-width:0}
      .dsh-link-mode[data-selected="true"]{border-color:color-mix(in srgb,currentColor 40%,transparent);background:color-mix(in srgb,currentColor 5%,transparent)}
      .dsh-link-mode input{margin-top:2px}
      .dsh-link-mode>span{display:flex;flex-direction:column;gap:2px;font-size:12px;min-width:0}
      .dsh-link-mode strong{font-size:13px}
      .dsh-link-advanced{border-top:1px dashed color-mix(in srgb,currentColor 18%,transparent);padding-top:10px;display:flex;flex-direction:column;gap:10px}
      .dsh-link-advanced summary{cursor:pointer;font-size:12px;opacity:.7}
      .dsh-link-empty{font-size:13px;opacity:.6;padding:6px 0}
      .dsh-link-footer{display:flex;justify-content:space-between;align-items:center;gap:10px;font-size:11px;opacity:.5;padding-top:4px}
      .dsh-link-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:16px;letter-spacing:.08em;padding:8px 10px;border-radius:8px;border:1px dashed color-mix(in srgb,currentColor 30%,transparent);align-self:flex-start}
      .dsh-link-share-button{font:inherit;font-size:12px;line-height:1;padding:5px 9px;border-radius:6px;border:1px solid color-mix(in srgb,currentColor 18%,transparent);background:transparent;color:inherit;cursor:pointer;white-space:nowrap}
      .dsh-link-share-button:hover:not(:disabled){background:color-mix(in srgb,currentColor 8%,transparent)}
      .dsh-link-share-button:disabled{opacity:.6;cursor:default}
      .dsh-link-share-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
      .dsh-link-share-input{flex:1;min-width:220px;font:inherit;font-size:12px;padding:6px 9px;border-radius:7px;border:1px solid color-mix(in srgb,currentColor 18%,transparent);background:transparent;color:inherit}
      .dsh-link-remote-share{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px;padding:7px 10px;border-radius:8px;background:color-mix(in srgb,currentColor 7%,transparent)}
      .dsh-link-remote-share-badge{font-size:10px;padding:2px 6px;border-radius:999px;background:color-mix(in srgb,currentColor 12%,transparent);opacity:.8}
      .dsh-link-remote-page{height:100%;min-height:0;display:flex;flex-direction:column;gap:12px;padding:calc(var(--dsh-frame-top-clearance,0px) + 12px) 16px 16px;box-sizing:border-box}
      .dsh-link-remote-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap}
      .dsh-link-remote-title{font-size:16px;margin:0}
      .dsh-link-remote-subtitle{font-size:12px;opacity:.6;margin:2px 0 0}
      .dsh-link-remote-tools{display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap}
      .dsh-link-remote-peer{display:flex;flex-direction:column;gap:4px;font-size:11px;opacity:.8}
      .dsh-link-remote-body{display:flex;flex:1;min-height:0;gap:12px}
      .dsh-link-remote-list{width:240px;min-width:180px;overflow:auto;border-right:1px solid color-mix(in srgb,currentColor 14%,transparent);padding-right:8px;display:flex;flex-direction:column;gap:4px}
      .dsh-link-remote-session{display:flex;flex-direction:column;gap:3px;text-align:left;padding:8px;border:0;border-radius:8px;background:transparent;color:inherit;cursor:pointer;font:inherit}
      .dsh-link-remote-session:hover{background:color-mix(in srgb,currentColor 6%,transparent)}
      .dsh-link-remote-session[data-active=true]{background:color-mix(in srgb,currentColor 10%,transparent)}
      .dsh-link-remote-session-title{font-size:13px;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
      .dsh-link-remote-session-meta{display:flex;align-items:center;gap:6px;font-size:10px;opacity:.55;overflow:hidden;white-space:nowrap}
      .dsh-link-remote-dot{width:6px;height:6px;border-radius:50%;background:color-mix(in srgb,currentColor 35%,transparent);flex:none}
      .dsh-link-remote-dot[data-live=true]{background:#3fb950}
      .dsh-link-remote-chat{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;gap:8px}
      .dsh-link-remote-chat-head{display:flex;gap:8px;align-items:baseline;min-height:20px}
      .dsh-link-remote-log{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:10px;padding:4px 2px}
      .dsh-link-remote-message{display:flex;flex-direction:column;gap:3px;max-width:92%}
      .dsh-link-remote-message[data-role=user]{align-self:flex-end;align-items:flex-end}
      .dsh-link-remote-message[data-role=assistant]{align-self:flex-start}
      .dsh-link-remote-message[data-tool=true]{max-width:100%;opacity:.78}
      .dsh-link-remote-message-head{display:flex;gap:8px;font-size:10px;opacity:.55}
      .dsh-link-remote-message-text{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.55;padding:7px 10px;border-radius:10px;background:color-mix(in srgb,currentColor 6%,transparent)}
      .dsh-link-remote-message[data-role=user] .dsh-link-remote-message-text{background:color-mix(in srgb,currentColor 12%,transparent)}
      .dsh-link-remote-message[data-tool=true] .dsh-link-remote-message-text{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;background:transparent;padding:2px 0}
      .dsh-link-remote-message[data-error=true] .dsh-link-remote-message-text{color:#f85149}
      .dsh-link-remote-compose{display:flex;gap:8px;align-items:flex-end}
      .dsh-link-remote-compose .dsh-link-textarea{flex:1;min-height:44px;max-height:160px;resize:vertical}
      .dsh-link-remote-empty{display:flex;align-items:center;justify-content:center;flex:1;font-size:13px;opacity:.55;padding:24px;text-align:center}
      .dsh-link-error{font-size:12px;color:#f85149;background:color-mix(in srgb,#f85149 10%,transparent);padding:8px 10px;border-radius:8px}
      @media (max-width:680px){.dsh-link-remote-body{flex-direction:column}.dsh-link-remote-list{width:auto;max-height:160px;border-right:0;border-bottom:1px solid color-mix(in srgb,currentColor 14%,transparent);padding:0 0 8px}}
      @media (max-width:680px){.dsh-link-grid{grid-template-columns:1fr}.dsh-link-modes{grid-template-columns:1fr}.dsh-link-kv{grid-template-columns:1fr}.dsh-link-kv dt{margin-top:4px}}
    `

    async function request(path, options) {
      let response
      try {
        response = await fetch(path, {
          credentials: 'same-origin',
          cache: 'no-store',
          ...options,
        })
      } catch (error) {
        throw new Error(error instanceof Error ? error.message : String(error))
      }
      const text = await response.text()
      let body
      try {
        body = text ? JSON.parse(text) : {}
      } catch {
        throw new Error(`HTTP ${response.status}`)
      }
      if (!response.ok || body.ok === false) {
        const error = new Error(body?.error?.message ?? `HTTP ${response.status}`)
        error.status = response.status
        throw error
      }
      return body.result
    }

    const api = {
      state: () => request(`${API}/state`),
      action: (action, payload = {}) => request(`${API}/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, ...payload }),
      }),
    }

    function splitLines(text) {
      return String(text ?? '').split('\n').map(line => line.trim()).filter(Boolean)
    }

    function formatTime(value) {
      if (!value) return '—'
      try { return new Date(value).toLocaleString() } catch { return String(value) }
    }

    function toForm(config) {
      return {
        role: config.role,
        deviceName: config.deviceName,
        listenHost: config.listen.host,
        listenPort: String(config.listen.port),
        tlsMode: config.tls.mode,
        allowInsecure: config.allowInsecure,
        rootsText: config.workspaceRoots.join('\n'),
        localText: config.localRoots.join('\n'),
        defaults: [...config.grants.default],
        approvals: [...config.grants.requireApproval],
        syncVerify: config.sync.verify,
        syncAllowDelete: config.sync.allowDelete,
        syncConflict: config.sync.conflictPolicy,
        taskEnabled: config.task.enabled,
        execEnabled: config.exec.enabled,
      }
    }

    function buildConfig(form) {
      return {
        role: form.role,
        deviceName: form.deviceName.trim(),
        listen: { host: form.listenHost.trim(), port: Number(form.listenPort) },
        tls: { mode: form.tlsMode },
        allowInsecure: form.allowInsecure,
        workspaceRoots: splitLines(form.rootsText),
        localRoots: splitLines(form.localText),
        grants: { default: form.defaults, requireApproval: form.approvals },
        sync: { verify: form.syncVerify, allowDelete: form.syncAllowDelete, conflictPolicy: form.syncConflict },
        task: { enabled: form.taskEnabled },
        exec: { enabled: form.execEnabled },
      }
    }

    function Btn({ children, onClick, disabled, primary, danger, title }) {
      return h('button', {
        type: 'button',
        className: 'dsh-link-btn',
        'data-primary': primary ? 'true' : undefined,
        'data-danger': danger ? 'true' : undefined,
        disabled,
        title,
        onClick,
      }, children)
    }

    function Field({ label, hint, children }) {
      return h('label', { className: 'dsh-link-field' },
        h('span', { className: 'dsh-link-field-label' }, label),
        children,
        hint ? h('span', { className: 'dsh-link-hint' }, hint) : null)
    }

    function Card({ title, actions, children }) {
      return h('section', { className: 'dsh-link-card' },
        title || actions ? h('div', { className: 'dsh-link-card-head' },
          h('h3', { className: 'dsh-link-card-title' }, title),
          actions ? h('div', { className: 'dsh-link-actions' }, actions) : null) : null,
        children)
    }

    function Msg({ kind, children }) {
      return h('div', { className: 'dsh-link-msg', 'data-kind': kind, role: 'status' }, children)
    }

    function Badge({ children }) {
      return h('span', { className: 'dsh-link-badge' }, children)
    }

    function RemoteLinkIcon({ size = 20 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 64 64',
        fill: 'none',
        'aria-hidden': 'true',
        style: { display: 'block' },
      },
        h('rect', { x: 6, y: 17, width: 21, height: 25, rx: 4, stroke: 'currentColor', 'stroke-width': 3 }),
        h('rect', { x: 37, y: 22, width: 21, height: 25, rx: 4, stroke: 'currentColor', 'stroke-width': 3 }),
        h('path', { d: 'M27 30.5h4.5l5 8H41', stroke: 'currentColor', 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
        h('circle', { cx: 27, cy: 30.5, r: 2.2, fill: 'currentColor' }),
        h('circle', { cx: 41, cy: 38.5, r: 2.2, fill: 'currentColor' }))
    }

    function RemoteLinkSection({ t, api: linkApi, close }) {
      const [snap, setSnap] = useState(null)
      const [form, setForm] = useState(null)
      const [error, setError] = useState('')
      const [flash, setFlash] = useState('')
      const [busy, setBusy] = useState(false)
      const [tab, setTab] = useState('overview')
      const [pairing, setPairing] = useState(null)
      const [probe, setProbe] = useState(null)
      const [audit, setAudit] = useState(null)
      const [shares, setShares] = useState(null)
      const [confirmId, setConfirmId] = useState('')
      const [copied, setCopied] = useState('')
      const [add, setAdd] = useState({ address: '', code: '', pin: '', name: '', allowAny: false })
      const [pairLink, setPairLink] = useState('')
      const [picking, setPicking] = useState(false)
      const [browser, setBrowser] = useState(null)
      const [browserHidden, setBrowserHidden] = useState(false)
      const [browserBusy, setBrowserBusy] = useState(false)

      const load = useCallback(async () => {
        try {
          const next = await linkApi.state()
          setSnap(next)
          setForm(toForm(next.config))
          setError('')
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
        }
      }, [linkApi])

      useEffect(() => { void load() }, [load])

      const run = useCallback(async (action, payload = {}, successKey) => {
        setBusy(true)
        setError('')
        setFlash('')
        try {
          const result = await linkApi.action(action, payload)
          await load()
          if (successKey) setFlash(t(successKey))
          return result
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
          return null
        } finally {
          setBusy(false)
        }
      }, [linkApi, load, t])

      const loadAudit = useCallback(async () => {
        try {
          const result = await linkApi.action('audit', { count: 50 })
          setAudit(result.entries)
          setError('')
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
        }
      }, [linkApi])

      useEffect(() => {
        if (tab === 'audit' && audit === null) void loadAudit()
      }, [tab, audit, loadAudit])

      const loadShares = useCallback(async () => {
        try {
          const result = await linkApi.action('shares', {})
          setShares(result.shares ?? [])
          setError('')
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
        }
      }, [linkApi])

      useEffect(() => {
        if (tab === 'shares' && shares === null) void loadShares()
      }, [tab, shares, loadShares])

      const copy = useCallback(async (label, text) => {
        try {
          await navigator.clipboard.writeText(text)
          setCopied(label)
          setTimeout(() => setCopied(''), 1500)
        } catch {
          setError(t('copyFailed'))
        }
      }, [t])

      const update = (key, value) => setForm(previous => (previous ? { ...previous, [key]: value } : previous))
      const toggleCap = (key, capability) => setForm(previous => {
        if (!previous) return previous
        const set = new Set(previous[key])
        if (set.has(capability)) set.delete(capability)
        else set.add(capability)
        return { ...previous, [key]: [...set] }
      })

      const appendPath = (target, path) => {
        if (!path) return
        setForm(previous => {
          if (!previous) return previous
          const key = target === 'local' ? 'localText' : 'rootsText'
          const lines = splitLines(previous[key])
          if (!lines.includes(path)) lines.push(path)
          return { ...previous, [key]: lines.join('\n') }
        })
      }

      const removeRoot = path => setForm(previous => (previous
        ? { ...previous, rootsText: splitLines(previous.rootsText).filter(item => item !== path).join('\n') }
        : previous))

      const chooseDirectory = async target => {
        setPicking(true)
        setError('')
        setFlash('')
        try {
          const result = await linkApi.action('pickDirectory', {})
          if (result?.kind === 'native') {
            if (result.path) appendPath(target, result.path)
          } else if (result?.kind === 'browse') {
            setBrowser({ target, listing: result.listing })
            setBrowserHidden(false)
          } else {
            throw new Error('unsupported directory picker')
          }
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
        } finally {
          setPicking(false)
        }
      }

      const browseTo = async path => {
        setBrowserBusy(true)
        setError('')
        try {
          const result = await linkApi.action('browseDirectory', { path })
          setBrowser(previous => (previous ? { ...previous, listing: result.listing } : previous))
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
        } finally {
          setBrowserBusy(false)
        }
      }

      const save = async () => {
        if (!form) return
        setBusy(true)
        setError('')
        setFlash('')
        try {
          await linkApi.action('config', { config: buildConfig(form) })
          setFlash(t('savedRestart'))
          setTimeout(() => { void load() }, 2500)
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
        } finally {
          setBusy(false)
        }
      }

      const isHost = snap?.capabilities?.host === true
      const isClient = snap?.capabilities?.client === true
      const listener = snap?.listener
      const listenerState = listener?.state ?? (isHost ? 'starting' : 'off')
      const listenerText = t(`listener${listenerState[0].toUpperCase()}${listenerState.slice(1)}`)
      const tabs = [
        ['overview', t('overview')],
        ...(isClient ? [['peers', t('peers')]] : []),
        ...(isHost ? [['host', t('host')], ['shares', t('shares')], ['approvals', t('approvals')]] : []),
        ['config', t('config')],
        ['audit', t('audit')],
      ]

      const header = h('div', { className: 'dsh-link-head' },
        h('div', null,
          h('h2', { className: 'dsh-link-title' }, t('title')),
          h('p', { className: 'dsh-link-sub' }, t('subtitle'))),
        h('div', { className: 'dsh-link-actions' },
          h(Btn, { onClick: () => { void load() }, disabled: busy }, t('refresh'))))

      const messages = [
        error ? h(Msg, { key: 'error', kind: 'error' }, error) : null,
        flash ? h(Msg, { key: 'flash', kind: 'ok' }, flash) : null,
        picking ? h(Msg, { key: 'picking', kind: 'ok' }, t('waitingDirectory')) : null,
      ]

      if (!snap) {
        return h('div', { className: 'dsh-link-page' },
          h('style', null, CSS),
          header,
          messages,
          h(Card, { title: t('loading') }, h('div', { className: 'dsh-link-empty' }, t('loading'))))
      }

      const tabBar = h('div', { className: 'dsh-link-tabs', role: 'tablist' },
        tabs.map(([id, label]) => h('button', {
          key: id,
          type: 'button',
          role: 'tab',
          className: 'dsh-link-tab',
          'aria-pressed': tab === id ? 'true' : 'false',
          onClick: () => setTab(id),
        }, label)))

      let content = null

      if (tab === 'overview') {
        content = h('div', { className: 'dsh-link-list' },
          h(Card, {
            title: t('status'),
            actions: h(Btn, { onClick: () => { void load() }, disabled: busy }, t('refresh')),
          },
            h('dl', { className: 'dsh-link-kv' },
              h('dt', null, t('role')),
              h('dd', null, t(`role${snap.role[0].toUpperCase()}${snap.role.slice(1)}`)),
              h('dt', null, t('device')),
              h('dd', null, `${snap.device.name} (${snap.device.id})`),
              h('dt', null, t('listener')),
              h('dd', null, `${listenerText}${listener?.address ? ` · ${listener.address}` : ''}`),
              h('dt', null, t('fingerprint')),
              h('dd', null, listener?.fingerprint
                ? h('span', { className: 'dsh-link-mono' }, listener.fingerprint)
                : t('noneYet')),
              h('dt', null, t('peerCount')),
              h('dd', null, String(snap.peers.length)),
              h('dt', null, t('pendingCount')),
              h('dd', null, String(snap.approvals.length)),
              h('dt', null, t('defaultPeer')),
              h('dd', null, snap.peers.find(peer => peer.default)?.name ?? t('none'))),
            listener?.error ? h(Msg, { kind: 'error' }, listener.error) : null,
            listener?.fingerprint
              ? h('div', { className: 'dsh-link-actions' },
                h(Btn, { onClick: () => { void copy('fingerprint', listener.fingerprint) } }, copied === 'fingerprint' ? t('copied') : t('copy')))
              : null))
      }

      if (tab === 'peers' && isClient) {
        const manualForm = h('details', { className: 'dsh-link-advanced' },
          h('summary', null, t('manualPair')),
          h('div', { className: 'dsh-link-grid' },
            h(Field, { label: t('address'), hint: t('addressHint') },
              h('input', {
                className: 'dsh-link-input',
                value: add.address,
                placeholder: '10.147.20.5:47821',
                onChange: event => setAdd({ ...add, address: event.target.value }),
              })),
            h(Field, { label: t('code') },
              h('input', {
                className: 'dsh-link-input',
                value: add.code,
                placeholder: 'ABCD-EFGH-JKMN-PQRS',
                onChange: event => setAdd({ ...add, code: event.target.value }),
              })),
            h(Field, { label: t('pin'), hint: t('probe') },
              h('input', {
                className: 'dsh-link-input',
                value: add.pin,
                placeholder: 'sha256 fingerprint',
                onChange: event => setAdd({ ...add, pin: event.target.value }),
              })),
            h(Field, { label: t('name') },
              h('input', {
                className: 'dsh-link-input',
                value: add.name,
                placeholder: 'office-mac',
                onChange: event => setAdd({ ...add, name: event.target.value }),
              }))),
          h('label', { className: 'dsh-link-check' },
            h('input', {
              type: 'checkbox',
              checked: add.allowAny,
              onChange: event => setAdd({ ...add, allowAny: event.target.checked }),
            }),
            h('span', null, t('allowAny'))),
          h('div', { className: 'dsh-link-actions' },
            h(Btn, {
              onClick: async () => {
                const result = await run('probe', { address: add.address })
                if (result) setProbe(result)
              },
              disabled: busy || add.address.trim().length === 0,
            }, t('probe')),
            h(Btn, {
              primary: true,
              onClick: async () => {
                const result = await run('add', {
                  address: add.address,
                  code: add.code,
                  pin: add.pin,
                  name: add.name,
                  allowAnyCertificate: add.allowAny,
                }, 'peerAdded')
                if (result) setAdd({ address: '', code: '', pin: '', name: '', allowAny: false })
              },
              disabled: busy || add.address.trim().length === 0 || add.code.trim().length === 0,
            }, t('pair'))),
          probe ? h(Msg, { kind: 'ok' },
            h('div', null, `${t('probeResult')}: ${probe.address}`),
            h('div', { className: 'dsh-link-mono' }, probe.fingerprint || t('noneYet')),
            h('div', { className: 'dsh-link-actions' },
              probe.fingerprint ? h(Btn, {
                onClick: () => { void copy('probe', probe.fingerprint) },
              }, copied === 'probe' ? t('copied') : t('copy')) : null)) : null)

        const oneClick = h(Card, { title: t('oneClickPair') },
          h(Field, { label: t('pairLink'), hint: t('pairLinkHint') },
            h('input', {
              className: 'dsh-link-input',
              value: pairLink,
              placeholder: 'dshlink://pair?address=...',
              onChange: event => setPairLink(event.target.value),
            })),
          h('div', { className: 'dsh-link-actions' },
            h(Btn, {
              primary: true,
              disabled: busy || pairLink.trim().length === 0,
              onClick: async () => {
                const parsed = parsePairLink(pairLink)
                if (!parsed) {
                  setError(t('badPairingLink'))
                  return
                }
                const result = await run('add', parsed, 'peerAdded')
                if (result) setPairLink('')
              },
            }, t('pair'))),
          manualForm)

        const peerList = h(Card, { title: t('peerList') },
          snap.peers.length === 0
            ? h('div', { className: 'dsh-link-empty' }, t('noPeers'))
            : h('div', { className: 'dsh-link-list' }, snap.peers.map(peer => h('div', { key: peer.id, className: 'dsh-link-item' },
              h('div', { className: 'dsh-link-item-head' },
                h('strong', null, peer.name || peer.id),
                peer.default ? h(Badge, null, t('defaultBadge')) : null),
              h('div', { className: 'dsh-link-mono' }, peer.address),
              h('div', { className: 'dsh-link-hint' }, `${t('grants')}: ${peer.grants.join(', ') || t('noCapabilities')}`),
              h('div', { className: 'dsh-link-actions' },
                !peer.default ? h(Btn, {
                  onClick: async () => { await run('use', { peer: peer.id }, 'defaultSet') },
                  disabled: busy,
                }, t('setDefault')) : null,
                h(Btn, {
                  danger: confirmId === `peer:${peer.id}`,
                  onClick: async () => {
                    if (confirmId !== `peer:${peer.id}`) { setConfirmId(`peer:${peer.id}`); return }
                    const result = await run('remove', { peer: peer.id }, 'removed')
                    if (result) setConfirmId('')
                  },
                  disabled: busy,
                }, confirmId === `peer:${peer.id}` ? t('confirmRemove') : t('remove')))))))

        content = h('div', { className: 'dsh-link-list' }, oneClick, peerList)
      }

      if (tab === 'host' && isHost) {
        const pairingCard = h(Card, { title: t('hostPairing') },
          pairing
            ? h('div', { className: 'dsh-link-list' },
              h('div', { className: 'dsh-link-code' }, pairing.code),
              h('dl', { className: 'dsh-link-kv' },
                h('dt', null, t('address')),
                h('dd', { className: 'dsh-link-mono' }, pairing.address),
                h('dt', null, t('fingerprint')),
                h('dd', { className: 'dsh-link-mono' }, pairing.fingerprint || t('noneYet')),
                h('dt', null, t('codeExpires')),
                h('dd', null, formatTime(pairing.expiresAt))),
              h('div', { className: 'dsh-link-actions' },
                h(Btn, {
                  primary: true,
                  onClick: () => { void copy('pairLink', buildPairingLink(pairing)) },
                }, copied === 'pairLink' ? t('copied') : t('copyPairingLink')),
                h(Btn, {
                  onClick: () => {
                    const command = `/link add ${pairing.address.replace(/^https?:\/\//, '')} --code ${pairing.code}`
                      + (pairing.fingerprint ? ` --pin ${pairing.fingerprint}` : ' --allow-any-cert')
                    void copy('command', command)
                  },
                }, copied === 'command' ? t('copied') : t('copyCommand'))),
              h('div', { className: 'dsh-link-hint' }, t('pairLinkHint')))
            : h('div', { className: 'dsh-link-empty' }, t('noCode')),
          h('div', { className: 'dsh-link-actions' },
            h(Btn, {
              primary: true,
              onClick: async () => {
                const result = await run('pair')
                if (result) setPairing(result)
              },
              disabled: busy || listenerState !== 'listening',
            }, t('createCode'))))

        const trustedList = h(Card, { title: t('trusted') },
          snap.trusted.length === 0
            ? h('div', { className: 'dsh-link-empty' }, t('noTrusted'))
            : h('div', { className: 'dsh-link-list' }, snap.trusted.map(peer => h('div', { key: peer.id, className: 'dsh-link-item' },
              h('div', { className: 'dsh-link-item-head' },
                h('strong', null, peer.name || peer.id),
                h('span', { className: 'dsh-link-mono' }, peer.id)),
              h('div', { className: 'dsh-link-hint' }, `${t('grants')}: ${peer.grants.join(', ') || t('noCapabilities')} · ${formatTime(peer.createdAt)}`),
              h('div', { className: 'dsh-link-actions' },
                h(Btn, {
                  danger: confirmId === `trusted:${peer.id}`,
                  onClick: async () => {
                    if (confirmId !== `trusted:${peer.id}`) { setConfirmId(`trusted:${peer.id}`); return }
                    const result = await run('revoke', { peer: peer.id }, 'removed')
                    if (result) setConfirmId('')
                  },
                  disabled: busy,
                }, confirmId === `trusted:${peer.id}` ? t('confirmRevoke') : t('revoke')))))))

        content = h('div', { className: 'dsh-link-list' }, pairingCard, trustedList)
      }

      if (tab === 'shares' && isHost) {
        content = h(Card, { title: t('sharesTitle') },
          h('div', { className: 'dsh-link-hint' }, t('sharesHint')),
          shares === null
            ? h('div', { className: 'dsh-link-empty' }, t('loading'))
            : shares.length === 0
              ? h('div', { className: 'dsh-link-empty' }, t('noShares'))
              : h('div', { className: 'dsh-link-list' }, shares.map(share => h('div', { key: share.id, className: 'dsh-link-item' },
                h('div', { className: 'dsh-link-item-head' },
                  h('strong', null, share.title || share.sessionId),
                  h('span', { className: 'dsh-link-mono' }, share.mode === 'read' ? t('shareReadOnly') : t('shareWritable'))),
                h('div', { className: 'dsh-link-hint' }, `${share.peerName} · ${t('shareExpires')} ${formatTime(share.expiresAt)}`),
                h('div', { className: 'dsh-link-actions' },
                  h(Btn, {
                    danger: confirmId === `share:${share.id}`,
                    onClick: async () => {
                      if (confirmId !== `share:${share.id}`) { setConfirmId(`share:${share.id}`); return }
                      const result = await run('revokeShare', { id: share.id }, 'shareRevoked')
                      if (result) { setShares(null); setConfirmId('') }
                    },
                    disabled: busy,
                  }, confirmId === `share:${share.id}` ? t('confirmRevoke') : t('revoke')))))))
      }

      if (tab === 'approvals' && isHost) {
        content = h(Card, { title: t('pendingApprovals') },
          snap.approvals.length === 0
            ? h('div', { className: 'dsh-link-empty' }, t('noPending'))
            : h('div', { className: 'dsh-link-list' }, snap.approvals.map(approval => h('div', { key: approval.id, className: 'dsh-link-item' },
              h('div', { className: 'dsh-link-item-head' },
                h('strong', null, approval.capability),
                h('span', { className: 'dsh-link-mono' }, approval.peerId)),
              h('div', { className: 'dsh-link-hint' }, approval.summary),
              h('div', { className: 'dsh-link-hint' }, `${t('codeExpires')}: ${formatTime(approval.expiresAt)}`),
              h('div', { className: 'dsh-link-actions' },
                h(Btn, {
                  primary: true,
                  onClick: async () => { await run('approve', { id: approval.id }, 'approved') },
                  disabled: busy,
                }, t('approve')),
                h(Btn, {
                  onClick: async () => { await run('deny', { id: approval.id }, 'denied') },
                  disabled: busy,
                }, t('deny')))))))
      }

      if (tab === 'config' && form) {
        const roots = splitLines(form.rootsText)
        const addressOptions = []
        const seenAddresses = new Set()
        const addAddress = (address, label) => {
          if (!address || seenAddresses.has(address)) return
          seenAddresses.add(address)
          addressOptions.push({ address, label })
        }
        addAddress('127.0.0.1', '127.0.0.1 (loopback)')
        for (const entry of snap.localAddresses ?? []) addAddress(entry.address, `${entry.name} · ${entry.address}`)
        addAddress(form.listenHost, form.listenHost)
        const isHostMode = form.role === 'host' || form.role === 'both'

        content = h(Card, { title: t('configTitle') },
          h('div', { className: 'dsh-link-field' },
            h('span', { className: 'dsh-link-field-label' }, t('modeTitle')),
            h('div', { className: 'dsh-link-modes' }, MODES.map(([value, titleKey, descKey]) => h('label', {
              key: value,
              className: 'dsh-link-mode',
              'data-selected': form.role === value ? 'true' : 'false',
            },
              h('input', {
                type: 'radio',
                name: 'dsh-link-role',
                checked: form.role === value,
                onChange: () => update('role', value),
              }),
              h('span', null,
                h('strong', null, t(titleKey)),
                h('span', { className: 'dsh-link-hint' }, t(descKey))))))),
          isHostMode ? h('div', { className: 'dsh-link-field' },
            h('div', { className: 'dsh-link-row' },
              h('span', { className: 'dsh-link-field-label' }, t('workspaceTitle')),
              h(Btn, {
                onClick: () => { void chooseDirectory('roots') },
                disabled: busy || picking,
              }, t('addDirectory'))),
            roots.length === 0
              ? h('div', { className: 'dsh-link-empty' }, t('noRootsYet'))
              : h('div', { className: 'dsh-link-list' }, roots.map(path => h('div', { key: path, className: 'dsh-link-item' },
                h('div', { className: 'dsh-link-item-head' },
                  h('span', { className: 'dsh-link-mono' }, path),
                  h(Btn, {
                    onClick: () => removeRoot(path),
                    disabled: busy,
                  }, t('remove')))))),
            h('div', { className: 'dsh-link-hint' }, t('workspaceHint'))) : null,
          isHostMode ? h(Field, { label: t('listenAddress'), hint: t('listenHint') },
            h('select', {
              className: 'dsh-link-select',
              value: form.listenHost,
              onChange: event => update('listenHost', event.target.value),
            },
              addressOptions.map(option => h('option', { key: option.address, value: option.address }, option.label)))) : null,
          form.role === 'client' ? h('div', { className: 'dsh-link-field' },
            h('div', { className: 'dsh-link-hint' }, t('clientNoListener')),
            h('div', { className: 'dsh-link-actions' },
              h(Btn, { onClick: () => setTab('peers') }, t('goPair')))) : null,
          form.role === 'off' ? h('div', { className: 'dsh-link-hint' }, t('modeOffDesc')) : null,
          isHostMode && roots.length === 0 ? h(Msg, { kind: 'error' }, t('noRootsWarning')) : null,
          h('details', { className: 'dsh-link-advanced' },
            h('summary', null, t('advanced')),
            h('div', { className: 'dsh-link-grid' },
              h(Field, { label: t('device') },
                h('input', {
                  className: 'dsh-link-input',
                  value: form.deviceName,
                  onChange: event => update('deviceName', event.target.value),
                })),
              h(Field, { label: t('listenPort') },
                h('input', {
                  className: 'dsh-link-input',
                  type: 'number',
                  min: 1,
                  max: 65535,
                  value: form.listenPort,
                  onChange: event => update('listenPort', event.target.value),
                })),
              h(Field, { label: t('tlsMode'), hint: form.tlsMode === 'files' ? t('tlsFilesHint') : undefined },
                h('select', {
                  className: 'dsh-link-select',
                  value: form.tlsMode,
                  onChange: event => update('tlsMode', event.target.value),
                },
                  ['self-signed', 'files', 'off'].map(mode => h('option', { key: mode, value: mode }, mode)))),
              h('div', { className: 'dsh-link-span' },
                h('label', { className: 'dsh-link-check' },
                  h('input', {
                    type: 'checkbox',
                    checked: form.allowInsecure,
                    onChange: event => update('allowInsecure', event.target.checked),
                  }),
                  h('span', null, t('allowInsecureLabel')))),
              h('div', { className: 'dsh-link-span' },
                h(Field, { label: t('workspaceRoots') },
                  h('textarea', {
                    className: 'dsh-link-textarea',
                    value: form.rootsText,
                    rows: 2,
                    onChange: event => update('rootsText', event.target.value),
                  }))),
              h('div', { className: 'dsh-link-span' },
                h('div', { className: 'dsh-link-field' },
                  h('div', { className: 'dsh-link-row' },
                    h('span', { className: 'dsh-link-field-label' }, t('localRoots')),
                    h(Btn, {
                      onClick: () => { void chooseDirectory('local') },
                      disabled: busy || picking,
                    }, t('chooseDirectory'))),
                  h('textarea', {
                    className: 'dsh-link-textarea',
                    value: form.localText,
                    rows: 2,
                    onChange: event => update('localText', event.target.value),
                  }))),
              h('div', { className: 'dsh-link-span' },
                h('div', { className: 'dsh-link-field-label' }, t('defaultGrants')),
                h('div', { className: 'dsh-link-checks' }, CAPS.map(capability => h('label', { key: capability, className: 'dsh-link-check' },
                  h('input', {
                    type: 'checkbox',
                    checked: form.defaults.includes(capability),
                    onChange: () => toggleCap('defaults', capability),
                  }),
                  h('span', null, t('cap.' + capability)))))),
              h('div', { className: 'dsh-link-span' },
                h('div', { className: 'dsh-link-field-label' }, t('requireApproval')),
                h('div', { className: 'dsh-link-checks' }, CAPS.map(capability => h('label', { key: capability, className: 'dsh-link-check' },
                  h('input', {
                    type: 'checkbox',
                    checked: form.approvals.includes(capability),
                    onChange: () => toggleCap('approvals', capability),
                  }),
                  h('span', null, t('cap.' + capability)))))),
              h(Field, { label: t('syncVerify') },
                h('select', {
                  className: 'dsh-link-select',
                  value: form.syncVerify,
                  onChange: event => update('syncVerify', event.target.value),
                },
                  ['auto', 'hash'].map(value => h('option', { key: value, value }, value)))),
              h(Field, { label: t('syncConflict') },
                h('select', {
                  className: 'dsh-link-select',
                  value: form.syncConflict,
                  onChange: event => update('syncConflict', event.target.value),
                },
                  ['fail', 'keep-both', 'prefer-local', 'prefer-remote'].map(value => h('option', { key: value, value }, value)))),
              h('label', { className: 'dsh-link-check' },
                h('input', {
                  type: 'checkbox',
                  checked: form.syncAllowDelete,
                  onChange: event => update('syncAllowDelete', event.target.checked),
                }),
                h('span', null, t('syncDelete'))),
              h('label', { className: 'dsh-link-check' },
                h('input', {
                  type: 'checkbox',
                  checked: form.taskEnabled,
                  onChange: event => update('taskEnabled', event.target.checked),
                }),
                h('span', null, t('taskEnabled'))),
              h('label', { className: 'dsh-link-check' },
                h('input', {
                  type: 'checkbox',
                  checked: form.execEnabled,
                  onChange: event => update('execEnabled', event.target.checked),
                }),
                h('span', null, t('execEnabled')))),
            h('div', { className: 'dsh-link-hint' }, t('advancedHint'))),
          browser ? h('div', { className: 'dsh-link-card' },
            h('div', { className: 'dsh-link-card-head' },
              h('h3', { className: 'dsh-link-card-title' },
                `${t('browseTitle')} · ${t(browser.target === 'local' ? 'localRoots' : 'workspaceRoots')}`),
              h(Btn, { onClick: () => setBrowser(null) }, t('cancel'))),
            h('div', { className: 'dsh-link-mono' }, browser.listing.path),
            h('div', { className: 'dsh-link-actions' },
              browser.listing.crumbs.map(crumb => h(Btn, {
                key: crumb.path,
                title: crumb.path,
                onClick: () => { void browseTo(crumb.path) },
                disabled: browserBusy,
              }, crumb.name || crumb.path))),
            h('label', { className: 'dsh-link-check' },
              h('input', {
                type: 'checkbox',
                checked: browserHidden,
                onChange: event => setBrowserHidden(event.target.checked),
              }),
              h('span', null, t('showHidden'))),
            browser.listing.entries.filter(entry => browserHidden || !entry.hidden).length === 0
              ? h('div', { className: 'dsh-link-empty' }, t('browseEmpty'))
              : h('div', { className: 'dsh-link-list' },
                browser.listing.entries
                  .filter(entry => browserHidden || !entry.hidden)
                  .map(entry => h('div', { key: entry.path, className: 'dsh-link-row' },
                    h(Btn, {
                      title: entry.path,
                      onClick: () => { void browseTo(entry.path) },
                      disabled: browserBusy,
                    }, entry.name)))),
            browser.listing.truncated ? h('div', { className: 'dsh-link-hint' }, t('truncatedList')) : null,
            h('div', { className: 'dsh-link-actions' },
              h(Btn, {
                primary: true,
                disabled: browserBusy,
                onClick: () => {
                  appendPath(browser.target, browser.listing.path)
                  setBrowser(null)
                  setBrowserHidden(false)
                },
              }, t('selectThisDirectory')))) : null,
          h('div', { className: 'dsh-link-hint' }, t('configHint')),
          h('div', { className: 'dsh-link-actions' },
            h(Btn, { primary: true, onClick: () => { void save() }, disabled: busy || picking }, t('saveAndApply'))))
      }

      if (tab === 'audit') {
        content = h(Card, {
          title: t('auditTitle'),
          actions: h(Btn, { onClick: () => { void loadAudit() }, disabled: busy }, t('refresh')),
        },
          h('div', { className: 'dsh-link-hint' }, t('auditHint')),
          !audit
            ? h('div', { className: 'dsh-link-empty' }, t('loading'))
            : audit.length === 0
              ? h('div', { className: 'dsh-link-empty' }, t('auditEmpty'))
              : h('div', { className: 'dsh-link-list' }, audit.map((entry, index) => h('div', { key: `${entry.ts}:${index}`, className: 'dsh-link-item' },
                h('div', { className: 'dsh-link-item-head' },
                  h('strong', null, entry.action ?? entry.method ?? 'rpc'),
                  h('span', { className: 'dsh-link-mono' }, entry.ts ? new Date(entry.ts).toLocaleString() : '')),
                h('div', { className: 'dsh-link-hint' },
                  `${entry.result ?? ''}${entry.errorCode ? ` · ${entry.errorCode}` : ''}${entry.peerId ? ` · ${entry.peerId}` : ''}`.trim())))))
      }

      const footer = h('div', { className: 'dsh-link-footer' },
        h('span', null, `dsh-link ${snap.version}`),
        close ? h(Btn, { onClick: close }, t('close')) : null)

      return h('div', { className: 'dsh-link-page' },
        h('style', null, CSS),
        header,
        messages,
        tabBar,
        content,
        footer)
    }

    function SessionShareAction({ sessionId, t, api }) {
      const [enabled, setEnabled] = useState(false)
      const [state, setState] = useState('idle')
      const [detail, setDetail] = useState('')

      useEffect(() => {
        let cancelled = false
        api.state().then(snapshot => {
          if (!cancelled) setEnabled(snapshot?.capabilities?.host === true)
        }).catch(() => {})
        return () => { cancelled = true }
      }, [api])

      if (!enabled) return null

      const share = async () => {
        if (state === 'busy') return
        setState('busy')
        setDetail('')
        try {
          const result = await api.action('createShare', { sessionId })
          await copyText(result.link)
          setState('copied')
          setDetail(t('shareCopied'))
          setTimeout(() => { setState('idle'); setDetail('') }, 2500)
        } catch (error) {
          setState('error')
          setDetail(String(error?.message ?? error))
        }
      }

      const label = state === 'busy' ? t('sharing')
        : state === 'copied' ? t('shareCopied')
          : state === 'error' ? t('shareFailed')
            : t('shareSession')
      return h('button', {
        type: 'button',
        className: 'dsh-link-share-button',
        onClick: () => { void share() },
        disabled: state === 'busy',
        title: state === 'error' ? detail : t('shareHint'),
        'aria-label': t('shareHint'),
      }, label)
    }

    function RemoteSessionsIcon({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      h('path', { d: 'M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H9l-4.5 4v-4.2A2.5 2.5 0 0 1 3 13.5v-8Z' }),
      h('path', { d: 'M7.5 8h9M7.5 11h5.5' }))
    }

    function RemoteSessionsPanel({ t, api }) {
      const [snap, setSnap] = useState(null)
      const [peer, setPeer] = useState('')
      const [sessions, setSessions] = useState([])
      const [selected, setSelected] = useState('')
      const [transcript, setTranscript] = useState(null)
      const [share, setShare] = useState(null)
      const [shareInput, setShareInput] = useState('')
      const [text, setText] = useState('')
      const [busy, setBusy] = useState(false)
      const [loading, setLoading] = useState(false)
      const [refreshToken, setRefreshToken] = useState(0)
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const logRef = useRef(null)

      useEffect(() => {
        let cancelled = false
        api.state().then(next => {
          if (cancelled) return
          setSnap(next)
          setPeer(current => {
            if (current) return current
            const peers = next.peers ?? []
            return peers.find(item => item.default)?.id ?? peers[0]?.id ?? ''
          })
        }).catch(err => { if (!cancelled) setError(String(err?.message ?? err)) })
        return () => { cancelled = true }
      }, [api])

      useEffect(() => {
        if (share) return
        if (!peer) { setSessions([]); setSelected(''); setTranscript(null); return }
        let cancelled = false
        setLoading(true)
        api.action('sessions', { peer }).then(result => {
          if (cancelled) return
          const list = result?.sessions ?? []
          setSessions(list)
          setSelected(current => list.some(item => item.id === current) ? current : (list[0]?.id ?? ''))
          setError('')
        }).catch(err => { if (!cancelled) setError(String(err?.message ?? err)) })
          .finally(() => { if (!cancelled) setLoading(false) })
        return () => { cancelled = true }
      }, [api, peer, refreshToken, share])

      useEffect(() => {
        if (share || !peer || !selected) { if (!share) setTranscript(null); return }
        let cancelled = false
        const pull = (quiet) => {
          api.action('transcript', { peer, sessionId: selected }).then(result => {
            if (!cancelled) { setTranscript(result); if (!quiet) setError('') }
          }).catch(err => { if (!cancelled && !quiet) setError(String(err?.message ?? err)) })
        }
        pull(false)
        const timer = setInterval(() => pull(true), 2000)
        return () => { cancelled = true; clearInterval(timer) }
      }, [api, peer, selected, refreshToken, share])

      useEffect(() => {
        if (!share) return
        let cancelled = false
        const pull = (quiet) => {
          api.action('shareRead', { peer: share.peer, token: share.token }).then(result => {
            if (!cancelled) { setTranscript(result); if (!quiet) setError('') }
          }).catch(err => { if (!cancelled && !quiet) setError(String(err?.message ?? err)) })
        }
        pull(false)
        const timer = setInterval(() => pull(true), 2000)
        return () => { cancelled = true; clearInterval(timer) }
      }, [api, share])

      useEffect(() => {
        const node = logRef.current
        if (node) node.scrollTop = node.scrollHeight
      }, [transcript])

      const openShare = async () => {
        const parsed = parseShareLink(shareInput)
        if (!parsed) { setError(t('shareInvalid')); return }
        const found = (snap?.peers ?? []).find(item => item.id === parsed.peer)
        if (!found) { setError(t('sharePeerMissing')); return }
        setBusy(true); setError(''); setNotice('')
        try {
          const result = await api.action('shareOpen', { peer: parsed.peer, token: parsed.token })
          setShare({
            peer: parsed.peer,
            token: parsed.token,
            sessionId: result.sessionId,
            mode: result.mode,
            title: result.title,
            expiresAt: result.expiresAt,
          })
          setPeer(parsed.peer)
          setSelected('')
          setTranscript(null)
          setShareInput('')
        } catch (err) {
          setError(String(err?.message ?? err))
        } finally {
          setBusy(false)
        }
      }

      const send = async () => {
        const value = text.trim()
        if (!value || !peer || (!selected && !share) || busy || share?.mode === 'read') return
        setBusy(true); setError(''); setNotice('')
        try {
          if (share) await api.action('sharePrompt', { peer: share.peer, token: share.token, text: value })
          else await api.action('prompt', { peer, sessionId: selected, text: value })
          setText('')
          setNotice(t('sessionsSent'))
          const result = share
            ? await api.action('shareRead', { peer: share.peer, token: share.token })
            : await api.action('transcript', { peer, sessionId: selected })
          setTranscript(result)
        } catch (err) {
          setError(String(err?.message ?? err))
        } finally {
          setBusy(false)
        }
      }

      const peers = snap?.peers ?? []
      const messages = transcript?.messages ?? []
      const selectedSession = sessions.find(item => item.id === selected)

      return h('div', { className: 'dsh-link-remote-page' },
        h('style', null, CSS),
        h('header', { className: 'dsh-link-remote-head' },
          h('div', null,
            h('h2', { className: 'dsh-link-remote-title' }, t('sessionsTitle')),
            h('p', { className: 'dsh-link-remote-subtitle' }, t('sessionsSubtitle'))),
          h('div', { className: 'dsh-link-remote-tools' },
            h('label', { className: 'dsh-link-remote-peer' },
              h('span', null, t('sessionsPeer')),
              h('select', {
                className: 'dsh-link-select',
                value: peer,
                onChange: event => { setPeer(event.target.value); setShare(null) },
                disabled: peers.length === 0,
              }, peers.map(item => h('option', { key: item.id, value: item.id }, item.name || item.id)))),
            h(Btn, {
              onClick: () => setRefreshToken(value => value + 1),
              disabled: !peer || busy,
            }, t('sessionsRefresh')))),
        error ? h('div', { className: 'dsh-link-error' }, error) : null,
        notice ? h('div', { className: 'dsh-link-hint' }, notice) : null,
        h('div', { className: 'dsh-link-share-bar' },
          h('input', {
            className: 'dsh-link-share-input',
            value: shareInput,
            placeholder: t('shareLinkPlaceholder'),
            onChange: event => setShareInput(event.target.value),
            onKeyDown: event => {
              if (event.key === 'Enter') { event.preventDefault(); void openShare() }
            },
          }),
          h(Btn, { onClick: () => { void openShare() }, disabled: !shareInput.trim() || busy }, t('shareOpen'))),
        share
          ? h('div', { className: 'dsh-link-remote-share' },
            h('span', null, t('shareLink')),
            h('strong', null, share.title || share.sessionId),
            h('span', { className: 'dsh-link-remote-share-badge' }, share.mode === 'read' ? t('shareReadOnly') : t('shareWritable')),
            h('span', { className: 'dsh-link-hint' }, `${t('shareExpires')} ${formatTime(share.expiresAt)}`),
            h(Btn, { onClick: () => { setShare(null); setTranscript(null) } }, t('shareClose')))
          : null,
        peers.length === 0
          ? h('div', { className: 'dsh-link-remote-empty' }, t('sessionsNoPeers'))
          : h('div', { className: 'dsh-link-remote-body' },
            h('aside', { className: 'dsh-link-remote-list' },
              loading
                ? h('div', { className: 'dsh-link-empty' }, t('sessionsLoading'))
                : sessions.length === 0
                  ? h('div', { className: 'dsh-link-empty' }, t('sessionsEmpty'))
                  : sessions.map(item => h('button', {
                    key: item.id,
                    type: 'button',
                    className: 'dsh-link-remote-session',
                    'data-active': item.id === selected ? 'true' : 'false',
                    onClick: () => { setShare(null); setSelected(item.id) },
                  },
                    h('span', { className: 'dsh-link-remote-session-title' }, item.title || item.id),
                    h('span', { className: 'dsh-link-remote-session-meta' },
                      h('span', { className: 'dsh-link-remote-dot', 'data-live': item.live ? 'true' : 'false' }),
                      h('span', null, item.live ? t('sessionsLive') : t('sessionsCold')),
                      item.cwd ? h('span', { className: 'dsh-link-mono' }, item.cwd) : null)))),
            h('section', { className: 'dsh-link-remote-chat' },
              share
                ? h('div', { className: 'dsh-link-remote-chat-head' },
                  h('strong', null, share.title || share.sessionId),
                  h('span', { className: 'dsh-link-hint' }, `${t('shareExpires')} ${formatTime(share.expiresAt)}`))
                : selectedSession
                  ? h('div', { className: 'dsh-link-remote-chat-head' },
                    h('strong', null, selectedSession.title || selectedSession.id),
                    h('span', { className: 'dsh-link-hint' }, selectedSession.cwd || ''))
                  : null,
              (selected || share)
                ? h('div', { className: 'dsh-link-remote-log', ref: logRef },
                  messages.length === 0
                    ? h('div', { className: 'dsh-link-empty' }, t('sessionsPick'))
                    : messages.map(message => h('div', {
                      key: message.seq,
                      className: 'dsh-link-remote-message',
                      'data-role': message.role,
                      'data-tool': message.tool ? 'true' : 'false',
                      'data-error': message.isError ? 'true' : 'false',
                    },
                      h('div', { className: 'dsh-link-remote-message-head' },
                        h('span', null, message.role === 'user' ? t('you') : message.role === 'assistant' ? t('assistant') : (message.name || t('tool'))),
                        h('span', { className: 'dsh-link-mono' }, formatTime(message.time))),
                      h('div', { className: 'dsh-link-remote-message-text' }, message.text))))
                : h('div', { className: 'dsh-link-remote-empty' }, t('sessionsPick')),
              h('div', { className: 'dsh-link-remote-compose' },
                h('textarea', {
                  className: 'dsh-link-textarea',
                  rows: 2,
                  value: text,
                  placeholder: share?.mode === 'read' ? t('shareReadOnly') : t('sessionsCompose'),
                  disabled: (!selected && !share) || busy || share?.mode === 'read',
                  onChange: event => setText(event.target.value),
                  onKeyDown: event => {
                    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send() }
                  },
                }),
                h(Btn, { primary: true, onClick: () => { void send() }, disabled: (!selected && !share) || busy || share?.mode === 'read' || !text.trim() },
                  busy ? t('sessionsSending') : t('sessionsSend'))),
              h('div', { className: 'dsh-link-hint' }, t('sessionsHint')))))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'dsh-link: dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'remote-link',
          order: 60,
          label: () => t('nav'),
          locale: NS,
          inject: () => ({ t, api }),
        }, RemoteLinkSection))
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'remote-link',
          order: 60,
        }, RemoteLinkIcon))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'remote-sessions',
          order: 61,
          label: () => t('sessionsPanel'),
          locale: NS,
        }, RemoteSessionsIcon))
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'remote-sessions',
          locale: NS,
          inject: () => ({ t, api }),
        }, RemoteSessionsPanel))
        ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
          name: 'conversation.session.header.actions',
          id: 'link-share',
          order: -5,
          locale: NS,
          inject: () => ({ t, api }),
        }, SessionShareAction))
      },
    }
  },
})
