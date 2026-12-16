/* Seed demo data into a VergeScope database for UI testing.
 * Run with Electron's Node runtime (has node:sqlite):
 *   ELECTRON_RUN_AS_NODE=1 electron.exe scripts/seed-demo.js <userDataDir>
 */
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const userData = process.argv[2];
if (!userData) {
  console.error('usage: seed-demo.js <userDataDir>');
  process.exit(2);
}
fs.mkdirSync(userData, { recursive: true });
const dbFile = path.join(userData, 'vergescope.db');
for (const suffix of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(dbFile + suffix); } catch { /* ignore */ }
}
const db = new DatabaseSync(dbFile);
db.exec('PRAGMA journal_mode = WAL;');
db.exec(`
CREATE TABLE IF NOT EXISTS apps (
  id TEXT PRIMARY KEY, path TEXT, name TEXT NOT NULL,
  first_seen INTEGER NOT NULL DEFAULT 0, last_seen INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS traffic (
  app_id TEXT NOT NULL, minute INTEGER NOT NULL,
  up_bytes INTEGER NOT NULL DEFAULT 0, down_bytes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (app_id, minute)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS power (
  app_id TEXT NOT NULL, minute INTEGER NOT NULL,
  cpu_mj INTEGER NOT NULL DEFAULT 0, display_mj INTEGER NOT NULL DEFAULT 0,
  disk_mj INTEGER NOT NULL DEFAULT 0, net_mj INTEGER NOT NULL DEFAULT 0,
  other_mj INTEGER NOT NULL DEFAULT 0, total_mj INTEGER NOT NULL DEFAULT 0,
  active_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (app_id, minute)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_traffic_minute ON traffic(minute);
CREATE INDEX IF NOT EXISTS idx_power_minute ON power(minute);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(20261216);

const APPS = [
  // id, name, path, netWeight(down KB/min), upRatio, powerWeight(mW active), activeHours[from,to]
  { id: 'c:\\program files\\google\\chrome\\application\\chrome.exe', name: 'Google Chrome', path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', net: 5200, up: 0.12, power: 9500, hours: [8, 23] },
  { id: 'c:\\program files (x86)\\microsoft\\edge\\application\\msedge.exe', name: 'Microsoft Edge', path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', net: 1600, up: 0.08, power: 6200, hours: [9, 22] },
  { id: 'c:\\program files\\tencent\\wechat\\wechat.exe', name: '微信', path: 'C:\\Program Files\\Tencent\\WeChat\\WeChat.exe', net: 900, up: 0.35, power: 4200, hours: [8, 24] },
  { id: 'c:\\program files\\tencent\\qqnt\\qq.exe', name: 'QQ', path: 'C:\\Program Files\\Tencent\\QQNT\\QQ.exe', net: 420, up: 0.3, power: 3100, hours: [9, 23] },
  { id: 'd:\\program files\\clash verge\\verge-mihomo.exe', name: 'Clash Verge 内核 (mihomo)', path: 'D:\\Program Files\\Clash Verge\\verge-mihomo.exe', net: 2100, up: 0.2, power: 1400, hours: [0, 24] },
  { id: 'd:\\program files\\clash verge\\clash-verge.exe', name: 'Clash Verge', path: 'D:\\Program Files\\Clash Verge\\clash-verge.exe', net: 90, up: 0.5, power: 900, hours: [8, 24] },
  { id: 'c:\\users\\admin\\appdata\\local\\programs\\microsoft vs code\\code.exe', name: 'Visual Studio Code', path: 'C:\\Users\\admin\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe', net: 260, up: 0.25, power: 5600, hours: [9, 23] },
  { id: 'd:\\steam\\steam.exe', name: 'Steam', path: 'D:\\Steam\\steam.exe', net: 3600, up: 0.05, power: 2400, hours: [12, 24] },
  { id: 'c:\\program files (x86)\\netease\\cloudmusic\\cloudmusic.exe', name: '网易云音乐', path: 'C:\\Program Files (x86)\\NetEase\\CloudMusic\\cloudmusic.exe', net: 1500, up: 0.03, power: 2600, hours: [8, 24] },
  { id: 'c:\\program files (x86)\\dingtalk\\dingtalk.exe', name: '钉钉', path: 'C:\\Program Files (x86)\\DingTalk\\Dingtalk.exe', net: 680, up: 0.42, power: 4700, hours: [9, 19] },
  { id: 'd:\\program files\\thunder network\\thunder\\thunder.exe', name: '迅雷', path: 'D:\\Program Files\\Thunder Network\\Thunder\\Thunder.exe', net: 7400, up: 0.18, power: 3800, hours: [10, 24] },
  { id: 'c:\\windows\\system32\\svchost.exe', name: '服务主机 (svchost)', path: 'C:\\Windows\\System32\\svchost.exe', net: 180, up: 0.3, power: 1200, hours: [0, 24] },
  { id: 'c:\\windows\\explorer.exe', name: 'Windows 资源管理器', path: 'C:\\Windows\\explorer.exe', net: 60, up: 0.3, power: 800, hours: [8, 24] },
  { id: 'c:\\program files\\nodejs\\node.exe', name: 'Node.js', path: 'C:\\Program Files\\nodejs\\node.exe', net: 220, up: 0.4, power: 2100, hours: [10, 22] },
  { id: 'c:\\program files\\telegram\\telegram.exe', name: 'Telegram', path: 'C:\\Program Files\\Telegram\\Telegram.exe', net: 540, up: 0.35, power: 2300, hours: [9, 24] },
];

const now = new Date();
const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
const nowMs = now.getTime();
const DAY = 86400000;
const startMs = todayStart - 6 * DAY; // 7 days incl. today
const startMinute = Math.floor(startMs / 60000);
const endMinute = Math.floor(nowMs / 60000);

function hourFactor(h, dayOffset) {
  // dayOffset 0 = today, 6 = oldest
  if (h < 7) return 0.04;
  if (h < 9) return 0.35;
  if (h < 12) return 1.0;
  if (h < 14) return 0.65;
  if (h < 18) return 1.0;
  if (h < 21) return 0.85;
  if (h < 24) return 0.55;
  return 0.1;
}
const weekend = (dayOffset) => {
  const d = new Date(todayStart - dayOffset * DAY);
  const wd = d.getDay();
  return wd === 0 || wd === 6;
};

const insApp = db.prepare('INSERT INTO apps(id, path, name, first_seen, last_seen) VALUES(?, ?, ?, ?, ?)');
const insTraffic = db.prepare('INSERT INTO traffic(app_id, minute, up_bytes, down_bytes) VALUES(?, ?, ?, ?)');
const insPower = db.prepare(
  'INSERT INTO power(app_id, minute, cpu_mj, display_mj, disk_mj, net_mj, other_mj, total_mj, active_ms) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)',
);

const firstSeen = Math.floor(startMs / 1000);
const lastSeen = Math.floor(nowMs / 1000);
db.exec('BEGIN IMMEDIATE');
for (const a of APPS) insApp.run(a.id, a.path, a.name, firstSeen, lastSeen);

// smooth per-app noise per day
const appDayNoise = new Map();
for (const a of APPS) {
  appDayNoise.set(a.id, Array.from({ length: 7 }, () => 0.55 + rnd() * 0.9));
}

for (let m = startMinute; m <= endMinute; m++) {
  const ms = m * 60000;
  const d = new Date(ms);
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayOffset = Math.round((todayStart - dayStart) / DAY);
  const h = d.getHours();
  const isWeekend = weekend(dayOffset);
  const hf = hourFactor(h, dayOffset) * (isWeekend ? 1.15 : 1.0);

  // one "top" app for the minute takes the display power
  let topApp = null;
  let topScore = -1;
  const rows = [];
  for (const a of APPS) {
    const [from, to] = a.hours;
    const inHours = to === 24 ? h >= from : h >= from && h < to;
    if (!inHours) continue;
    const noise = appDayNoise.get(a.id)[dayOffset] ?? 1;
    const wave = 0.72 + 0.28 * Math.sin((m / 37) + a.net);
    const p = hf * noise * wave;
    if (rnd() > Math.min(0.95, p * 0.92 + 0.06)) continue;
    const down = Math.max(0, Math.round(a.net * 1024 * p * (0.55 + rnd() * 0.8)));
    const up = Math.max(0, Math.round(down * a.up * (0.6 + rnd() * 0.7)));
    if (down + up <= 0) continue;
    const cpuMj = Math.max(0, Math.round(a.power * 60 * 0.35 * p * (0.6 + rnd() * 0.8))); // mW * 60s = mJ
    const diskMj = Math.max(0, Math.round(cpuMj * (0.04 + rnd() * 0.1)));
    const netMj = Math.max(0, Math.round((down + up) / 1024 * 0.045 + rnd() * 3));
    const otherMj = Math.max(0, Math.round(cpuMj * (0.08 + rnd() * 0.12)));
    const activeMs = Math.round(60000 * Math.min(1, 0.25 + p * 0.75) * (0.7 + rnd() * 0.3));
    const score = cpuMj;
    if (score > topScore) { topScore = score; topApp = rows.length; }
    rows.push({ a, up, down, cpuMj, diskMj, netMj, otherMj, activeMs, displayMj: 0 });
  }
  if (topApp != null && rows[topApp]) {
    // display power: ~ 8W * 60s = 480000 mJ when screen on
    rows[topApp].displayMj = Math.round(480000 * Math.min(1, 0.5 + hf * 0.5) * (0.8 + rnd() * 0.2));
  }
  for (const r of rows) {
    const totalMj = r.cpuMj + r.displayMj + r.diskMj + r.netMj + r.otherMj;
    insTraffic.run(r.a.id, m, r.up, r.down);
    insPower.run(r.a.id, m, r.cpuMj, r.displayMj, r.diskMj, r.netMj, r.otherMj, totalMj, r.activeMs);
  }
}
db.exec('COMMIT');

const t = db.prepare('SELECT COUNT(*) AS c, SUM(up_bytes) AS u, SUM(down_bytes) AS d FROM traffic').get();
const p = db.prepare('SELECT COUNT(*) AS c, SUM(total_mj) AS t FROM power').get();
console.log(JSON.stringify({ dbFile, trafficRows: t.c, up: t.u, down: t.d, powerRows: p.c, totalMj: p.t, minutes: endMinute - startMinute + 1 }));
db.close();
