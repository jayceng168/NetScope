/**
 * Resolve a friendly display name and filesystem path from the canonical app id
 * produced by the capture helper (lowercased full exe path, package family name,
 * or virtual system id).
 */

const EXE_NAMES: Record<string, string> = {
  'chrome.exe': 'Google Chrome',
  'msedge.exe': 'Microsoft Edge',
  'firefox.exe': 'Mozilla Firefox',
  'brave.exe': 'Brave',
  'opera.exe': 'Opera',
  'vivaldi.exe': 'Vivaldi',
  'arc.exe': 'Arc',
  'verge-mihomo.exe': 'Clash Verge 内核 (mihomo)',
  'verge-mihomo-alpha.exe': 'Clash Verge 内核 (mihomo-alpha)',
  'clash-verge.exe': 'Clash Verge',
  'clash-verge-service.exe': 'Clash Verge 服务',
  'clash-meta.exe': 'Clash Meta',
  'clash-meta-alpha.exe': 'Clash Meta Alpha',
  'code.exe': 'Visual Studio Code',
  'code - insiders.exe': 'VS Code Insiders',
  'cursor.exe': 'Cursor',
  'explorer.exe': 'Windows 资源管理器',
  'svchost.exe': '服务主机 (svchost)',
  'curl.exe': 'curl',
  'node.exe': 'Node.js',
  'electron.exe': 'Electron',
  'wechat.exe': '微信',
  'weixin.exe': '微信',
  'wechatappex.exe': '微信小程序',
  'wechatbrowser.exe': '微信内置浏览器',
  'qq.exe': 'QQ',
  'tim.exe': 'TIM',
  'dingtalk.exe': '钉钉',
  'feishu.exe': '飞书',
  'lark.exe': '飞书',
  'wework.exe': '企业微信',
  'wxwork.exe': '企业微信',
  'telegram.exe': 'Telegram',
  'discord.exe': 'Discord',
  'spotify.exe': 'Spotify',
  'steam.exe': 'Steam',
  'steamwebhelper.exe': 'Steam Web Helper',
  'epicgameslauncher.exe': 'Epic Games Launcher',
  'battle.net.exe': 'Battle.net',
  'wegame.exe': 'WeGame',
  'powershell.exe': 'PowerShell',
  'pwsh.exe': 'PowerShell',
  'windowsterminal.exe': 'Windows 终端',
  'openconsole.exe': 'Windows 终端',
  'cmd.exe': '命令提示符',
  'conhost.exe': '控制台主机',
  'taskmgr.exe': '任务管理器',
  'notepad.exe': '记事本',
  'msedgewebview2.exe': 'WebView2',
  'netscope.exe': 'NetScope',
  'netscope.capture.exe': 'NetScope 采集服务',
  'vergescope.exe': 'NetScope',
  'vergescope.capture.exe': 'NetScope 采集服务',
  'searchhost.exe': 'Windows 搜索',
  'searchapp.exe': 'Windows 搜索',
  'searchindexer.exe': 'Windows 搜索索引器',
  'dwm.exe': '桌面窗口管理器',
  'csrss.exe': '客户端服务器运行时',
  'wininit.exe': 'Windows 启动',
  'services.exe': '服务控制管理器',
  'lsass.exe': '本地安全机构',
  'winlogon.exe': 'Windows 登录',
  'smss.exe': '会话管理器',
  'fontdrvhost.exe': '字体驱动主机',
  'dllhost.exe': 'COM 代理',
  'runtimebroker.exe': 'Runtime Broker',
  'sihost.exe': 'Shell 基础结构主机',
  'ctfmon.exe': 'CTF 加载程序',
  'startmenuexperiencehost.exe': '开始菜单',
  'shellexperiencehost.exe': 'Shell 体验主机',
  'applicationframehost.exe': '应用框架主机',
  'lockapp.exe': '锁屏界面',
  'backgroundtaskhost.exe': '后台任务主机',
  'msmpeng.exe': 'Microsoft Defender',
  'nissrv.exe': 'Microsoft Defender',
  'securityhealthsystray.exe': 'Windows 安全中心',
  'audiodg.exe': 'Windows 音频设备图形',
  'spoolsv.exe': '打印后台处理程序',
  'wudfhost.exe': 'Windows 驱动框架',
  'widgets.exe': '小组件',
  'widgetservice.exe': '小组件服务',
  'textinputhost.exe': '输入体验',
  'msiexec.exe': 'Windows Installer',
  'git.exe': 'Git',
  'python.exe': 'Python',
  'pythonw.exe': 'Python',
  'java.exe': 'Java',
  'javaw.exe': 'Java',
  'idea64.exe': 'IntelliJ IDEA',
  'pycharm64.exe': 'PyCharm',
  'webstorm64.exe': 'WebStorm',
  'devenv.exe': 'Visual Studio',
  'msbuild.exe': 'MSBuild',
  'dotnet.exe': 'dotnet',
  'adb.exe': 'ADB',
  'wsl.exe': 'WSL',
  'wslservice.exe': 'WSL 服务',
  'vmmemwsl.exe': 'WSL 虚拟机',
  'docker desktop.exe': 'Docker Desktop',
  'com.docker.backend.exe': 'Docker 后端',
  'everything.exe': 'Everything',
  'listary.exe': 'Listary',
  'bandizip.exe': 'Bandizip',
  '7zfm.exe': '7-Zip',
  'winrar.exe': 'WinRAR',
  'thunder.exe': '迅雷',
  'xunlei.exe': '迅雷',
  'baidunetdisk.exe': '百度网盘',
  'aliyundrive.exe': '阿里云盘',
  'bilibili.exe': '哔哩哔哩',
  'cloudmusic.exe': '网易云音乐',
  'qqmusic.exe': 'QQ 音乐',
  'kugou.exe': '酷狗音乐',
  'wps.exe': 'WPS Office',
  'wpscloudsvr.exe': 'WPS 云服务',
  'et.exe': 'WPS 表格',
  'wpp.exe': 'WPS 演示',
  'winword.exe': 'Microsoft Word',
  'excel.exe': 'Microsoft Excel',
  'powerpnt.exe': 'Microsoft PowerPoint',
  'outlook.exe': 'Microsoft Outlook',
  'ms-teams.exe': 'Microsoft Teams',
  'teams.exe': 'Microsoft Teams',
  'onedrive.exe': 'Microsoft OneDrive',
  'obs64.exe': 'OBS Studio',
  'vlc.exe': 'VLC',
  'potplayer.exe': 'PotPlayer',
  'potplayermini64.exe': 'PotPlayer',
  'mpv.exe': 'mpv',
  'photoshop.exe': 'Adobe Photoshop',
  'illustrator.exe': 'Adobe Illustrator',
  'premiere pro.exe': 'Adobe Premiere Pro',
  'afterfx.exe': 'Adobe After Effects',
  'figma.exe': 'Figma',
  'blender.exe': 'Blender',
  'unity.exe': 'Unity',
  'unrealengine.exe': 'Unreal Engine',
  'magpie.exe': 'Magpie',
  'magpie-bun.exe': 'Magpie 运行时',
  'translucenttb.exe': 'TranslucentTB',
  'fluentsearch.exe': 'Fluent Search',
  'powertoys.exe': 'PowerToys',
  'powertoys.powerlauncher.exe': 'PowerToys Run',
  'antigravity.exe': 'Antigravity',
  'claude.exe': 'Claude',
  'chatgpt.exe': 'ChatGPT',
  'ollama.exe': 'Ollama',
  'ollama app.exe': 'Ollama',
  'lm studio.exe': 'LM Studio',
  'wechatdevtools.exe': '微信开发者工具',
  'huilderx.exe': 'HBuilderX',
  'sublime_text.exe': 'Sublime Text',
  'notepad++.exe': 'Notepad++',
  'typora.exe': 'Typora',
  'obsidian.exe': 'Obsidian',
  'foxmail.exe': 'Foxmail',
  'dingtalklauncher.exe': '钉钉',
  'qianwen.exe': '通义千问',
  'doubao.exe': '豆包',
  'bytedance.exe': '字节跳动',
  'tencentmeeting.exe': '腾讯会议',
  'wemeetapp.exe': '腾讯会议',
  'zoom.exe': 'Zoom',
  'baidunetdiskhost.exe': '百度网盘',
  'aria2c.exe': 'aria2',
  'qbittorrent.exe': 'qBittorrent',
  'idman.exe': 'Internet Download Manager',
  'motrix.exe': 'Motrix',
  'fiddler.exe': 'Fiddler',
  'wireshark.exe': 'Wireshark',
  'proxifier.exe': 'Proxifier',
  'clash.exe': 'Clash',
  'v2ray.exe': 'v2ray',
  'v2rayN.exe': 'v2rayN',
  'xray.exe': 'Xray',
  'sing-box.exe': 'sing-box',
  'hysteria.exe': 'Hysteria',
  'nekoray.exe': 'NekoRay',
  'flclash.exe': 'FlClash',
  'mihomo.exe': 'mihomo',
  'verge.exe': 'Clash Verge',
};

const PACKAGE_NAMES: Record<string, string> = {
  'microsoft.windowsstore': 'Microsoft Store',
  'microsoft.windowscommunicationsapps': '邮件和日历',
  'microsoft.yourphone': '手机连接',
  'microsoft.xboxapp': 'Xbox',
  'microsoft.gamingapp': 'Xbox',
  'microsoft.zunemusic': '媒体播放器',
  'microsoft.zunevideo': '电影和电视',
  'microsoft.windows.photos': '照片',
  'microsoft.windows.terminal': 'Windows 终端',
  'microsoft.windowsnotepad': '记事本',
  'microsoft.windowscalculator': '计算器',
  'microsoft.windows.shellexperiencehost': 'Shell 体验主机',
  'microsoft.microsoftedge.stable': 'Microsoft Edge',
  'microsoft.microsoftedge.beta': 'Microsoft Edge Beta',
  'microsoft.microsoftedge.dev': 'Microsoft Edge Dev',
  'microsoftteams': 'Microsoft Teams',
  'microsoft.outlookforwindows': 'Microsoft Outlook',
  'microsoft.windows.sechealthui': 'Windows 安全中心',
  'microsoft.windows.camera': '相机',
  'microsoft.windowsalarms': '时钟',
  'microsoft.windowssoundrecorder': '录音机',
  'microsoft.windowsfeedbackhub': '反馈中心',
  'microsoft.getstarted': '入门',
  'microsoft.gethelp': '获取帮助',
  'microsoft.bingweather': '天气',
  'microsoft.bingnews': '资讯',
  'microsoft.windowsmaps': '地图',
  'microsoft.paint': '画图',
  'microsoft.screen sketch': '截图工具',
  'microsoft.screensketch': '截图工具',
  'microsoft.windows.cortana': 'Cortana',
  'openai.chatgpt': 'ChatGPT',
  'anthropic.claude': 'Claude',
  'spotifyab.spotifymusic': 'Spotify',
  'netease.cloudmusic': '网易云音乐',
  'tencent.wechat': '微信',
  'tencent.qq': 'QQ',
  'baidu.baidunetdisk': '百度网盘',
  'bytedance.feishu': '飞书',
  'bytedance.doubao': '豆包',
  'alibaba.uc.browser': 'UC 浏览器',
  'bilibili.bilibili': '哔哩哔哩',
  'disney.disneyplus': 'Disney+',
  'netflix.netflix': 'Netflix',
  'amazonvideo': 'Prime Video',
  '9e5a2e9b.wechat': '微信',
  '5319275a.whatsappforwindows': 'WhatsApp',
  'whatsapp.whatsapp': 'WhatsApp',
  'telegram.telegram': 'Telegram',
  'discord.discord': 'Discord',
  'zoom.zoom': 'Zoom',
  'slack.slack': 'Slack',
  'notion.notion': 'Notion',
  'obsidian.obsidian': 'Obsidian',
  'adobe.acrobat.reader': 'Adobe Acrobat Reader',
  'dropbox.dropbox': 'Dropbox',
  'google.drive': 'Google Drive',
  'apple.icloud': 'iCloud',
  'kingsoft.wps': 'WPS Office',
  'kingsoft.personal': 'WPS Office',
};

const VIRTUAL_NAMES: Record<string, string> = {
  'system': '系统内核',
  'system interrupts': '系统中断',
  'memcompression': '内存压缩',
  'registry': '注册表',
  'default': '默认账户',
  'firmware': '固件',
  'idle': '空闲',
  'unknown': '未知应用',
  'system idle process': '系统空闲进程',
  'secure system': '安全系统',
  'memory compression': '内存压缩',
  '\\device\\harddiskvolume': '系统',
};

function baseName(p: string): string {
  const norm = p.replace(/\//g, '\\');
  const idx = norm.lastIndexOf('\\');
  return (idx >= 0 ? norm.slice(idx + 1) : norm).toLowerCase();
}

function prettify(raw: string): string {
  const s = raw.replace(/\.exe$/i, '').replace(/[_-]+/g, ' ').trim();
  if (!s) return raw;
  return s
    .split(/\s+/)
    .map((w) => (w.length <= 3 && w === w.toLowerCase() ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

function stripServiceSuffix(appId: string): string {
  // svchost rows may carry " [netsvcs]" style service tags in SRUM; canonical ids don't, but be defensive.
  const idx = appId.indexOf(' [');
  return idx > 0 ? appId.slice(0, idx) : appId;
}

export interface ResolvedApp {
  name: string;
  path: string | null;
}

export function resolveAppMeta(appId: string, hint?: { name?: string; path?: string | null }): ResolvedApp {
  const id = stripServiceSuffix(appId);
  const lower = id.toLowerCase();

  if (VIRTUAL_NAMES[lower]) {
    return { name: VIRTUAL_NAMES[lower], path: null };
  }

  // Full path form (e.g. "c:\program files\...\chrome.exe")
  if (id.includes('\\') || /^[a-zA-Z]:/.test(id)) {
    const base = baseName(id);
    const knownPath = hint?.path && hint.path.includes('\\') ? hint.path : id;
    const name = EXE_NAMES[base] ?? prettify(base);
    return { name, path: knownPath };
  }

  // Package family name: Name_Version_Arch__PublisherId
  const pkgKey = lower.split('_')[0];
  if (PACKAGE_NAMES[pkgKey]) {
    return { name: PACKAGE_NAMES[pkgKey], path: hint?.path ?? null };
  }
  if (id.includes('_') && id.split('_').length >= 4) {
    return { name: prettify(pkgKey), path: hint?.path ?? null };
  }

  // Bare executable name (ETW fallback)
  const bare = lower.endsWith('.exe') ? lower : lower + '.exe';
  if (EXE_NAMES[bare]) return { name: EXE_NAMES[bare], path: hint?.path ?? null };

  if (hint?.name) return { name: hint.name, path: hint.path ?? null };
  return { name: prettify(id), path: hint?.path ?? null };
}

export function canonicalAppId(appId: string): string {
  return stripServiceSuffix(appId).trim().toLowerCase();
}
