#!/usr/bin/env node
/** 文档与代码一致性校验（只读）：docs/API.md 的路由必须与 src/app/api 实际路由一致；
 *  docs/OPERATIONS.md 的环境变量必须与 src/server/env.ts 读取的变量一致；
 *  docs/ARCHITECTURE.md 的表数量必须与 schema.ts 一致。退出码非 0 表示发现不一致。 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const problems = [];

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

// ---- 1) 路由 ----
const codeRoutes = new Set();
for (const f of walk(path.join(ROOT, 'src/app/api'))) {
  if (!f.endsWith('route.ts')) continue;
  const rel = '/api/' + path.relative(path.join(ROOT, 'src/app/api'), f)
    .replace(/\/route\.ts$/, '').replace(/\[\.\.\.(\w+)\]/g, '*').replace(/\[(\w+)\]/g, '{$1}');
  const t = fs.readFileSync(f, 'utf8');
  for (const m of t.matchAll(/export (?:async )?function (GET|POST|PUT|PATCH|DELETE)/g)) {
    codeRoutes.add(`${m[1]} ${rel === '/' ? '' : rel}`);
  }
}
const apiDoc = fs.readFileSync(path.join(ROOT, 'docs/API.md'), 'utf8');
const docRoutes = new Set();
for (const line of apiDoc.split('\n')) {
  const m = line.match(/^\|\s*([A-Z/]+)\s*\|\s*(\/api[^\s|]+|\/api)/);
  if (!m) continue;
  const p = m[2] === '/api' ? '' : m[2].replace(/\/$/, '');
  for (const mm of m[1].split('/')) docRoutes.add(`${mm.trim()} ${p}`);
}
const stale = [...docRoutes].filter((r) => !codeRoutes.has(r));
const missing = [...codeRoutes].filter((r) => !docRoutes.has(r) && !/\/api\/(chat|health|metrics|usage|audit)/.test(r));
if (stale.length) problems.push('API.md 有但代码没有：' + stale.join(', '));
if (missing.length) problems.push('代码有但 API.md 未列出：' + missing.join(', '));

// ---- 2) 环境变量 ----
const envSrc = fs.readFileSync(path.join(ROOT, 'src/server/env.ts'), 'utf8');
const envKeys = new Set([...envSrc.matchAll(/^\s{2}([A-Z_0-9]+):/gm)].map((m) => m[1]));
for (const f of walk(path.join(ROOT, 'src'))) {
  if (!/\.(ts|tsx)$/.test(f)) continue;
  for (const m of fs.readFileSync(f, 'utf8').matchAll(/process\.env\.([A-Z_0-9]+)/g)) envKeys.add(m[1]);
}
for (const f of walk(path.join(ROOT, 'scripts'))) {
  if (!/\.(ts|mjs)$/.test(f)) continue;
  for (const m of fs.readFileSync(f, 'utf8').matchAll(/process\.env\.([A-Z_0-9]+)/g)) envKeys.add(m[1]);
}
const opsDoc = fs.readFileSync(path.join(ROOT, 'docs/OPERATIONS.md'), 'utf8');
const documented = new Set([...opsDoc.matchAll(/^\|\s*`([A-Z_0-9]+)`/gm)].map((m) => m[1]));
for (const k of envKeys) {
  if (k === 'NODE_ENV' || k === 'LANG' || k === 'PATH' || k === 'FAKE_OPENAI_PORT' || k === 'PORT') continue;
  if (!documented.has(k)) problems.push(`OPERATIONS.md 缺少环境变量 ${k}`);
}
for (const k of documented) {
  if (!envKeys.has(k) && k !== 'ADMIN_PASSWORD' && k !== 'PORT') problems.push(`OPERATIONS.md 里的 ${k} 代码未读取`);
}

// ---- 3) 表数量 ----
const schema = fs.readFileSync(path.join(ROOT, 'src/server/db/schema.ts'), 'utf8');
const tableCount = [...schema.matchAll(/pgTable\(\s*'([^']+)'/g)].length;
const arch = fs.readFileSync(path.join(ROOT, 'docs/ARCHITECTURE.md'), 'utf8');
for (const m of arch.matchAll(/(\d+)\s*张表/g)) {
  if (parseInt(m[1], 10) !== tableCount) problems.push(`ARCHITECTURE.md: 表数量写作 ${m[1]}，实际 ${tableCount}`);
}

console.log(`路由：代码 ${codeRoutes.size} / 文档 ${docRoutes.size}；环境变量 ${envKeys.size}；数据表 ${tableCount}`);
if (problems.length) {
  console.log('\n发现不一致：');
  for (const p of problems) console.log(' -', p);
  process.exit(1);
}
console.log('文档与代码一致 ✓');
