(() => {
  'use strict';

  const SEND_SVG = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>';
  const X_SVG = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

  const state = {
    config: null,
    categories: [],
    nextSchedule: '',
    snapshot: null,
    domain: 'frontpage', // 'frontpage' | 'cn' | 'intl' | 'keywords'
    channel: 'all',      // 'all' | category key
    sourceFilter: '',
    query: '',
    instantItems: null,
    itemIndex: new Map()
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s = '') => String(s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

  let bannerTimer = null;
  function notify(msg) {
    const el = $('banner');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
    const data = await res.json();
    if (!res.ok || data.ok === false) throw new Error(data.error || `请求失败 (${res.status})`);
    return data;
  }

  function relTime(ts, fallback) {
    if (!ts) return fallback || '';
    const min = Math.floor((Date.now() - ts) / 60000);
    if (min < 1) return '刚刚';
    if (min < 60) return `${min}m`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h`;
    return fallback ? fallback.slice(5, 16) : '';
  }

  function formatToday() {
    const d = new Date();
    const weeks = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 · ${weeks[d.getDay()]}`;
  }

  // =========================================================================
  // 1. 顶部行情条 & 二级频道条
  // =========================================================================
  function renderTicker() {
    const snap = state.snapshot;
    if (!snap) return;

    const fxHtml = snap.fx
      ? snap.fx.pairs.map(p => `<span class="fx-item"><span class="fx-code">${esc(p.code)}/CNY</span><span class="fx-val">${esc(p.cny)}</span></span>`).join('')
      : '<span class="ticker-meta">汇率暂不可用</span>';

    $('ticker-fx').innerHTML = `<span class="live-tag"><span class="live-dot"></span>LIVE</span>${fxHtml}`;

    const ok = snap.sourceStatus.filter(s => s.ok).length;
    const sched = state.nextSchedule ? `自动推送 ${state.nextSchedule}` : (state.config?.webhookUrl ? '微信已连接' : '未配置微信');
    $('ticker-status').innerHTML = `
      <span class="ticker-meta">${ok}/${snap.sourceStatus.length} 信源在线</span>
      <span class="ticker-meta">${snap.counts.total} 条情报</span>
      <span class="ticker-meta">${esc(sched)}</span>
      <span class="ticker-meta">更新 ${esc(snap.updatedAt.slice(11))}</span>
    `;
  }

  function renderNav() {
    $('domain-switch').querySelectorAll('button').forEach(btn => {
      btn.setAttribute('aria-pressed', String(btn.dataset.domain === state.domain));
    });

    const counts = state.snapshot?.counts || {};
    const bar = $('channel-bar');

    if (state.domain === 'keywords') {
      bar.innerHTML = `<button class="ch-tab" aria-current="page">关键词追踪 <span class="ch-count">${counts.keywords ?? 0}</span></button>`;
      return;
    }

    const cnCats = state.categories.filter(c => c.group === 'cn');
    const intlCats = state.categories.filter(c => c.group === 'intl');
    const moreCats = state.categories.filter(c => c.key === 'sportsEnt');

    const tabBtn = (key, label, cnt) => `
      <button class="ch-tab" type="button" data-ch="${esc(key)}" ${state.channel === key ? 'aria-current="page"' : ''}>
        ${esc(label)} <span class="ch-count">${cnt ?? 0}</span>
      </button>
    `;

    let html = '';
    if (state.domain === 'frontpage') {
      html += tabBtn('all', '全景头版', counts.total);
      html += '<span class="ch-sep"></span>';
      html += cnCats.map(c => tabBtn(c.key, c.name, counts[c.key])).join('');
      html += '<span class="ch-sep"></span>';
      html += intlCats.map(c => tabBtn(c.key, c.name, counts[c.key])).join('');
      html += moreCats.map(c => tabBtn(c.key, c.name, counts[c.key])).join('');
    } else if (state.domain === 'cn') {
      const cnTotal = cnCats.reduce((n, c) => n + (counts[c.key] || 0), 0);
      html += tabBtn('all', '国内全部', cnTotal);
      html += cnCats.map(c => tabBtn(c.key, c.name, counts[c.key])).join('');
    } else if (state.domain === 'intl') {
      const intlTotal = intlCats.reduce((n, c) => n + (counts[c.key] || 0), 0);
      html += tabBtn('all', '国际全部', intlTotal);
      html += intlCats.map(c => tabBtn(c.key, c.name, counts[c.key])).join('');
    }

    bar.innerHTML = html;
    bar.querySelectorAll('[data-ch]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.channel = btn.dataset.ch;
        state.sourceFilter = '';
        state.instantItems = null;
        renderNav();
        renderPage();
        window.scrollTo({ top: 0, behavior: 'auto' });
      });
    });
  }

  // =========================================================================
  // 2. 条目与卡片渲染
  // =========================================================================
  function filterItems(list) {
    const q = state.query.toLowerCase();
    return (list || []).filter(it => {
      if (state.sourceFilter && it.source !== state.sourceFilter && it.keyword !== state.sourceFilter) return false;
      if (q) {
        const hay = `${it.title} ${it.summary} ${it.source} ${it.tag} ${it.hot}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function signalBadge(item) {
    if (item.level) {
      const cls = item.level === '红色' ? 'red' : (item.level === '橙色' ? 'orange' : '');
      return `<span class="pill-signal ${cls}">${esc(item.level)}预警</span>`;
    }
    if (item.hot) return `<span class="pill-signal hot">${esc(item.hot)}</span>`;
    if (item.tag) return `<span class="pill-signal">${esc(item.tag)}</span>`;
    return '';
  }

  function renderStoryRow(item, { showSummary = false } = {}) {
    state.itemIndex.set(item.id, item);
    const t = relTime(item.ts, item.time);
    return `
      <article class="story-row">
        <div class="story-main">
          <a class="story-title" href="${esc(item.url || '#')}" target="_blank" rel="noopener noreferrer">${esc(item.title)}</a>
          ${showSummary && item.summary ? `<div class="story-summary">${esc(item.summary)}</div>` : ''}
          <div class="meta-line">
            <span class="meta-src">${esc(item.source)}</span>
            ${signalBadge(item)}
            ${t ? `<span class="meta-time">${esc(t)}</span>` : ''}
          </div>
        </div>
        <button class="send-btn" type="button" data-send-id="${esc(item.id)}" aria-label="推送到微信" title="单条推送到企业微信群">${SEND_SVG}</button>
      </article>
    `;
  }

  function bindSendButtons(root) {
    root.querySelectorAll('[data-send-id]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const item = state.itemIndex.get(btn.dataset.sendId);
        if (!item) return;
        if (!state.config?.webhookUrl) {
          openSettings();
          return notify('请先配置企业微信 Webhook 地址');
        }
        btn.disabled = true;
        try {
          await api('/api/push/wecom', { method: 'POST', body: JSON.stringify({ customItems: [item] }) });
          notify('已转发该条情报到企业微信群');
        } catch (err) {
          notify(err.message);
        } finally {
          btn.disabled = false;
        }
      });
    });
  }

  function renderFooterHealth(snap) {
    const ok = snap.sourceStatus.filter(s => s.ok).length;
    return `
      <details class="footer-health">
        <summary>信源监控：${ok}/${snap.sourceStatus.length} 在线 · 采集耗时 ${(snap.elapsedMs / 1000).toFixed(1)}s（点击展开明细）</summary>
        <div class="health-items">
          ${snap.sourceStatus.map(s => `<span><span class="h-dot ${s.ok ? '' : 'fail'}"></span>${esc(s.name)} (${s.ok ? s.count : '超时'})</span>`).join('')}
        </div>
      </details>
    `;
  }

  // =========================================================================
  // 3. 主页面渲染（全景头版 / 国内综合 / 国际综合 / 单频道）
  // =========================================================================
  function renderFrontpage(mode = 'frontpage') {
    const snap = state.snapshot;
    const cats = snap.categories;

    // 挑选头条组合
    const leadPool = mode === 'cn'
      ? [...filterItems(cats.policy), ...filterItems(cats.hot)]
      : mode === 'intl'
        ? [...filterItems(cats.world), ...filterItems(cats.globalFinance)]
        : [...filterItems(cats.world).slice(0, 2), ...filterItems(cats.policy).slice(0, 2), ...filterItems(cats.globalTech).slice(0, 2), ...filterItems(cats.hot).slice(0, 2)];

    const lead = leadPool[0];
    const subLeads = leadPool.slice(1, 4);

    if (lead) state.itemIndex.set(lead.id, lead);
    subLeads.forEach(x => state.itemIndex.set(x.id, x));

    const heroHtml = lead ? `
      <section class="hero-bento" aria-label="今日头条">
        <article class="lead-card">
          <div>
            <div class="kicker"><span>● 头条聚焦</span><span>· ${esc(lead.source)}</span></div>
            <h1 class="lead-title" style="margin-top: 10px;">
              <a href="${esc(lead.url || '#')}" target="_blank" rel="noopener noreferrer">${esc(lead.title)}</a>
            </h1>
            ${lead.summary ? `<p class="lead-summary" style="margin-top: 10px;">${esc(lead.summary)}</p>` : ''}
          </div>
          <div style="display:flex; align-items:center; justify-content:space-between; gap:12px;">
            <div class="meta-line" style="margin:0;">
              <span class="meta-src">${esc(lead.source)}</span>
              ${signalBadge(lead)}
              <span class="meta-time">${esc(relTime(lead.ts, lead.time))}</span>
            </div>
            <button class="send-btn" type="button" data-send-id="${esc(lead.id)}" aria-label="推送到微信" title="推送此条到微信">${SEND_SVG}</button>
          </div>
        </article>

        <div class="hero-side">
          ${subLeads.map(it => `
            <article class="hero-side-item">
              <div style="display:flex; justify-content:space-between; gap:8px;">
                <a class="hero-side-title" href="${esc(it.url || '#')}" target="_blank" rel="noopener noreferrer">${esc(it.title)}</a>
                <button class="send-btn" type="button" data-send-id="${esc(it.id)}" aria-label="推送到微信">${SEND_SVG}</button>
              </div>
              <div class="meta-line" style="margin-top: 2px;">
                <span class="meta-src">${esc(it.source)}</span>
                ${signalBadge(it)}
                <span class="meta-time">${esc(relTime(it.ts, it.time))}</span>
              </div>
            </article>
          `).join('')}
        </div>
      </section>
    ` : '';

    // 左侧编辑部双栏板块
    const sectionOrder = mode === 'cn'
      ? ['policy', 'cnFinance', 'cnTech', 'livelihood']
      : mode === 'intl'
        ? ['world', 'globalFinance', 'globalTech', 'science', 'disaster']
        : ['world', 'policy', 'globalTech', 'globalFinance', 'cnFinance', 'cnTech', 'science', 'livelihood'];

    const desksHtml = sectionOrder.map(key => {
      const meta = state.categories.find(c => c.key === key);
      if (!meta) return '';
      const list = filterItems(cats[key]).slice(0, 6);
      if (!list.length && state.query) return '';
      return `
        <section class="desk-section">
          <div class="desk-head">
            <h2 class="desk-title">${esc(meta.name)} <span class="desk-tag">${meta.group === 'intl' ? 'GLOBAL' : 'CHINA'}</span></h2>
            <button class="desk-more" type="button" data-open-ch="${esc(key)}">全部 ${cats[key].length} →</button>
          </div>
          <div>
            ${list.length ? list.map(it => renderStoryRow(it, { showSummary: false })).join('') : '<div class="empty-state">暂无匹配情报</div>'}
          </div>
        </section>
      `;
    }).join('');

    // 右侧栏：热搜 Top 10 + 7×24 全球快讯时间轴 + 预警/地震
    const hotTop = filterItems(cats.hot).slice(0, 10);
    hotTop.forEach(it => state.itemIndex.set(it.id, it));

    const wirePool = [
      ...cats.cnFinance.slice(0, 4),
      ...cats.globalFinance.slice(0, 4),
      ...cats.world.slice(0, 4),
      ...cats.globalTech.slice(0, 4),
      ...cats.cnTech.slice(0, 4)
    ].filter(x => x.ts > 0).sort((a, b) => b.ts - a.ts);
    const wireItems = filterItems(wirePool).slice(0, 10);
    wireItems.forEach(it => state.itemIndex.set(it.id, it));

    const alertItems = [
      ...cats.livelihood.filter(x => x.level === '红色' || x.level === '橙色').slice(0, 3),
      ...cats.disaster.slice(0, 3)
    ];
    alertItems.forEach(it => state.itemIndex.set(it.id, it));

    const railHtml = `
      <aside class="right-rail" aria-label="实时榜单与快讯">
        <section class="rail-card">
          <div class="rail-head">
            <h3 class="rail-title"><span class="brand-dot"></span>全网热搜 Top 10</h3>
            <button class="desk-more" type="button" data-open-ch="hot">全部 →</button>
          </div>
          <div>
            ${hotTop.map((it, i) => `
              <div class="rank-row">
                <span class="rank-num ${i < 3 ? 'top' : ''}">${String(i + 1).padStart(2, '0')}</span>
                <div class="rank-body">
                  <a class="rank-link" href="${esc(it.url || '#')}" target="_blank" rel="noopener noreferrer">${esc(it.title)}</a>
                  <div class="meta-line" style="margin-top:3px;">
                    <span class="meta-src">${esc(it.source)}</span>
                    ${it.hot ? `<span class="meta-time">${esc(it.hot)}</span>` : ''}
                  </div>
                </div>
                <button class="send-btn" type="button" data-send-id="${esc(it.id)}" aria-label="推送到微信">${SEND_SVG}</button>
              </div>
            `).join('')}
          </div>
        </section>

        <section class="rail-card">
          <div class="rail-head">
            <h3 class="rail-title">7×24 全球快讯</h3>
            <span class="meta-time">实时流</span>
          </div>
          <div class="wire-list">
            ${wireItems.map(it => `
              <div class="wire-item">
                <div style="flex:1; min-width:0;">
                  <span class="wire-time">${esc(it.time ? it.time.slice(11, 16) : relTime(it.ts))} · ${esc(it.source)}</span>
                  <a class="wire-title" href="${esc(it.url || '#')}" target="_blank" rel="noopener noreferrer">${esc(it.title)}</a>
                </div>
                <button class="send-btn" type="button" data-send-id="${esc(it.id)}" aria-label="推送到微信">${SEND_SVG}</button>
              </div>
            `).join('')}
          </div>
        </section>

        ${alertItems.length ? `
          <section class="rail-card">
            <div class="rail-head">
              <h3 class="rail-title">全球地震 & 气象预警</h3>
              <button class="desk-more" type="button" data-open-ch="disaster">更多 →</button>
            </div>
            <div>
              ${alertItems.map(it => renderStoryRow(it, { showSummary: false })).join('')}
            </div>
          </section>
        ` : ''}
      </aside>
    `;

    $('page').innerHTML = `
      <div class="frontpage-grid">
        <div>
          ${heroHtml}
          <div class="desk-grid">${desksHtml}</div>
        </div>
        ${railHtml}
      </div>
      ${renderFooterHealth(snap)}
    `;

    $('page').querySelectorAll('[data-open-ch]').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.openCh;
        const meta = state.categories.find(c => c.key === key);
        state.domain = meta?.group === 'intl' ? 'intl' : (meta?.group === 'cn' ? 'cn' : 'frontpage');
        state.channel = key;
        state.sourceFilter = '';
        renderNav();
        renderPage();
        window.scrollTo({ top: 0, behavior: 'auto' });
      });
    });

    bindSendButtons($('page'));
  }

  function renderChannelView(chKey) {
    const snap = state.snapshot;
    const meta = state.categories.find(c => c.key === chKey);
    const rawList = (chKey === 'keywords' && state.instantItems)
      ? state.instantItems
      : (snap.categories[chKey] || []);

    const facetKeys = chKey === 'keywords'
      ? [...new Set(rawList.map(x => x.keyword).filter(Boolean))]
      : [...new Set(rawList.map(x => x.source).filter(Boolean))];

    const pillsHtml = facetKeys.length > 1 ? `
      <div class="filter-pills">
        <button class="fpill" type="button" data-src="" aria-pressed="${state.sourceFilter === ''}">全部 (${rawList.length})</button>
        ${facetKeys.map(k => {
          const cnt = rawList.filter(x => (chKey === 'keywords' ? x.keyword : x.source) === k).length;
          return `<button class="fpill" type="button" data-src="${esc(k)}" aria-pressed="${state.sourceFilter === k}">${esc(k)} (${cnt})</button>`;
        }).join('')}
      </div>
    ` : '';

    let kwBox = '';
    if (chKey === 'keywords') {
      const kws = state.config?.keywords || [];
      kwBox = `
        <section class="kw-box">
          <form class="kw-form" id="kw-form">
            <input class="text-input" id="kw-input" placeholder="输入关注词（如：AI、芯片、降息、补贴）…" autocomplete="off" />
            <button class="btn" type="button" id="btn-kw-search">临时全网快搜</button>
            <button class="btn btn-primary" type="submit">加入长期追踪</button>
          </form>
          <div class="kw-tokens">
            ${kws.length
              ? kws.map(k => `<span class="kw-token"># ${esc(k)} <button type="button" data-del-kw="${esc(k)}" aria-label="移除 ${esc(k)}">${X_SVG}</button></span>`).join('')
              : '<span class="meta-time">暂无长期追踪词</span>'}
          </div>
        </section>
      `;
    }

    const filtered = filterItems(rawList);

    $('page').innerHTML = `
      <div class="channel-page">
        <div class="channel-hero">
          <div>
            <h2>${esc(meta ? meta.name : '情报频道')}</h2>
            <p>${esc(meta ? meta.desc : '')}</p>
          </div>
          <span class="meta-time">共 ${filtered.length} 条</span>
        </div>
        ${kwBox}
        ${pillsHtml}
        <section class="feed-list">
          ${filtered.length
            ? filtered.map(it => renderStoryRow(it, { showSummary: true })).join('')
            : '<div class="empty-state"><strong>没有匹配的情报</strong>尝试清空搜索词或点击右上角重新采集。</div>'}
        </section>
        ${renderFooterHealth(snap)}
      </div>
    `;

    $('page').querySelectorAll('[data-src]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.sourceFilter = btn.dataset.src;
        renderPage();
      });
    });

    if (chKey === 'keywords') {
      $('kw-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const val = $('kw-input').value.trim();
        if (!val) return notify('请先输入关键词');
        const cur = state.config.keywords || [];
        if (cur.includes(val)) return notify('已在追踪列表中');
        const next = [...cur, val].slice(0, 8);
        await api('/api/config', { method: 'POST', body: JSON.stringify({ keywords: next }) });
        state.config.keywords = next;
        notify(`已添加「${val}」，正在采集…`);
        await refresh(true);
      });

      $('btn-kw-search').addEventListener('click', async () => {
        const val = $('kw-input').value.trim();
        if (!val) return notify('请输入要检索的关键词');
        notify(`正在全网检索「${val}」…`);
        try {
          const res = await api(`/api/search?q=${encodeURIComponent(val)}`);
          state.instantItems = res.items;
          renderPage();
          notify(`检索到 ${res.items.length} 条关于「${val}」的报道`);
        } catch (err) {
          notify(err.message);
        }
      });

      $('page').querySelectorAll('[data-del-kw]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const target = btn.dataset.delKw;
          const next = (state.config.keywords || []).filter(k => k !== target);
          await api('/api/config', { method: 'POST', body: JSON.stringify({ keywords: next }) });
          state.config.keywords = next;
          notify(`已移除「${target}」`);
          await refresh(true);
        });
      });
    }

    bindSendButtons($('page'));
  }

  function renderPage() {
    if (!state.snapshot) return;
    state.itemIndex.clear();
    if (state.domain === 'keywords') return renderChannelView('keywords');
    if (state.channel !== 'all') return renderChannelView(state.channel);
    renderFrontpage(state.domain);
  }

  // =========================================================================
  // 4. 采集与设置 Sheet
  // =========================================================================
  async function loadConfig() {
    const res = await api('/api/config');
    state.config = res.config;
    state.categories = res.categories || [];
    state.nextSchedule = res.nextSchedule || '';
  }

  async function refresh(force = false) {
    const btn = $('btn-refresh');
    btn.disabled = true;
    btn.classList.add('is-busy');
    try {
      const res = await api(`/api/collect${force ? '?refresh=1' : ''}`);
      state.snapshot = res.data;
      state.instantItems = null;
      renderTicker();
      renderNav();
      renderPage();
      if (force) notify(`全球采集完成：${res.data.counts.total} 条情报`);
    } catch (err) {
      notify(`采集失败：${err.message}`);
    } finally {
      btn.disabled = false;
      btn.classList.remove('is-busy');
    }
  }

  const setSw = (el, on) => el.setAttribute('aria-checked', String(Boolean(on)));
  const getSw = (el) => el.getAttribute('aria-checked') === 'true';
  const wireSw = (el) => el.addEventListener('click', () => setSw(el, !getSw(el)));

  function renderCategoryToggles() {
    const pc = state.config?.pushCategories || {};
    $('cfg-categories').innerHTML = ['cn', 'intl', 'more'].map(g => {
      const list = state.categories.filter(c => c.group === g);
      return `
        <div class="card-group toggle-grid" style="margin-bottom: 8px;">
          ${list.map(c => `
            <div class="set-row">
              <span class="set-label" id="lbl-c-${esc(c.key)}">${esc(c.name)}</span>
              <button class="switch" type="button" role="switch" data-cat-sw="${esc(c.key)}" aria-checked="${Boolean(pc[c.key])}" aria-labelledby="lbl-c-${esc(c.key)}"></button>
            </div>
          `).join('')}
        </div>
      `;
    }).join('');
    $('cfg-categories').querySelectorAll('[data-cat-sw]').forEach(wireSw);
  }

  function setSchedMode(mode) {
    $('cfg-mode').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
    $('row-times').hidden = mode !== 'daily';
    $('row-interval').hidden = mode === 'daily';
  }

  async function loadHistory() {
    try {
      const res = await api('/api/history');
      const list = res.history || [];
      const labels = { schedule: '定时推送', test: '测试', single: '单条转发', manual: '简报推送' };
      $('history').innerHTML = list.length
        ? list.slice(0, 8).map(h => `
            <div class="set-row col" style="gap:3px;">
              <div style="display:flex; justify-content:space-between; font-size:12.5px;">
                <strong style="color:${h.ok ? 'var(--live)' : 'var(--danger)'}">${h.ok ? '● 成功' : '● 失败'} · ${esc(labels[h.trigger] || '推送')}</strong>
                <span class="meta-time">${esc(h.time)}</span>
              </div>
              <div style="font-size:12px; color:var(--ink-2);">${esc(h.error || `共 ${h.count} 条（${h.chunks} 条微信消息）· ${h.preview || ''}`)}</div>
            </div>
          `).join('')
        : '<div class="set-row"><span style="color:var(--ink-3); font-size:12.5px;">暂无推送记录</span></div>';
    } catch {}
  }

  function openSettings() {
    const c = state.config;
    if (!c) return;
    $('cfg-webhook').value = c.webhookUrl || '';
    $('cfg-max').value = String(c.maxPerCategory || 5);
    setSw($('cfg-fx'), c.includeFx !== false);
    setSw($('cfg-sched'), Boolean(c.schedule?.enabled));
    setSchedMode(c.schedule?.mode || 'daily');
    $('cfg-times').value = (c.schedule?.dailyTimes || ['08:30', '12:30', '19:00']).join(', ');
    $('cfg-interval').value = String(c.schedule?.intervalMinutes || 60);
    setSw($('cfg-dedup'), c.schedule?.dedup !== false);
    renderCategoryToggles();
    loadHistory();
    $('settings').showModal();
  }

  async function saveSettings() {
    const pushCategories = {};
    $('cfg-categories').querySelectorAll('[data-cat-sw]').forEach(el => {
      pushCategories[el.dataset.catSw] = getSw(el);
    });
    const mode = $('cfg-mode').querySelector('[aria-pressed="true"]')?.dataset.mode || 'daily';
    const dailyTimes = $('cfg-times').value.split(/[,，\s]+/).map(s => s.trim()).filter(s => /^\d{2}:\d{2}$/.test(s));

    try {
      const res = await api('/api/config', {
        method: 'POST',
        body: JSON.stringify({
          webhookUrl: $('cfg-webhook').value.trim(),
          maxPerCategory: Number($('cfg-max').value) || 5,
          includeFx: getSw($('cfg-fx')),
          pushCategories,
          schedule: {
            enabled: getSw($('cfg-sched')),
            mode,
            dailyTimes: dailyTimes.length ? dailyTimes : ['08:30', '12:30', '19:00'],
            intervalMinutes: Math.max(5, Number($('cfg-interval').value) || 60),
            dedup: getSw($('cfg-dedup'))
          }
        })
      });
      state.config = res.config;
      state.nextSchedule = res.nextSchedule || '';
      $('settings').close();
      renderTicker();
      notify('设置已保存');
    } catch (err) {
      notify(err.message);
    }
  }

  async function openPreview() {
    try {
      const res = await api('/api/preview', { method: 'POST', body: '{}' });
      $('preview-body').innerHTML = res.chunks.length
        ? res.chunks.map((c, i) => `
            <div>
              <div class="group-title">消息分片 ${i + 1} / ${res.chunks.length} · 共 ${res.count} 条精选</div>
              <pre class="md-preview">${esc(c)}</pre>
            </div>
          `).join('')
        : '<div class="empty-state"><strong>暂无可推送内容</strong>请在设置中勾选至少一个分类。</div>';
      $('btn-preview-send').disabled = !res.chunks.length;
      $('preview').showModal();
    } catch (err) {
      notify(err.message);
    }
  }

  async function sendBriefing() {
    if (!state.config?.webhookUrl) {
      $('preview').close();
      openSettings();
      return notify('请先配置企业微信 Webhook 地址');
    }
    const btn = $('btn-preview-send');
    btn.disabled = true;
    btn.textContent = '发送中…';
    try {
      const res = await api('/api/push/wecom', { method: 'POST', body: JSON.stringify({ refreshFirst: false }) });
      $('preview').close();
      notify(`已发送 ${res.count} 条情报到企业微信群（${res.chunks} 条消息）`);
    } catch (err) {
      notify(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '确认发送到微信群';
    }
  }

  // =========================================================================
  // 5. 事件绑定与初始化
  // =========================================================================
  $('today-date').textContent = formatToday();

  $('btn-home').addEventListener('click', () => {
    state.domain = 'frontpage';
    state.channel = 'all';
    state.sourceFilter = '';
    renderNav();
    renderPage();
  });

  $('domain-switch').querySelectorAll('button').forEach(btn => {
    btn.addEventListener('click', () => {
      state.domain = btn.dataset.domain;
      state.channel = state.domain === 'keywords' ? 'keywords' : 'all';
      state.sourceFilter = '';
      state.instantItems = null;
      renderNav();
      renderPage();
      window.scrollTo({ top: 0, behavior: 'auto' });
    });
  });

  $('search').addEventListener('input', (e) => { state.query = e.target.value.trim(); renderPage(); });
  $('btn-refresh').addEventListener('click', () => refresh(true));
  $('btn-settings').addEventListener('click', openSettings);
  $('btn-push').addEventListener('click', openPreview);

  $('btn-cancel').addEventListener('click', () => $('settings').close());
  $('btn-cancel-2').addEventListener('click', () => $('settings').close());
  $('btn-save').addEventListener('click', saveSettings);
  $('btn-preview-close').addEventListener('click', () => $('preview').close());
  $('btn-preview-cancel').addEventListener('click', () => $('preview').close());
  $('btn-preview-send').addEventListener('click', sendBriefing);

  ['settings', 'preview'].forEach(id => {
    $(id).addEventListener('click', (e) => { if (e.target === $(id)) $(id).close(); });
  });

  wireSw($('cfg-fx'));
  wireSw($('cfg-sched'));
  wireSw($('cfg-dedup'));

  $('step-down').addEventListener('click', () => { $('cfg-max').value = String(Math.max(1, Number($('cfg-max').value) - 1)); });
  $('step-up').addEventListener('click', () => { $('cfg-max').value = String(Math.min(15, Number($('cfg-max').value) + 1)); });
  $('cfg-mode').querySelectorAll('button').forEach(b => b.addEventListener('click', () => setSchedMode(b.dataset.mode)));

  $('btn-test').addEventListener('click', async () => {
    const url = $('cfg-webhook').value.trim();
    if (!url) return notify('请先粘贴 Webhook 地址');
    const btn = $('btn-test');
    btn.disabled = true;
    try {
      const res = await api('/api/push/test', { method: 'POST', body: JSON.stringify({ webhookUrl: url }) });
      notify(res.message);
      loadHistory();
    } catch (err) {
      notify(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === ',') { e.preventDefault(); openSettings(); return; }
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (e.key === '/') { e.preventDefault(); $('search').focus(); }
    else if (e.key.toLowerCase() === 'r' && !e.metaKey && !e.ctrlKey) refresh(true);
  });

  (async () => {
    await loadConfig();
    renderNav();
    await refresh(false);
  })();
})();
