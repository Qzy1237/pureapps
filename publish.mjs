// 一键发布：上传更新包 → 更新 update.json → 更新 store.html 版本号
// 用法：
//   node 发布.mjs <包路径> ["更新说明"]
// 例：
//   node 发布.mjs "D:\项目文件夹\发布包\PureShot-通用-v1.1.0.zip" "修了几个问题"
//
// 需要环境变量 GH_TOKEN（GitHub classic token，带 repo 权限）
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { basename, join } from 'node:path';

const TOKEN = process.env.GH_TOKEN;
if (!TOKEN) { console.error('缺少 GH_TOKEN 环境变量（GitHub token）'); process.exit(1); }
const OWNER = 'Qzy1237', REPO = 'pureapps', BRANCH = 'main';
const API = 'https://api.github.com';
const SITE = 'https://pureapps.us.ci/';
const H = { 'Authorization': `Bearer ${TOKEN}`, 'Accept': 'application/vnd.github+json', 'User-Agent': 'pure-publish', 'Content-Type': 'application/json' };

async function gh(method, path, body, retries = 5) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const r = await fetch(API + path, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
      const text = await r.text();
      if (r.ok) return text ? JSON.parse(text) : null;
      lastErr = new Error(`${method} ${path} -> ${r.status} ${text.slice(0,200)}`);
      if ([401,403,404,422].includes(r.status)) break;
    } catch (e) { lastErr = e; }
    await new Promise(res => setTimeout(res, 1500 * (attempt + 1)));
  }
  throw lastErr;
}

const args = process.argv.slice(2);
const pkgPath = args[0];
const notes = args[1] || '';
if (!pkgPath) { console.error('用法: node 发布.mjs <包路径> ["更新说明"]'); process.exit(1); }
if (!existsSync(pkgPath)) { console.error('找不到包: ' + pkgPath); process.exit(1); }

const pkgName = basename(pkgPath);
// 解析：<应用名>-通用-v<版本>.zip  或  <应用名>-Android-<版本>-universal.apk
let app, version;
let m = pkgName.match(/^(.+?)-通用-v(.+?)\.zip$/i);
if (m) { app = m[1]; version = m[2]; }
else if ((m = pkgName.match(/^(.+?)-Android-(.+?)-universal\.apk$/i))) { app = m[1]; version = m[2]; }
if (!app) { console.error('无法从文件名识别应用/版本: ' + pkgName); process.exit(1); }

const sizeBytes = readFileSync(pkgPath).length;
const sizeLabel = sizeBytes > 1024*1024 ? (sizeBytes/1024/1024).toFixed(1) + ' MB' : Math.round(sizeBytes/1024) + ' KB';
const today = new Date().toISOString().slice(0, 10);
console.log(`发布 ${app} v${version}（${sizeLabel}）`);

// ---------- 1. 上传包 ----------
let url;
if (sizeBytes > 20 * 1024 * 1024) {
  // 大文件走 Release 附件
  const rel = await gh('POST', `/repos/${OWNER}/${REPO}/releases`, {
    tag_name: `auto-${app}-${version}`,
    name: `${app} v${version}`,
    body: notes || `${app} v${version}`,
  });
  const buf = readFileSync(pkgPath);
  const up = await fetch(`https://uploads.github.com/repos/${OWNER}/${REPO}/releases/${rel.id}/assets?name=${encodeURIComponent(pkgName)}`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${TOKEN}`, 'Accept': 'application/vnd.github+json', 'Content-Type': 'application/octet-stream' },
    body: buf,
  });
  if (!up.ok) throw new Error('附件上传失败 ' + up.status);
  const asset = await up.json();
  url = asset.browser_download_url;
} else {
  const bytes = readFileSync(pkgPath);
  const path = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${encodeURIComponent(pkgName)}`;
  let sha = null;
  try { sha = (await gh('GET', `/repos/${OWNER}/${REPO}/contents/${encodeURIComponent(pkgName)}`)).sha; } catch {}
  const body = { message: `发布 ${app} v${version}`, content: bytes.toString('base64'), branch: BRANCH };
  if (sha) body.sha = sha;
  await gh('PUT', `/repos/${OWNER}/${REPO}/contents/${encodeURIComponent(pkgName)}`, body);
  url = SITE + pkgName;
}
console.log('包已上传: ' + url);

// ---------- 2. 更新 update.json ----------
const cur = JSON.parse(await (await fetch(SITE + 'update.json?t=' + Date.now())).text());
const prev = cur.apps[app] || { latest: {}, versions: [] };
cur.apps[app] = {
  latest: { version, date: today, size: sizeLabel, notes: notes || '', url },
  versions: [{ version, notes: notes || '', url }, ...(prev.versions || []).filter(v => v.version !== version)],
};
cur.updated = today;
const curSha = (await gh('GET', `/repos/${OWNER}/${REPO}/contents/update.json`)).sha;
await gh('PUT', `/repos/${OWNER}/${REPO}/contents/update.json`, {
  message: `更新清单: ${app} ${version}`,
  content: Buffer.from(JSON.stringify(cur, null, 2)).toString('base64'),
  sha: curSha, branch: BRANCH,
});
console.log('update.json 已更新');

// ---------- 3. 更新 store.html（版本号 + 链接 + 日期 + 说明） ----------
// store.html 就在脚本上一级目录（发布脚本/ 的父目录），不写死盘符
const storePath = join(import.meta.dirname, '..', 'store.html');
let store = readFileSync(storePath, 'utf8');
// 找该应用的 APPS 条目块：{name:"X", ... }},
const re = new RegExp('\\{name:"' + app + '"[\\s\\S]*?\\n\\s*notes:\\{[\\s\\S]*?\\}\\},');
const m2 = store.match(re);
if (m2) {
  let blk = m2[0];
  const relUrl = /^https?:/.test(url) ? url : url;
  blk = blk.replace(/ver:"v[^"]+"/, `ver:"v${version}"`);
  blk = blk.replace(/href:"[^"]+"/, `href:"${relUrl}"`);
  blk = blk.replace(/date:"\d{4}-\d{2}-\d{2}"/, `date:"${today}"`);
  blk = blk.replace(/size:"[^"]+"/, `size:"${sizeLabel}"`);
  // notes 顶部插入新版本（如果已有同版本说明，先删旧的避免重复）
  const escNotes = notes.replace(/"/g, '\\"');
  blk = blk.replace(new RegExp(`"?v${version.replace(/\./g,'\\.')}"?\\s*:\\s*"[^"]*"\\s*,?\\s*`), '');
  blk = blk.replace(/notes:\{/, `notes:{ "v${version}":"${escNotes}",`);
  // vlinks：把旧版本的 key 保留（旧版本号链接还在 vlinks 里），把新版本指向新 url
  blk = blk.replace(/vlinks:\{/, `vlinks:{ "v${version}":"${url}",`);
  store = store.slice(0, m2.index) + blk + store.slice(m2.index + blk.length);
  writeFileSync(storePath, store, 'utf8');
  const stSha = (await gh('GET', `/repos/${OWNER}/${REPO}/contents/store.html`)).sha;
  await gh('PUT', `/repos/${OWNER}/${REPO}/contents/store.html`, {
    message: `商店页: ${app} 升到 v${version}`,
    content: Buffer.from(store).toString('base64'),
    sha: stSha, branch: BRANCH,
  });
  console.log('store.html 已更新');
} else {
  console.log('⚠ store.html 里没找到 ' + app + '，跳过商店页更新');
}

console.log('\n✅ 发布完成：' + app + ' v' + version);
console.log('用户端软件启动时会从 ' + SITE + 'update.json 读到新版本号');
