// 喵的导航 · 后端（Cloudflare Pages「高级模式」_worker.js）
//
// 需要在 Pages 项目里配置两样东西：
//   1) KV 命名空间绑定，变量名：NAV
//   2) 机密变量（Secret）：ADMIN_PASSWORD  —— 你的管理员密码
//
// 接口：
//   GET  /api/links   所有人可读，返回 { rev, links }
//   GET  /api/me      返回 { admin: true/false }
//   POST /api/login   { password }  → 写入登录 Cookie
//   POST /api/logout  清除登录 Cookie
//   PUT  /api/links   仅管理员，{ rev, links }  → 写入 KV
//   GET  /api/mascot  所有人可读，返回 { id }（管理员选定的形象，未选过为 null）
//   PUT  /api/mascot  仅管理员，{ id }  → 写入 KV
//   GET  /api/fx      所有人可读，返回 { click, spin }（管理员选定的点击特效/形象动画，未选过为 null）
//   PUT  /api/fx      仅管理员，{ click, spin }  → 写入 KV

const enc = new TextEncoder();
const COOKIE = 'neko_admin';
const SESSION_DAYS = 30;
const MAX_LINKS = 500;
const MAX_TRIES = 8;          // 同一 IP 15 分钟内最多输错几次
const TRY_WINDOW = 15 * 60;
const MASCOTS = ['mochi', 'jelly', 'plush', 'clay', 'balloon', 'cube', 'cubecat', 'cubebear', 'cubechick', 'cubepudding', 'cuberobot'];
// 方块宠物：bp-物种 或 bp-物种-颜色
const BP_SPECIES = ['cat','shiba','puppy','rabbit','bear','panda','fox','wolf','pig','mouse','tiger','cow','koala','raccoon','deer','elephant','hippo','frog','penguin','chick','duck','owl','dino','shark','unicorn','monster','witch','ninja','angel','elf','hero','twin','nekomimi','devil','calico','robot'];
const BP_COLORS = ['pink','lilac','sand','mint','butter','sky','gray','white','orange','brown','green','navy','peach','red'];
function mascotOk(id) {
  if (typeof id !== 'string') return false;
  if (MASCOTS.includes(id)) return true;
  const m = /^bp-([a-z]+)(?:-([a-z]+))?$/.exec(id);
  return !!m && BP_SPECIES.includes(m[1]) && (!m[2] || BP_COLORS.includes(m[2]));
}
const FX_CLICK = ['auto', 'burst', 'glyph', 'ripple', 'bubbles', 'confetti', 'mini', 'word', 'combo', 'off'];
const FX_LINK = ['auto', 'pop', 'ripple', 'jelly', 'launch', 'same', 'off'];
const FX_LAYOUT = ['classic', 'latest', 'tabs', 'scroll', 'wall', 'accordion', 'random'];
const WG_IDS = ['top', 'water', 'cal', 'todo', 'focus', 'count', 'quote', 'year', 'pick'];
const FX_CHIP = ['heart', 'favicon', 'letter', 'emoji', 'tile', 'two', 'sticker', 'minimal'];
const FX_ICONS = ['none', 'direct', 'cache'];
const FX_SPIN = ['auto', 'look', 'coin', 'step', 'sway', 'float', 'flip', 'top', 'jelly', 'poke', 'off'];
// 首页装饰（掉落物 / 标题波浪 / 打字机 / 小猫 / 边框流光）
const DECO_TYPES = ['sweet', 'star', 'nature', 'animal', 'model', 'fun', 'paw', 'food', 'daily', 'wild', 'animal2', 'space', 'fest'];
const DECO_DEFT = DECO_TYPES.filter((x) => x !== 'fest');
const DECO_CT = ['custom', 'valentine', 'kids', 'newyear'];
const DECO_RV = ['rocket', 'cat', 'ufo', 'plane', 'balloon', 'random'];
function cleanCount(x) {
  if (!x || typeof x.n !== 'string') return null;
  const n = x.n.trim().slice(0, 10);
  if (x.auto) return { n: '', auto: 1 };
  if (x.lu) {
    const m = Math.floor(+x.m), d = Math.floor(+x.d);
    return m >= 1 && m <= 12 && d >= 1 && d <= 30 ? { n, lu: 1, m, d, lp: !!x.lp } : null;
  }
  return typeof x.d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.d) ? { n, d: x.d } : null;
}

function cleanDeco(d) {
  if (!d || typeof d !== 'object') return null;
  const b = (x, def) => (typeof x === 'boolean' ? x : def);
  const n = (x, lo, hi, def) => { const v = parseInt(x, 10); return v >= lo && v <= hi ? v : def; };
  const lines = Array.isArray(d.lines) ? d.lines.map((x) => String(x).trim().slice(0, 40)).filter(Boolean).slice(0, 8) : [];
  const custom = Array.isArray(d.custom)
    ? d.custom.map((c) => { c = c || {}; return { name: String(c.name || '').trim().slice(0, 12), m: n(c.m, 1, 12, 1), d: n(c.d, 1, 31, 1), th: DECO_CT.includes(c.th) ? c.th : 'custom', lu: !!c.lu, lp: !!(c.lu && c.lp) }; }).filter((c) => c.name).slice(0, 6)
    : [];
  return {
    drop: b(d.drop, true),
    types: Array.isArray(d.types) ? DECO_TYPES.filter((x) => d.types.includes(x)) : DECO_DEFT,
    dens: n(d.dens, 1, 4, 2),
    season: ['off', 'fest', 'all'].includes(d.season) ? d.season : 'fest',
    tint: b(d.tint, true),
    term: b(d.term, true),
    moon: b(d.moon, true),
    seal: ['auto', 'off', 'A', 'B', 'C', 'D', 'E', 'F'].includes(d.seal) ? d.seal : 'auto',
    custom,
    game: b(d.game, false),
    gsnd: b(d.gsnd, false),
    wave: b(d.wave, true),
    title: typeof d.title === 'string' && d.title.trim() ? d.title.trim().slice(0, 16) : '糖糖小角落',
    type: b(d.type, true),
    lines,
    cat: b(d.cat, true),
    glow: b(d.glow, true),
    breath: b(d.breath, true),
    tilt: b(d.tilt, true),
    holo: b(d.holo, false),
    sway: b(d.sway, true),
    gyro: b(d.gyro, false),
    tpow: [8, 12, 18].includes(d.tpow) ? d.tpow : 12,
    rocket: b(d.rocket, true),
    rv: DECO_RV.includes(d.rv) ? d.rv : 'rocket',
    rspd: n(d.rspd, 0, 2, 1),
    rcd: b(d.rcd, false),
    rsnd: b(d.rsnd, false),
  };
}

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra }
  });
}

function b64u(buf) {
  let s = '';
  new Uint8Array(buf).forEach(b => { s += String.fromCharCode(b); });
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}

// 对两段等长摘要做恒定时间比较
function sameDigest(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function passwordOk(input, real) {
  const [a, b] = await Promise.all([hmac('neko-cmp', String(input)), hmac('neko-cmp', String(real))]);
  return sameDigest(a, b);
}

// 登录凭证 = 到期时间 + 用密码做的签名。改了密码，所有旧凭证立刻失效。
async function makeToken(env) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  return exp + '.' + await hmac(env.ADMIN_PASSWORD, 'admin.' + exp);
}

function readCookie(request, name) {
  const raw = request.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

async function isAdmin(request, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const tok = readCookie(request, COOKIE);
  const dot = tok.indexOf('.');
  if (dot < 1) return false;
  const exp = Number(tok.slice(0, dot));
  if (!Number.isFinite(exp) || exp < Date.now() / 1000) return false;
  return sameDigest(tok.slice(dot + 1), await hmac(env.ADMIN_PASSWORD, 'admin.' + exp));
}

function cookieHeader(value, maxAge) {
  return COOKIE + '=' + value + '; Path=/; Max-Age=' + maxAge + '; HttpOnly; Secure; SameSite=Strict';
}

// 只接受 http/https 网址，字段长度都限制住，防止被塞进奇怪的数据
// 自定义图标：https 图片网址，或不超过 6 个字的表情/文字；其它一律丢弃
function cleanIcon(v) {
  const t = String(v || '').trim();
  if (!t) return {};
  if (/^https:\/\//i.test(t)) { try { return t.length <= 300 ? { i: new URL(t).href } : {}; } catch (e) { return {}; } }
  if (/^[a-z][a-z0-9+.-]*:/i.test(t)) return {};
  return Array.from(t).length <= 6 ? { i: t } : {};
}

function cleanLinks(list) {
  if (!Array.isArray(list) || list.length > MAX_LINKS) return null;
  const out = [];
  const seen = new Set();
  for (const x of list) {
    if (!x || typeof x !== 'object') return null;
    const u = String(x.u || '').slice(0, 2048);
    let url;
    try { url = new URL(u); } catch (e) { return null; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    let id = String(x.id || '').replace(/[^\w-]/g, '').slice(0, 20);
    if (!id || seen.has(id)) id = Math.random().toString(36).slice(2, 9);
    seen.add(id);
    out.push({
      id,
      n: String(x.n || url.hostname).slice(0, 20),
      u: url.href,
      c: String(x.c || '常用').slice(0, 10),
      ...cleanIcon(x.i),
      ...(x.p ? { p: 1 } : {})
    });
  }
  return out;
}

async function readBody(request) {
  const ct = request.headers.get('content-type') || '';
  if (!ct.includes('application/json')) return null;
  try { return await request.json(); } catch (e) { return null; }
}


// ---- 站点图标：管理员保存时抓取并缓存到 KV，访客只从本站取图 ----
const HOST_RE = /^(?=.{1,100}$)([a-z0-9-]+\.)+[a-z]{2,}$/i;
function sniffImg(buf) {
  const b = new Uint8Array(buf.slice(0, 12));
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return 'image/x-icon';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45) return 'image/webp';
  return null; // 不接受 svg / html / 其它
}
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
async function getImg(u) {
  try {
    const r = await fetch(u, { redirect: 'follow', headers: { 'user-agent': BROWSER_UA, accept: 'image/avif,image/webp,image/*,*/*;q=0.8', 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' } });
    if (!r.ok) return null;
    const buf = await r.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > 300000) return null;
    const ct = sniffImg(buf);
    return ct ? { buf, ct } : null;
  } catch (e) { return null; }
}
async function fetchIcon(host) {
  const cands = host.startsWith('www.') ? [host] : [host, 'www.' + host];
  for (const h of cands) {
    const direct = await getImg('https://' + h + '/favicon.ico');
    if (direct) return direct;
    try {
      const pr = await fetch('https://' + h + '/', { redirect: 'follow', headers: { 'user-agent': BROWSER_UA, 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' } });
      if (!pr.ok) continue;
      const html = (await pr.text()).slice(0, 300000);
      for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
        const tag = m[0];
        if (!/rel=["'][^"']*icon[^"']*["']/i.test(tag)) continue;
        const hr = tag.match(/href=["']([^"']+)["']/i);
        if (!hr) continue;
        let u; try { u = new URL(hr[1].replace(/&amp;/g, '&'), pr.url || ('https://' + h + '/')); } catch (e) { continue; }
        if (!/^https?:$/.test(u.protocol)) continue;
        const got = await getImg(u.href);
        if (got) return got;
      }
    } catch (e) { /* ignore */ }
  }
  return null;
}

// ---- 备份 / 回收站 / 取标题 / 检测 / 背景 / 外观 的辅助函数 ----
const SNAP_KEEP = 30, SNAP_GAP = 5 * 60 * 1000, BIN_DAYS = 30, BIN_MAX = 300;
async function snapshot(env, cur) {
  if (!cur || !Array.isArray(cur.links)) return;
  const t = Date.now();
  await env.NAV.put('snap:' + String(t).padStart(13, '0'), JSON.stringify(cur), { metadata: { t, n: cur.links.length } });
  await env.NAV.put('snaplast', String(t));
  const ks = (await env.NAV.list({ prefix: 'snap:' })).keys;
  for (const k of ks.slice(0, Math.max(0, ks.length - SNAP_KEEP))) await env.NAV.delete(k.name);
}
function decodeEnt(s) {
  return s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k === 'amp') return '&'; if (k === 'lt') return '<'; if (k === 'gt') return '>';
    if (k === 'quot') return '"'; if (k === 'apos') return "'"; if (k === 'nbsp') return ' ';
    const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    try { return String.fromCodePoint(n); } catch (x) { return ''; }
  });
}
function safeUrl(u) {
  try {
    const x = new URL(String(u));
    return /^https?:$/.test(x.protocol) && HOST_RE.test(x.hostname) ? x : null;
  } catch (e) { return null; }
}
async function fetchTitle(u) {
  const url = safeUrl(u);
  if (!url) return null;
  try {
    const r = await fetch(url.href, { redirect: 'follow', headers: { 'user-agent': BROWSER_UA, accept: 'text/html,*/*;q=0.8', 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' } });
    if (!r.ok) return null;
    const head = new Uint8Array((await r.arrayBuffer()).slice(0, 200000));
    let txt = new TextDecoder('utf-8').decode(head);
    const cs = (r.headers.get('content-type') || '').match(/charset=([\w-]+)/i) || txt.match(/<meta[^>]+charset=["']?([\w-]+)/i);
    const label = cs ? cs[1].toLowerCase() : 'utf-8';
    if (label !== 'utf-8' && label !== 'utf8') { try { txt = new TextDecoder(label).decode(head); } catch (e) { /* keep utf-8 */ } }
    const m = txt.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    return m ? (decodeEnt(m[1]).replace(/\s+/g, ' ').trim().slice(0, 60) || null) : null;
  } catch (e) { return null; }
}
async function checkUrl(u) {
  const url = safeUrl(u);
  if (!url) return { u, s: -1, ms: 0 };
  const ctl = new AbortController(), t0 = Date.now(), tm = setTimeout(() => ctl.abort(), 7000);
  try {
    const r = await fetch(url.href, { redirect: 'follow', signal: ctl.signal, headers: { 'user-agent': BROWSER_UA, range: 'bytes=0-0', 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' } });
    return { u, s: r.status, ms: Date.now() - t0 };
  } catch (e) { return { u, s: 0, ms: Date.now() - t0 }; } finally { clearTimeout(tm); }
}
const LOOK_SKINS = ['strawberry', 'mint', 'night', 'y2k', 'pudding', 'custom'];
function cleanLook(x) {
  if (!x || typeof x !== 'object') return null;
  const hex = (v) => (/^#[0-9a-f]{6}$/i.test(String(v)) ? String(v).toLowerCase() : null);
  const num = (v, a, b, d) => { v = Number(v); return Number.isFinite(v) ? Math.min(b, Math.max(a, v)) : d; };
  const out = { fs: [0.9, 1, 1.12, 1.25].includes(Number(x.fs)) ? Number(x.fs) : 1, hc: !!x.hc };
  if (x.custom && typeof x.custom === 'object') {
    const c = x.custom, cc = { on: !!c.on };
    for (const k of ['accent', 'bg', 'card', 'ink', 'line']) { const h = hex(c[k]); if (h) cc[k] = h; }
    cc.r = Math.round(num(c.r, 0, 28, 22));
    cc.g = ['♥', '✿', '✦', '★', '☁', '☾', '♪', '❀'].includes(c.g) ? c.g : '♥';
    out.custom = cc;
  }
  if (x.bgs && typeof x.bgs === 'object') {
    out.bgs = {};
    for (const id of LOOK_SKINS) {
      const b = x.bgs[id];
      if (!b || typeof b !== 'object') continue;
      const src = String(b.src || '');
      const okSrc = /^\/api\/bg\?id=[a-f0-9]{16,40}$/.test(src) || (/^https:\/\//i.test(src) && src.length <= 300 && !/[\s"'()<>\\]/.test(src));
      const m = ['none', 'solid', 'img'].includes(b.m) ? b.m : 'none';
      out.bgs[id] = { m: m === 'img' && !okSrc ? 'none' : m, src: okSrc ? src : '', o: Math.round(num(b.o, 0.1, 1, 1) * 100) / 100, b: Math.round(num(b.b, 0, 20, 0)), f: ['cover', 'contain', 'orig', 'tile'].includes(b.f) ? b.f : 'cover', ga: Math.round(num(b.ga, 0.3, 1, 1) * 100) / 100, gb: Math.round(num(b.gb, 0, 16, 0)) };
    }
  }
  return out;
}

async function handleApi(request, env, url) {
  const path = url.pathname.replace(/\/+$/, '');
  const method = request.method;

  if (!env.NAV || !env.ADMIN_PASSWORD) {
    if (path === '/api/me') return json({ admin: false, configured: false });
    return json({ error: 'not_configured' }, 500);
  }

  // 所有会修改数据的请求，必须来自本站
  if (method !== 'GET' && method !== 'HEAD') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return json({ error: 'bad_origin' }, 403);
  }

  if (path === '/api/links' && method === 'GET') {
    const data = await env.NAV.get('links', 'json');
    if (data && Array.isArray(data.links) && !(await isAdmin(request, env))) return json({ rev: data.rev, links: data.links.filter((l) => !l.p) });
    return json(data || { rev: 0, links: null });
  }

  if (path === '/api/me' && method === 'GET') {
    return json({ admin: await isAdmin(request, env), configured: true });
  }

  if (path === '/api/login' && method === 'POST') {
    const ip = request.headers.get('cf-connecting-ip') || 'unknown';
    const key = 'rl:' + ip;
    const tries = parseInt(await env.NAV.get(key), 10) || 0;
    if (tries >= MAX_TRIES) return json({ error: 'too_many' }, 429);
    const body = await readBody(request);
    if (!body || typeof body.password !== 'string') return json({ error: 'bad_request' }, 400);
    if (!(await passwordOk(body.password, env.ADMIN_PASSWORD))) {
      await env.NAV.put(key, String(tries + 1), { expirationTtl: TRY_WINDOW });
      return json({ error: 'wrong_password' }, 401);
    }
    if (tries) await env.NAV.delete(key);
    return json({ ok: true }, 200, { 'set-cookie': cookieHeader(await makeToken(env), SESSION_DAYS * 86400) });
  }

  if (path === '/api/logout' && method === 'POST') {
    return json({ ok: true }, 200, { 'set-cookie': cookieHeader('', 0) });
  }

  if (path === '/api/links' && method === 'PUT') {
    if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401);
    const body = await readBody(request);
    const links = body && cleanLinks(body.links);
    if (!links) return json({ error: 'bad_data' }, 400);
    const cur = (await env.NAV.get('links', 'json')) || { rev: 0, links: null };
    if (Number(body.rev) !== cur.rev) return json({ error: 'conflict', ...cur }, 409);
    const now = Date.now();
    if (Array.isArray(cur.links)) {
      const keep = new Set(links.map((l) => l.id));
      const removed = cur.links.filter((l) => !keep.has(l.id));
      const bin0 = (await env.NAV.get('bin', 'json')) || [];
      const cut = now - BIN_DAYS * 864e5;
      const bin1 = [...removed.map((l) => ({ l, t: now })), ...bin0].filter((x) => x.t > cut && !keep.has(x.l.id)).slice(0, BIN_MAX);
      if (removed.length || bin1.length !== bin0.length) await env.NAV.put('bin', JSON.stringify(bin1));
      const last = Number(await env.NAV.get('snaplast')) || 0;
      if (body.snap || now - last > SNAP_GAP) await snapshot(env, cur);
    }
    const next = { rev: cur.rev + 1, links };
    await env.NAV.put('links', JSON.stringify(next));
    return json({ ok: true, rev: next.rev, links });
  }

  // 形象：所有人可读，仅管理员可改
  if (path === '/api/mascot' && method === 'GET') {
    const id = await env.NAV.get('mascot');
    return json({ id: mascotOk(id) ? id : null });
  }

  if (path === '/api/mascot' && method === 'PUT') {
    if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401);
    const body = await readBody(request);
    if (!body || !mascotOk(body.id)) return json({ error: 'bad_data' }, 400);
    await env.NAV.put('mascot', body.id);
    return json({ ok: true, id: body.id });
  }

  // 特效：所有人可读，仅管理员可改
  if (path === '/api/fx' && method === 'GET') {
    const d = await env.NAV.get('fx', 'json');
    return json(d && FX_CLICK.includes(d.click) && FX_SPIN.includes(d.spin) ? { click: d.click, spin: d.spin, link: FX_LINK.includes(d.link) ? d.link : null, layout: FX_LAYOUT.includes(d.layout) ? d.layout : null, widgets: Array.isArray(d.widgets) ? WG_IDS.filter((x) => d.widgets.includes(x)) : null, notice: typeof d.notice === 'string' ? d.notice.slice(0, 80) : '', night: !!d.night, chip: FX_CHIP.includes(d.chip) ? d.chip : null, icons: FX_ICONS.includes(d.icons) ? d.icons : null, look: d.look || null, deco: cleanDeco(d.deco), count: cleanCount(d.count) } : { click: null, spin: null, link: null, layout: null, widgets: null, notice: '', night: false, chip: null, icons: null, look: null, deco: null, count: null });
  }

  if (path === '/api/fx' && method === 'PUT') {
    if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401);
    const body = await readBody(request);
    if (!body || !FX_CLICK.includes(body.click) || !FX_SPIN.includes(body.spin)) return json({ error: 'bad_data' }, 400);
    const next = { click: body.click, spin: body.spin, link: FX_LINK.includes(body.link) ? body.link : 'auto', layout: FX_LAYOUT.includes(body.layout) ? body.layout : 'classic', widgets: Array.isArray(body.widgets) ? WG_IDS.filter((x) => body.widgets.includes(x)) : WG_IDS, notice: typeof body.notice === 'string' ? body.notice.trim().slice(0, 80) : '', night: !!body.night, chip: FX_CHIP.includes(body.chip) ? body.chip : 'heart', icons: FX_ICONS.includes(body.icons) ? body.icons : 'none', look: cleanLook(body.look), deco: cleanDeco(body.deco), count: cleanCount(body.count) };
    await env.NAV.put('fx', JSON.stringify(next));
    return json({ ok: true, ...next });
  }

  // 站点图标：所有人可读缓存，仅管理员可触发抓取
  if (path === '/api/icon' && method === 'GET') {
    const h = (url.searchParams.get('h') || '').toLowerCase();
    if (!HOST_RE.test(h)) return json({ error: 'bad_host' }, 400);
    const r = await env.NAV.getWithMetadata('icon:' + h, 'arrayBuffer');
    if (!r.value) return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });
    return new Response(r.value, { headers: { 'content-type': (r.metadata && r.metadata.ct) || 'image/x-icon', 'cache-control': 'public, max-age=604800', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" } });
  }

  if (path === '/api/icons' && method === 'POST') {
    if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401);
    const body = await readBody(request);
    const hosts = body && Array.isArray(body.hosts) ? [...new Set(body.hosts.map((x) => String(x).toLowerCase()).filter((x) => HOST_RE.test(x)))].slice(0, 12) : [];
    let ok = 0; const miss = [];
    for (const h of hosts) {
      if (!body.force && await env.NAV.get('icon:' + h, 'arrayBuffer')) { ok++; continue; }
      const got = await fetchIcon(h);
      if (got) { await env.NAV.put('icon:' + h, got.buf, { metadata: { ct: got.ct } }); ok++; } else miss.push(h);
    }
    return json({ ok, miss });
  }


  // ---- 备份历史 / 回收站（仅管理员）----
  if (path === '/api/snaps' && method === 'GET') {
    if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401);
    const ks = (await env.NAV.list({ prefix: 'snap:' })).keys;
    return json({ snaps: ks.map((k) => ({ id: k.name, t: (k.metadata && k.metadata.t) || Number(k.name.slice(5)), n: (k.metadata && k.metadata.n) || 0 })).reverse() });
  }
  if (path === '/api/snaps' && method === 'POST') {
    if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401);
    await snapshot(env, await env.NAV.get('links', 'json'));
    return json({ ok: true });
  }
  if (path === '/api/snaps/restore' && method === 'POST') {
    if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401);
    const body = await readBody(request);
    if (!body || !/^snap:\d{13}$/.test(String(body.id))) return json({ error: 'bad_request' }, 400);
    const snap = await env.NAV.get(body.id, 'json');
    const links = snap && cleanLinks(snap.links);
    if (!links) return json({ error: 'not_found' }, 404);
    const cur = (await env.NAV.get('links', 'json')) || { rev: 0, links: null };
    await snapshot(env, cur);
    const next = { rev: cur.rev + 1, links };
    await env.NAV.put('links', JSON.stringify(next));
    return json({ ok: true, rev: next.rev });
  }
  if (path === '/api/bin' && method === 'GET') {
    if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401);
    const bin = (await env.NAV.get('bin', 'json')) || [];
    const cut = Date.now() - BIN_DAYS * 864e5;
    return json({ items: bin.filter((x) => x.t > cut) });
  }
  if (path === '/api/bin/restore' && method === 'POST') {
    if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401);
    const body = await readBody(request);
    const ids = new Set(body && Array.isArray(body.ids) ? body.ids.map(String) : []);
    const bin = (await env.NAV.get('bin', 'json')) || [];
    const pick = bin.filter((x) => ids.has(x.l.id));
    if (!pick.length) return json({ ok: true, n: 0 });
    const cur = (await env.NAV.get('links', 'json')) || { rev: 0, links: [] };
    const used = new Set((cur.links || []).map((l) => l.id));
    const back = pick.map((x) => { let id = x.l.id; if (used.has(id)) id = Math.random().toString(36).slice(2, 9); used.add(id); return { ...x.l, id }; });
    const links = cleanLinks([...(cur.links || []), ...back]);
    if (!links) return json({ error: 'bad_data' }, 400);
    await env.NAV.put('links', JSON.stringify({ rev: cur.rev + 1, links }));
    await env.NAV.put('bin', JSON.stringify(bin.filter((x) => !ids.has(x.l.id))));
    return json({ ok: true, n: back.length, rev: cur.rev + 1 });
  }
  if (path === '/api/bin/purge' && method === 'POST') {
    if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401);
    const body = await readBody(request);
    const bin = (await env.NAV.get('bin', 'json')) || [];
    const ids = new Set(body && Array.isArray(body.ids) ? body.ids.map(String) : []);
    await env.NAV.put('bin', JSON.stringify(body && body.all ? [] : bin.filter((x) => !ids.has(x.l.id))));
    return json({ ok: true });
  }

  // ---- 取网页标题 / 检测链接是否还能打开（仅管理员）----
  if (path === '/api/title' && method === 'POST') {
    if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401);
    const body = await readBody(request);
    const urls = body && Array.isArray(body.urls) ? body.urls.slice(0, 10).map(String) : [];
    const titles = {};
    await Promise.all(urls.map(async (u) => { titles[u] = await fetchTitle(u); }));
    return json({ titles });
  }
  if (path === '/api/check' && method === 'POST') {
    if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401);
    const body = await readBody(request);
    const urls = body && Array.isArray(body.urls) ? body.urls.slice(0, 10).map(String) : [];
    return json({ res: await Promise.all(urls.map(checkUrl)) });
  }

  // ---- 背景图（含 GIF / WebP 动图）：管理员上传，所有人可读 ----
  if (path === '/api/bg' && method === 'POST') {
    if (!(await isAdmin(request, env))) return json({ error: 'unauthorized' }, 401);
    const buf = await request.arrayBuffer();
    if (!buf.byteLength) return json({ error: 'empty' }, 400);
    if (buf.byteLength > 8 * 1024 * 1024) return json({ error: 'too_big' }, 413);
    const ct = sniffImg(buf);
    if (!ct || ct === 'image/x-icon') return json({ error: 'bad_type' }, 415);
    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 24);
    await env.NAV.put('bg:' + id, buf, { metadata: { ct } });
    return json({ ok: true, id, url: '/api/bg?id=' + id });
  }
  if (path === '/api/bg' && method === 'GET') {
    const id = url.searchParams.get('id') || '';
    if (!/^[a-f0-9]{16,40}$/.test(id)) return json({ error: 'bad_id' }, 400);
    const r = await env.NAV.getWithMetadata('bg:' + id, 'arrayBuffer');
    if (!r.value) return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });
    return new Response(r.value, { headers: { 'content-type': (r.metadata && r.metadata.ct) || 'image/png', 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" } });
  }

  return json({ error: 'not_found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try { return await handleApi(request, env, url); }
      catch (e) { return json({ error: 'server_error' }, 500); }
    }
    return env.ASSETS.fetch(request);
  }
};
