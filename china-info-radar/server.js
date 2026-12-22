'use strict';

/**
 * 全球情报雷达 · 国内 + 国际多源实时采集，企业微信群机器人推送
 * 零依赖：Node 18+ 原生 fetch / http
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = Number(process.env.PORT || 3456);
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const CONFIG_PATH = path.join(ROOT_DIR, 'config.json');
const HISTORY_PATH = path.join(ROOT_DIR, 'push-history.json');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// ============================================================================
// 1. 分类定义（侧边栏与推送板块都以此为准）
// ============================================================================
const CATEGORIES = [
  { key: 'hot',           group: 'cn',    name: '热搜榜',     icon: 'flame',    tint: 'red',    desc: '百度 · 头条 · 腾讯 · 澎湃' },
  { key: 'policy',        group: 'cn',    name: '政策要闻',   icon: 'landmark', tint: 'blue',   desc: '国务院政策 · 国内要闻' },
  { key: 'cnFinance',     group: 'cn',    name: '财经商业',   icon: 'chart',    tint: 'orange', desc: '新浪财经' },
  { key: 'cnTech',        group: 'cn',    name: '科技数码',   icon: 'cpu',      tint: 'indigo', desc: '新浪科技 · IT之家' },
  { key: 'livelihood',    group: 'cn',    name: '民生预警',   icon: 'cloud',    tint: 'teal',   desc: '中国气象局预警 · 社会民生' },
  { key: 'world',         group: 'intl',  name: '国际要闻',   icon: 'globe',    tint: 'blue',   desc: '新浪国际 · 环球网 · WSJ · CBS · NPR · 韩联社' },
  { key: 'globalFinance', group: 'intl',  name: '全球财经',   icon: 'trend',    tint: 'green',  desc: 'CNBC · WSJ Markets · MarketWatch' },
  { key: 'globalTech',    group: 'intl',  name: '全球科技',   icon: 'rocket',   tint: 'purple', desc: 'TechCrunch · Wired · Hacker News · GitHub' },
  { key: 'science',       group: 'intl',  name: '科学航天',   icon: 'atom',     tint: 'teal',   desc: 'Nature · ScienceDaily · NASA · Space.com' },
  { key: 'disaster',      group: 'intl',  name: '全球地震',   icon: 'pulse',    tint: 'red',    desc: 'USGS 过去 24 小时 M4.5+' },
  { key: 'sportsEnt',     group: 'more',  name: '体育娱乐',   icon: 'ball',     tint: 'pink',   desc: '新浪体育 · 新浪娱乐 · ESPN' },
  { key: 'keywords',      group: 'more',  name: '关键词追踪', icon: 'target',   tint: 'gray',   desc: '澎湃 + 央视网检索 · 全源匹配' }
];
const CATEGORY_KEYS = CATEGORIES.map(c => c.key);

// ============================================================================
// 2. 配置与持久化
// ============================================================================
const DEFAULT_PUSH = {
  hot: true, policy: true, cnFinance: true, cnTech: true, livelihood: false,
  world: true, globalFinance: true, globalTech: true, science: false, disaster: false,
  sportsEnt: false, keywords: true
};

const DEFAULT_CONFIG = {
  webhookUrl: '',
  keywords: ['人工智能', '新能源', '补贴政策'],
  pushCategories: { ...DEFAULT_PUSH },
  maxPerCategory: 5,
  includeFx: true,
  schedule: {
    enabled: false,
    mode: 'daily',
    dailyTimes: ['08:30', '12:30', '19:00'],
    intervalMinutes: 60,
    dedup: true
  }
};

function loadJson(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    console.warn(`[WARN] 读取 ${path.basename(filePath)} 失败:`, err.message);
  }
  return structuredClone(fallback);
}

function saveJson(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function normalizeConfig(saved) {
  const pc = { ...DEFAULT_PUSH, ...(saved.pushCategories || {}) };
  // 旧版 techFinance → 新版 cnFinance / cnTech
  if (saved.pushCategories && 'techFinance' in saved.pushCategories) {
    pc.cnFinance = pc.cnTech = Boolean(saved.pushCategories.techFinance);
  }
  for (const k of Object.keys(pc)) if (!CATEGORY_KEYS.includes(k)) delete pc[k];
  return {
    ...structuredClone(DEFAULT_CONFIG),
    ...saved,
    pushCategories: pc,
    schedule: { ...DEFAULT_CONFIG.schedule, ...(saved.schedule || {}) }
  };
}

let appConfig = normalizeConfig(loadJson(CONFIG_PATH, {}));
let pushHistory = loadJson(HISTORY_PATH, []);
const pushedTitleCache = new Set();

// ============================================================================
// 3. 通用工具
// ============================================================================
async function fetchText(url, timeoutMs = 8000, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { 'User-Agent': UA, 'Accept': '*/*', ...(init.headers || {}) },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}

async function fetchJson(url, timeoutMs = 8000, init = {}) {
  return JSON.parse(await fetchText(url, timeoutMs, init));
}

function decodeEntities(s = '') {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function cleanText(str = '') {
  let s = String(str).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  s = decodeEntities(s);
  s = s.replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s);
  return s.replace(/\s+/g, ' ').trim();
}

function toTimestamp(input) {
  if (input === undefined || input === null || input === '') return 0;
  if (typeof input === 'number') return input > 1e12 ? input : input * 1000;
  const str = String(input).trim();
  if (/^\d{10}$/.test(str)) return Number(str) * 1000;
  if (/^\d{13}$/.test(str)) return Number(str);
  const t = Date.parse(str.replace(/\//g, '-').replace(' ', 'T'));
  if (!Number.isNaN(t)) return t;
  const t2 = Date.parse(str);
  return Number.isNaN(t2) ? 0 : t2;
}

function formatDateTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatHotScore(val) {
  const n = Number(val);
  if (!n || Number.isNaN(n)) return '';
  if (n >= 1e8) return `${(n / 1e8).toFixed(1)}亿`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)}万`;
  return String(n);
}

function alarmLevel(text = '') {
  if (text.includes('红色')) return { level: '红色', rank: 4 };
  if (text.includes('橙色')) return { level: '橙色', rank: 3 };
  if (text.includes('黄色')) return { level: '黄色', rank: 2 };
  if (text.includes('蓝色')) return { level: '蓝色', rank: 1 };
  return { level: '', rank: 0 };
}

function makeItem(base) {
  const ts = base.ts || 0;
  return {
    id: base.id,
    category: base.category,
    source: base.source,
    title: base.title,
    summary: (base.summary || '').slice(0, 180),
    url: base.url || '',
    hot: base.hot || '',
    tag: base.tag || '',
    lang: base.lang || 'zh',
    ts,
    time: base.time || formatDateTime(ts),
    level: base.level || ''
  };
}

// 通用 RSS / Atom 解析
function parseFeed(xml, limit = 12) {
  const out = [];
  const re = /<(item|entry)[\s>][\s\S]*?<\/\1>/g;
  let m;
  while ((m = re.exec(xml)) && out.length < limit) {
    const b = m[0];
    const tag = (name) => {
      const r = b.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`));
      return r ? cleanText(r[1]) : '';
    };
    const title = tag('title');
    let link = tag('link');
    if (!link) {
      const lm = b.match(/<link[^>]*href="([^"]+)"/);
      link = lm ? decodeEntities(lm[1]) : '';
    }
    if (!link) link = tag('guid');
    const date = tag('pubDate') || tag('published') || tag('updated') || tag('dc:date');
    const desc = tag('description') || tag('summary') || tag('content');
    if (title) out.push({ title, link, date, desc });
  }
  return out;
}

// ============================================================================
// 4. 数据源注册表
// ============================================================================
function rssSource(name, url, category, { lang = 'en', limit = 12, timeout = 8000, tag = '' } = {}) {
  return {
    name, category,
    run: async () => {
      const xml = await fetchText(url, timeout);
      return parseFeed(xml, limit).map((it, i) => makeItem({
        id: `${name}-${i}-${it.title.slice(0, 24)}`,
        category, source: name, lang, tag,
        title: it.title, summary: it.desc, url: it.link, ts: toTimestamp(it.date)
      }));
    }
  };
}

function sinaSource(name, lid, category, count = 15) {
  return {
    name, category,
    run: async () => {
      const data = await fetchJson(`https://feed.mix.sina.com.cn/api/roll/get?pageid=153&lid=${lid}&k=&num=${count}&page=1`);
      return (data?.result?.data || []).map((it, i) => makeItem({
        id: `sina-${lid}-${it.docid || i}`,
        category, source: name,
        title: cleanText(it.title), summary: cleanText(it.intro || it.summary || ''),
        url: it.url || it.wapurl, tag: it.media_name || '', ts: toTimestamp(it.ctime)
      })).filter(x => x.title);
    }
  };
}

const SOURCES = [
  // ---------- 国内 · 热搜 ----------
  {
    name: '百度热搜', category: 'hot', ranked: true,
    run: async () => {
      const data = await fetchJson('https://top.baidu.com/api/board?platform=wise&tab=realtime');
      const list = data?.data?.cards?.[0]?.content?.[0]?.content || [];
      return list.slice(0, 20).map((it, i) => makeItem({
        id: `baidu-${i}-${it.word}`, category: 'hot', source: '百度热搜',
        title: cleanText(it.word || ''), summary: cleanText(it.desc || ''),
        url: it.url || `https://www.baidu.com/s?wd=${encodeURIComponent(it.word || '')}`,
        hot: formatHotScore(it.hotScore), tag: it.isTop ? '置顶' : '', ts: Date.now()
      })).filter(x => x.title);
    }
  },
  {
    name: '今日头条', category: 'hot', ranked: true,
    run: async () => {
      const data = await fetchJson('https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc');
      return (data?.data || []).slice(0, 20).map((it, i) => makeItem({
        id: `toutiao-${it.ClusterId || i}`, category: 'hot', source: '今日头条',
        title: cleanText(it.Title || ''), url: it.Url,
        hot: formatHotScore(it.HotValue), ts: Date.now()
      })).filter(x => x.title);
    }
  },
  {
    name: '腾讯热榜', category: 'hot', ranked: true,
    run: async () => {
      const data = await fetchJson('https://r.inews.qq.com/gw/event/hot_ranking_list?page_size=22');
      return (data?.idlist?.[0]?.newslist || [])
        .filter(it => it.title && !String(it.id || '').startsWith('TIP'))
        .slice(0, 20)
        .map((it, i) => makeItem({
          id: `tencent-${it.id || i}`, category: 'hot', source: '腾讯热榜',
          title: cleanText(it.title), summary: cleanText(it.abstract || ''),
          url: it.url || it.surl || `https://view.inews.qq.com/a/${it.id}`,
          hot: formatHotScore(it.readCount), ts: toTimestamp(it.timestamp) || Date.now()
        }));
    }
  },
  {
    name: '澎湃热榜', category: 'hot', ranked: true,
    run: async () => {
      const data = await fetchJson('https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar');
      return (data?.data?.hotNews || []).slice(0, 15).map((it, i) => makeItem({
        id: `thepaper-${it.contId || i}`, category: 'hot', source: '澎湃热榜',
        title: cleanText(it.name || ''),
        url: it.contId ? `https://www.thepaper.cn/newsDetail_forward_${it.contId}` : 'https://www.thepaper.cn/',
        tag: it.nodeInfo?.name || '', time: it.pubTime || '', ts: Date.now()
      })).filter(x => x.title);
    }
  },

  // ---------- 国内 · 政策 ----------
  {
    name: '中国政府网', category: 'policy',
    run: async () => {
      const list = await fetchJson('https://www.gov.cn/zhengce/zuixin/ZUIXINZHENGCE.json');
      return (Array.isArray(list) ? list : []).slice(0, 18).map((it, i) => makeItem({
        id: `gov-${i}-${it.TITLE}`, category: 'policy', source: '中国政府网',
        title: cleanText(it.TITLE || ''), summary: cleanText(it.SUB_TITLE || ''),
        url: it.URL, tag: '国务院', ts: toTimestamp(it.DOCRELPUBTIME), time: it.DOCRELPUBTIME || ''
      })).filter(x => x.title);
    }
  },
  sinaSource('国内要闻', 2509, 'policy', 15),

  // ---------- 国内 · 财经 / 科技 / 民生 ----------
  sinaSource('新浪财经', 2516, 'cnFinance', 18),
  sinaSource('新浪科技', 2515, 'cnTech', 15),
  rssSource('IT之家', 'https://www.ithome.com/rss/', 'cnTech', { lang: 'zh', limit: 15 }),
  {
    name: '中国气象局', category: 'livelihood',
    run: async () => {
      const data = await fetchJson('https://weather.cma.cn/api/map/alarm?adcode=');
      return (data?.data || []).map((it, i) => {
        const title = cleanText(it.title || it.headline || '');
        const lv = alarmLevel(title);
        return { ...makeItem({
          id: `cma-${it.id || i}`, category: 'livelihood', source: '中国气象局',
          title, summary: cleanText(it.description || ''),
          url: 'https://weather.cma.cn/web/alarm/map.html',
          hot: lv.level ? `${lv.level}预警` : '', level: lv.level, ts: toTimestamp(it.effective)
        }), rank: lv.rank };
      })
        .filter(x => x.title)
        .sort((a, b) => (b.rank - a.rank) || (b.ts - a.ts))
        .slice(0, 30)
        .map(({ rank, ...rest }) => rest);
    }
  },
  sinaSource('社会民生', 2669, 'livelihood', 12),

  // ---------- 国际 · 要闻 ----------
  sinaSource('新浪国际', 2511, 'world', 15),
  sinaSource('新浪军事', 2514, 'world', 8),
  {
    name: '环球网', category: 'world',
    run: async () => {
      const data = await fetchJson('https://world.huanqiu.com/api/list?node=%22/e3pmh22ph/e3pmh2398%22&offset=0&limit=15');
      return (data?.list || []).filter(it => it && it.aid && it.title).map(it => makeItem({
        id: `huanqiu-${it.aid}`, category: 'world', source: '环球网',
        title: cleanText(it.title), summary: cleanText(it.summary || ''),
        url: `https://world.huanqiu.com/article/${it.aid}`,
        tag: it.source?.name || '', ts: toTimestamp(it.ctime || it.xtime)
      }));
    }
  },
  rssSource('WSJ World', 'https://feeds.a.dj.com/rss/RSSWorldNews.xml', 'world', { limit: 10 }),
  rssSource('CBS News', 'https://www.cbsnews.com/latest/rss/world', 'world', { limit: 10 }),
  rssSource('NPR', 'https://feeds.npr.org/1004/rss.xml', 'world', { limit: 8 }),
  rssSource('ABC News', 'https://abcnews.go.com/abcnews/internationalheadlines', 'world', { limit: 8 }),
  rssSource('Politico', 'https://rss.politico.com/politics-news.xml', 'world', { limit: 8 }),
  rssSource('Yonhap 韩联社', 'https://en.yna.co.kr/RSS/news.xml', 'world', { limit: 8 }),

  // ---------- 国际 · 财经 ----------
  rssSource('CNBC', 'https://www.cnbc.com/id/10000664/device/rss/rss.html', 'globalFinance', { limit: 10 }),
  rssSource('CNBC World', 'https://www.cnbc.com/id/100727362/device/rss/rss.html', 'globalFinance', { limit: 8 }),
  rssSource('WSJ Markets', 'https://feeds.a.dj.com/rss/RSSMarketsMain.xml', 'globalFinance', { limit: 10 }),
  rssSource('WSJ Business', 'https://feeds.a.dj.com/rss/WSJcomUSBusiness.xml', 'globalFinance', { limit: 8 }),
  rssSource('MarketWatch', 'https://feeds.content.dowjones.io/public/rss/mw_topstories', 'globalFinance', { limit: 10 }),

  // ---------- 国际 · 科技 ----------
  rssSource('TechCrunch', 'https://techcrunch.com/feed/', 'globalTech', { limit: 10, timeout: 9000 }),
  rssSource('Wired', 'https://www.wired.com/feed/rss', 'globalTech', { limit: 8 }),
  rssSource('Ars Technica', 'https://feeds.arstechnica.com/arstechnica/index', 'globalTech', { limit: 8 }),
  rssSource('WSJ Tech', 'https://feeds.a.dj.com/rss/RSSWSJD.xml', 'globalTech', { limit: 8 }),
  rssSource('MIT Tech Review', 'https://www.technologyreview.com/feed/', 'globalTech', { limit: 6 }),
  rssSource('OpenAI', 'https://openai.com/news/rss.xml', 'globalTech', { limit: 5, tag: 'AI' }),
  {
    name: 'Hacker News', category: 'globalTech',
    run: async () => {
      const ids = (await fetchJson('https://hacker-news.firebaseio.com/v0/topstories.json')).slice(0, 12);
      const items = await Promise.all(ids.map(id =>
        fetchJson(`https://hacker-news.firebaseio.com/v0/item/${id}.json`, 6000).catch(() => null)));
      return items.filter(x => x && x.title).map(it => makeItem({
        id: `hn-${it.id}`, category: 'globalTech', source: 'Hacker News', lang: 'en',
        title: cleanText(it.title), url: it.url || `https://news.ycombinator.com/item?id=${it.id}`,
        hot: `${it.score} points`, ts: toTimestamp(it.time)
      }));
    }
  },
  {
    name: 'GitHub Trending', category: 'globalTech',
    run: async () => {
      const html = await fetchText('https://github.com/trending', 8000);
      const out = [];
      for (const m of html.matchAll(/<article class="Box-row">([\s\S]*?)<\/article>/g)) {
        const b = m[1];
        const repo = (b.match(/<h2[^>]*>[\s\S]*?href="\/([^"]+)"/) || [])[1];
        if (!repo) continue;
        const desc = cleanText((b.match(/<p class="[^"]*">([\s\S]*?)<\/p>/) || [])[1] || '');
        const stars = (b.match(/([\d,]+) stars today/) || [])[1] || '';
        const lang = cleanText((b.match(/itemprop="programmingLanguage">([^<]+)</) || [])[1] || '');
        out.push(makeItem({
          id: `gh-${repo}`, category: 'globalTech', source: 'GitHub Trending', lang: 'en',
          title: repo, summary: desc, url: `https://github.com/${repo}`,
          hot: stars ? `★ ${stars} today` : '', tag: lang, ts: Date.now()
        }));
        if (out.length >= 10) break;
      }
      return out;
    }
  },
  rssSource('Product Hunt', 'https://www.producthunt.com/feed', 'globalTech', { limit: 6 }),

  // ---------- 国际 · 科学航天 ----------
  rssSource('Nature', 'https://www.nature.com/nature.rss', 'science', { limit: 8 }),
  rssSource('ScienceDaily', 'https://www.sciencedaily.com/rss/top/science.xml', 'science', { limit: 8 }),
  rssSource('NASA', 'https://www.nasa.gov/news-release/feed/', 'science', { limit: 6 }),
  rssSource('Space.com', 'https://www.space.com/feeds/all', 'science', { limit: 6 }),

  // ---------- 国际 · 地震 ----------
  {
    name: 'USGS', category: 'disaster',
    run: async () => {
      const data = await fetchJson('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson');
      return (data?.features || []).map(f => {
        const p = f.properties || {};
        const mag = Number(p.mag || 0);
        const level = mag >= 7 ? '红色' : mag >= 6 ? '橙色' : mag >= 5 ? '黄色' : '';
        return makeItem({
          id: `usgs-${f.id}`, category: 'disaster', source: 'USGS', lang: 'en',
          title: `M${mag.toFixed(1)} · ${p.place || 'Unknown'}`,
          summary: `${p.tsunami ? '⚠️ 海啸警报 · ' : ''}深度 ${f.geometry?.coordinates?.[2] ?? '?'} km`,
          url: p.url, hot: `M${mag.toFixed(1)}`, level, ts: toTimestamp(p.time)
        });
      });
    }
  },

  // ---------- 体育娱乐 ----------
  sinaSource('新浪体育', 2512, 'sportsEnt', 10),
  sinaSource('新浪娱乐', 2513, 'sportsEnt', 10),
  rssSource('ESPN', 'https://www.espn.com/espn/rss/news', 'sportsEnt', { limit: 8 })
];

// 汇率（人民币计价）
async function collectFx() {
  const data = await fetchJson('https://open.er-api.com/v6/latest/USD');
  if (data?.result !== 'success') throw new Error('FX unavailable');
  const r = data.rates;
  const raw = (code) => r.CNY / r[code];
  const per = (code) => Number(raw(code).toFixed(4));
  return {
    updated: formatDateTime(toTimestamp(data.time_last_update_unix)),
    pairs: [
      { code: 'USD', name: '美元', cny: per('USD') },
      { code: 'EUR', name: '欧元', cny: per('EUR') },
      { code: 'GBP', name: '英镑', cny: per('GBP') },
      { code: 'JPY', name: '日元 (100)', cny: Number((raw('JPY') * 100).toFixed(3)) },
      { code: 'HKD', name: '港币', cny: per('HKD') },
      { code: 'KRW', name: '韩元 (1000)', cny: Number((raw('KRW') * 1000).toFixed(3)) }
    ]
  };
}

// ============================================================================
// 5. 关键词全网检索（澎湃 + 央视网）
// ============================================================================
async function searchKeywordLive(keyword, limit = 10) {
  const q = String(keyword || '').trim();
  if (!q) return [];

  const [tp, cctv] = await Promise.allSettled([
    (async () => {
      const data = await fetchJson('https://api.thepaper.cn/search/web/news', 7000, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ word: q, orderType: 3, pageNum: 1, pageSize: limit, searchType: 1 })
      });
      return (data?.data?.list || []).map((it, i) => makeItem({
        id: `kw-tp-${q}-${it.contId || i}`, category: 'keywords', source: '澎湃检索',
        title: cleanText(it.name || ''), summary: cleanText(it.summary || ''),
        url: it.contId ? `https://www.thepaper.cn/newsDetail_forward_${it.contId}` : '',
        tag: `#${q}`, ts: toTimestamp(it.pubTimeLong), time: it.pubTimeLong ? '' : (it.pubTime || '')
      }));
    })(),
    (async () => {
      const data = await fetchJson(`https://search.cctv.com/ifsearch.php?page=1&qtext=${encodeURIComponent(q)}&sort=date&pageSize=${Math.min(limit, 8)}&type=web`, 7000);
      return (data?.list || []).map((it, i) => makeItem({
        id: `kw-cctv-${q}-${i}`, category: 'keywords', source: '央视网',
        title: cleanText(it.all_title || it.title || ''), summary: cleanText(it.brief || ''),
        url: it.urllink, tag: `#${q}`, ts: toTimestamp(it.uploadtime)
      }));
    })()
  ]);

  const seen = new Set();
  const out = [];
  for (const it of [...(tp.value || []), ...(cctv.value || [])]) {
    if (!it.title || seen.has(it.title)) continue;
    seen.add(it.title);
    out.push({ ...it, keyword: q });
    if (out.length >= limit) break;
  }
  return out;
}

// ============================================================================
// 6. 并行采集调度
// ============================================================================
let latestSnapshot = null;
let collecting = null;

function interleave(groups) {
  const out = [];
  const max = Math.max(0, ...groups.map(g => g.length));
  for (let i = 0; i < max; i++) for (const g of groups) if (g[i]) out.push(g[i]);
  return out;
}

async function collectAllInner(customKeywords = appConfig.keywords) {
  const startedAt = Date.now();
  const sourceStatus = [];

  async function run(name, category, fn) {
    const t0 = Date.now();
    try {
      const items = await fn();
      sourceStatus.push({ name, category, ok: true, count: items.length, ms: Date.now() - t0 });
      return items;
    } catch (err) {
      sourceStatus.push({ name, category, ok: false, count: 0, ms: Date.now() - t0, error: err.message });
      return [];
    }
  }

  const keywords = (customKeywords || []).map(k => String(k).trim()).filter(Boolean).slice(0, 8);

  const [sourceResults, fx, kwResults] = await Promise.all([
    Promise.all(SOURCES.map(s => run(s.name, s.category, s.run).then(items => ({ s, items })))),
    collectFx().catch(() => null),
    Promise.all(keywords.map(kw => run(`追踪 · ${kw}`, 'keywords', () => searchKeywordLive(kw, 8))))
  ]);

  const categories = Object.fromEntries(CATEGORY_KEYS.map(k => [k, []]));

  for (const key of CATEGORY_KEYS) {
    if (key === 'keywords') continue;
    const parts = sourceResults.filter(r => r.s.category === key);
    if (key === 'hot') {
      categories.hot = interleave(parts.map(p => p.items));
    } else if (key === 'livelihood') {
      // 预警优先（已按级别排序），民生新闻按时间
      categories.livelihood = parts.flatMap(p => p.items);
    } else {
      categories[key] = parts.flatMap(p => p.items).sort((a, b) => (b.ts || 0) - (a.ts || 0));
    }
  }

  // 关键词：实时检索结果 + 全源二次匹配（中英文不区分大小写）
  const kwSeen = new Set();
  const kwItems = [];
  for (const grp of kwResults) for (const it of grp) {
    if (!kwSeen.has(it.title)) { kwSeen.add(it.title); kwItems.push(it); }
  }
  const all = CATEGORY_KEYS.filter(k => k !== 'keywords').flatMap(k => categories[k]);
  for (const kw of keywords) {
    const low = kw.toLowerCase();
    for (const it of all) {
      if (kwSeen.has(it.title)) continue;
      if (`${it.title} ${it.summary}`.toLowerCase().includes(low)) {
        kwSeen.add(it.title);
        kwItems.push({ ...it, id: `match-${kw}-${it.id}`, category: 'keywords', keyword: kw, tag: `#${kw}` });
      }
    }
  }
  categories.keywords = kwItems;

  const counts = Object.fromEntries(CATEGORY_KEYS.map(k => [k, categories[k].length]));
  counts.total = Object.values(categories).reduce((n, l) => n + l.length, 0);

  latestSnapshot = {
    updatedAt: formatDateTime(Date.now()),
    updatedTimestamp: Date.now(),
    elapsedMs: Date.now() - startedAt,
    sourceStatus: sourceStatus.sort((a, b) => CATEGORY_KEYS.indexOf(a.category) - CATEGORY_KEYS.indexOf(b.category)),
    categoryMeta: CATEGORIES,
    counts,
    fx,
    categories
  };
  return latestSnapshot;
}

function collectAll(keywords) {
  if (!collecting) {
    collecting = collectAllInner(keywords).finally(() => { collecting = null; });
  }
  return collecting;
}

// ============================================================================
// 7. 企业微信 Markdown 简报（4096 字节自动分片）
// ============================================================================
const GROUP_TITLE = { cn: '🇨🇳 国内', intl: '🌍 国际', more: '📌 更多' };
const CAT_EMOJI = {
  hot: '🔥', policy: '🏛️', cnFinance: '💹', cnTech: '💻', livelihood: '🌦️',
  world: '🌍', globalFinance: '📈', globalTech: '🚀', science: '🔬', disaster: '🌋',
  sportsEnt: '⚽', keywords: '🎯'
};

function buildBriefingChunks(snapshot, options = {}) {
  const cats = options.pushCategories || appConfig.pushCategories;
  const maxN = Math.max(1, Math.min(15, Number(options.maxPerCategory || appConfig.maxPerCategory || 5)));
  const dedup = Boolean(options.dedup);
  const sentTitles = [];

  const line = (it, i) => {
    const t = it.title.replace(/[\[\]()]/g, '');
    const meta = [it.source, it.hot || it.level].filter(Boolean).join(' · ');
    return `${i + 1}. ${it.url ? `[${t}](${it.url})` : t} <font color="comment">${meta}</font>`;
  };

  const sections = [];
  let lastGroup = '';
  for (const c of CATEGORIES) {
    if (!cats[c.key]) continue;
    const picked = [];
    const local = new Set();
    for (const it of snapshot.categories[c.key] || []) {
      if (!it.title || local.has(it.title)) continue;
      if (dedup && pushedTitleCache.has(it.title)) continue;
      local.add(it.title);
      picked.push(it);
      if (picked.length >= maxN) break;
    }
    if (!picked.length) continue;
    picked.forEach(it => sentTitles.push(it.title));
    const groupHeader = c.group !== lastGroup ? `## ${GROUP_TITLE[c.group]}\n` : '';
    lastGroup = c.group;
    sections.push(`${groupHeader}### ${CAT_EMOJI[c.key]} ${c.name}\n${picked.map(line).join('\n')}`);
  }

  if (!sections.length) return { chunks: [], sentTitles: [] };

  const includeFx = options.includeFx ?? appConfig.includeFx;
  const fxLine = includeFx && snapshot.fx
    ? `\n> 汇率：${snapshot.fx.pairs.slice(0, 3).map(p => `1 ${p.code} = ${p.cny} CNY`).join(' · ')}`
    : '';
  const header = `# 📡 全球情报速报\n> <font color="info">${snapshot.updatedAt}</font> · 监测 ${snapshot.counts.total} 条${fxLine}\n\n`;

  const chunks = [];
  let cur = header;
  for (const sec of sections) {
    const next = cur + sec + '\n\n';
    if (Buffer.byteLength(next, 'utf8') > 3600 && cur !== header) {
      chunks.push(cur.trim());
      cur = `# 📡 全球情报速报（续）\n\n${sec}\n\n`;
    } else {
      cur = next;
    }
  }
  if (cur.trim()) chunks.push(cur.trim());
  return { chunks, sentTitles };
}

async function sendWeComMarkdown(webhookUrl, content) {
  const url = String(webhookUrl || '').trim();
  if (!/^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=/.test(url)) {
    throw new Error('Webhook 地址无效，应以 https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key= 开头');
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ msgtype: 'markdown', markdown: { content } }),
    signal: AbortSignal.timeout(10000)
  });
  const data = await res.json();
  if (data.errcode !== 0) throw new Error(`企业微信返回 ${data.errcode}：${data.errmsg}`);
  return data;
}

function recordHistory(entry) {
  pushHistory.unshift({ id: Date.now(), time: formatDateTime(Date.now()), ...entry });
  pushHistory = pushHistory.slice(0, 50);
  saveJson(HISTORY_PATH, pushHistory);
}

async function executePush({ webhookUrl, trigger = 'manual', pushCategories, maxPerCategory, dedup = false, customItems = null }) {
  const target = webhookUrl || appConfig.webhookUrl;

  if (Array.isArray(customItems) && customItems.length) {
    const lines = customItems.map((it, i) => {
      const t = String(it.title || '').replace(/[\[\]()]/g, '');
      const meta = [it.source, it.hot || it.level].filter(Boolean).join(' · ');
      const sum = it.summary ? `\n> ${String(it.summary).slice(0, 120)}` : '';
      return `${i + 1}. ${it.url ? `[${t}](${it.url})` : t} <font color="comment">${meta}</font>${sum}`;
    }).join('\n');
    await sendWeComMarkdown(target, `## 📌 精选情报\n> <font color="info">${formatDateTime(Date.now())}</font>\n\n${lines}`);
    recordHistory({ trigger, ok: true, count: customItems.length, chunks: 1, preview: customItems[0].title });
    return { ok: true, count: customItems.length, chunks: 1 };
  }

  const snapshot = latestSnapshot || await collectAll();
  const { chunks, sentTitles } = buildBriefingChunks(snapshot, { pushCategories, maxPerCategory, dedup });
  if (!chunks.length) return { ok: true, count: 0, chunks: 0, message: '没有新的未推送内容' };

  for (const c of chunks) await sendWeComMarkdown(target, c);
  for (const t of sentTitles) {
    pushedTitleCache.add(t);
    if (pushedTitleCache.size > 2000) pushedTitleCache.delete(pushedTitleCache.values().next().value);
  }
  recordHistory({ trigger, ok: true, count: sentTitles.length, chunks: chunks.length, preview: sentTitles.slice(0, 2).join(' / ') });
  return { ok: true, count: sentTitles.length, chunks: chunks.length };
}

// ============================================================================
// 8. 定时任务
// ============================================================================
let lastDailyKey = '';
let lastIntervalTs = Date.now();

function nextScheduleText() {
  const s = appConfig.schedule;
  if (!s.enabled) return '';
  if (s.mode === 'interval') return `每 ${s.intervalMinutes} 分钟`;
  const now = new Date();
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const sorted = [...(s.dailyTimes || [])].sort();
  return sorted.find(t => t > hhmm) || (sorted[0] ? `明天 ${sorted[0]}` : '');
}

setInterval(async () => {
  const s = appConfig.schedule;
  if (!s?.enabled || !appConfig.webhookUrl) return;
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  const hhmm = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const key = `${now.toDateString()} ${hhmm}`;

  let due = false;
  if (s.mode === 'daily') {
    if ((s.dailyTimes || []).includes(hhmm) && lastDailyKey !== key) { lastDailyKey = key; due = true; }
  } else if (Date.now() - lastIntervalTs >= Math.max(5, Number(s.intervalMinutes || 60)) * 60000) {
    lastIntervalTs = Date.now();
    due = true;
  }
  if (!due) return;

  console.log(`[SCHEDULER] ${key} 定时采集推送`);
  try {
    await collectAll();
    const r = await executePush({ trigger: 'schedule', dedup: Boolean(s.dedup) });
    console.log('[SCHEDULER] 完成', r);
  } catch (err) {
    console.error('[SCHEDULER] 失败', err.message);
    recordHistory({ trigger: 'schedule', ok: false, count: 0, chunks: 0, error: err.message });
  }
}, 15000);

// ============================================================================
// 9. HTTP 服务
// ============================================================================
function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 2e6) reject(new Error('Body too large')); });
    req.on('end', () => { if (!raw) return resolve({}); try { resolve(JSON.parse(raw)); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon'
};

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const p = u.pathname;

    if (p === '/api/config' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, config: appConfig, categories: CATEGORIES, nextSchedule: nextScheduleText() });
    }

    if (p === '/api/config' && req.method === 'POST') {
      const b = await readBody(req);
      appConfig = normalizeConfig({
        ...appConfig,
        webhookUrl: typeof b.webhookUrl === 'string' ? b.webhookUrl.trim() : appConfig.webhookUrl,
        keywords: Array.isArray(b.keywords) ? b.keywords.map(k => String(k).trim()).filter(Boolean).slice(0, 8) : appConfig.keywords,
        maxPerCategory: b.maxPerCategory ? Math.max(1, Math.min(15, Number(b.maxPerCategory))) : appConfig.maxPerCategory,
        includeFx: typeof b.includeFx === 'boolean' ? b.includeFx : appConfig.includeFx,
        pushCategories: { ...appConfig.pushCategories, ...(b.pushCategories || {}) },
        schedule: { ...appConfig.schedule, ...(b.schedule || {}) }
      });
      saveJson(CONFIG_PATH, appConfig);
      lastIntervalTs = Date.now();
      return sendJson(res, 200, { ok: true, config: appConfig, nextSchedule: nextScheduleText() });
    }

    if (p === '/api/collect' && req.method === 'GET') {
      const force = u.searchParams.get('refresh') === '1';
      if (!force && latestSnapshot && Date.now() - latestSnapshot.updatedTimestamp < 120000) {
        return sendJson(res, 200, { ok: true, cached: true, data: latestSnapshot });
      }
      return sendJson(res, 200, { ok: true, cached: false, data: await collectAll() });
    }

    if (p === '/api/search' && req.method === 'GET') {
      const q = (u.searchParams.get('q') || '').trim();
      if (!q) return sendJson(res, 400, { ok: false, error: '请输入关键词' });
      return sendJson(res, 200, { ok: true, keyword: q, items: await searchKeywordLive(q, 15) });
    }

    if (p === '/api/preview' && req.method === 'POST') {
      const b = await readBody(req);
      const snap = latestSnapshot || await collectAll();
      const { chunks, sentTitles } = buildBriefingChunks(snap, {
        pushCategories: b.pushCategories, maxPerCategory: b.maxPerCategory, includeFx: b.includeFx
      });
      return sendJson(res, 200, { ok: true, chunks, count: sentTitles.length });
    }

    if (p === '/api/push/test' && req.method === 'POST') {
      const b = await readBody(req);
      await sendWeComMarkdown(b.webhookUrl || appConfig.webhookUrl, [
        '## ✅ 全球情报雷达 · 连接成功',
        `> <font color="info">${formatDateTime(Date.now())}</font>`,
        '> 之后的国内外简报会推送到这个群。'
      ].join('\n'));
      recordHistory({ trigger: 'test', ok: true, count: 1, chunks: 1, preview: '连接测试' });
      return sendJson(res, 200, { ok: true, message: '测试消息已发送' });
    }

    if (p === '/api/push/wecom' && req.method === 'POST') {
      const b = await readBody(req);
      if (b.refreshFirst) await collectAll();
      const r = await executePush({
        webhookUrl: b.webhookUrl, trigger: b.customItems ? 'single' : 'manual',
        pushCategories: b.pushCategories, maxPerCategory: b.maxPerCategory,
        dedup: Boolean(b.dedup), customItems: b.customItems || null
      });
      return sendJson(res, 200, r);
    }

    if (p === '/api/history' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, history: pushHistory });
    }

    // 静态文件
    const file = path.resolve(p === '/' ? path.join(PUBLIC_DIR, 'index.html') : path.join(PUBLIC_DIR, p));
    if (!file.startsWith(path.resolve(PUBLIC_DIR))) { res.writeHead(403); return res.end('Forbidden'); }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not Found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (err) {
    console.error('[ERROR]', err.message);
    sendJson(res, 500, { ok: false, error: err.message });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('\n====================================================');
  console.log(`  📡 全球情报雷达已启动 · ${SOURCES.length} 个数据源 · ${CATEGORIES.length} 个分类`);
  console.log(`  🌐 http://127.0.0.1:${PORT}`);
  console.log('====================================================\n');
});
