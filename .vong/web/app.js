/* ================= vong 视频站 · 前端 ================= */
(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const enc = encodeURIComponent;
  const mqDesk = window.matchMedia('(min-width:960px)');
  /* 触屏设备（手机 / iPad 等）：控件自动隐藏会让用户找不到按钮，所以触屏上不再自动隐藏 */
  const TOUCH_UI = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
                   /iPad|iPhone|iPod/.test(navigator.userAgent) ||
                   (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));

  const S = {
    cfg: null,
    dir: '',
    list: null,
    progress: {},
    playlist: [],
    idx: -1,
    current: null,
    activePath: '',
    mediaPath: '',
    hideTimer: 0,
    saveTick: 0,
    thumbCache: new Map(),
    thumbQueue: [],
    thumbBusy: 0,
    treeNodes: new Map(),
    rate: 1,
    subOn: true,
    autoplay: true,
    vol: 1,
    winMode: true,
    filter: 'all',
  };
  try { S.winMode = localStorage.getItem('vong.winmode') !== '0'; } catch (e) { /* ignore */ }
  /* 模仿 Windows：单击选中、双击打开。触屏上双击不可靠，仍保持单击打开 */
  const winModeActive = () => !!S.winMode && !TOUCH_UI;

  const icon = (n, cls = '') =>
    `<svg class="${cls}" viewBox="0 0 24 24"><use href="#i-${n}"/></svg>`;
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const fmt = (t) => {
    if (!isFinite(t) || t < 0) t = 0;
    t = Math.floor(t);
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    const p = (n) => String(n).padStart(2, '0');
    return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
  };
  const fmtShort = (t) => {
    if (!isFinite(t) || t <= 0) return '';
    const m = Math.floor(t / 60), s = Math.floor(t % 60);
    return m ? `${m}:${String(s).padStart(2, '0')}` : `0:${String(s).padStart(2, '0')}`;
  };
  const baseName = (p) => p.split('/').pop() || p;
  const stem = (n) => n.replace(/\.(mp4|m4v|mov|webm|mkv|avi|wmv|flv|ts|mpg|mpeg|3gp|rmvb|rm|asf|vob|ogv|m2ts|mts|f4v|jpg|jpeg|jfif|png|webp|gif|bmp|avif|svg|tif|tiff)$/i, '');

  async function api(path, opt) {
    const r = await fetch(path, Object.assign({ cache: 'no-store' }, opt || {}));
    if (!r.ok) {
      let msg = r.status + ' ' + r.statusText;
      try { const j = await r.json(); msg = j.error || msg; } catch (e) { /* ignore */ }
      throw new Error(msg);
    }
    return r.json();
  }

  /* 当前右侧窗口对应的地址：p 保留中间列表所在目录，v 指向正在看的视频/图片。
     这样刷新后既恢复右侧内容，也能在列表里重新定位并选中同一项。 */
  function setMediaUrl(path, dir) {
    const q = new URLSearchParams();
    const d = dir == null ? S.dir : dir;
    if (d) q.set('p', d);
    if (path) q.set('v', path);
    const s = q.toString();
    history.replaceState({ p: d || '', v: path || '' }, '', s ? '?' + s : location.pathname);
  }

  function listHasPath(path) {
    if (!S.list || !path) return false;
    return [].concat(S.list.videos || [], S.list.images || []).some((x) => x.path === path);
  }

  function dirForMedia(path) {
    if (listHasPath(path)) return S.dir;
    return path ? path.split('/').slice(0, -1).join('/') : S.dir;
  }

  /* ================= 启动 ================= */
  function showErr(msg) {
    try {
      console.error(msg);
      const d = document.createElement('div');
      d.className = 'js-err';
      d.textContent = '脚本错误：' + msg;
      document.body.appendChild(d);
      setTimeout(() => d.remove(), 16000);
    } catch (e) { /* ignore */ }
  }
  window.addEventListener('error', (e) => {
    showErr((e.message || 'unknown') + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno);
  });
  window.addEventListener('unhandledrejection', (e) => {
    showErr('Promise ' + ((e.reason && (e.reason.message || e.reason)) || ''));
  });

  /* 临时诊断（?diag=1） */
  if (new URLSearchParams(location.search).has('diag')) {
    const box = document.createElement('div');
    box.className = 'diag';
    document.body.appendChild(box);
    setInterval(() => {
      const g = document.getElementById('grid');
      const b = document.getElementById('browse');
      box.textContent = [
        `win ${innerWidth}x${innerHeight} dpr ${devicePixelRatio}`,
        `browse ${Math.round(b.clientWidth)} grid ${Math.round(g.getBoundingClientRect().width)}`,
        `gridcols ${getComputedStyle(g).gridTemplateColumns}`,
        `video rs${V.readyState} ns${V.networkState} err${V.error ? V.error.code : 0} dur ${isFinite(V.duration) ? Math.round(V.duration) : '-'}`,
        `playing ${!V.paused} t=${Math.round(V.currentTime)} src=${(V.currentSrc || '').split('?')[0]}`,
      ].join('\n');
    }, 700);
  }

  async function boot() {
    try {
      S.cfg = await api('/api/config');
    } catch (e) {
      toast('连不上本地服务，请确认 vong 服务在运行');
      return;
    }
    $('#rootPath').textContent = S.cfg.root;
    const lan = (S.cfg.lan && S.cfg.lan[0]) || S.cfg.local;
    $('#lanLabel').textContent = lan.replace('http://', '');
    loadVol();
    paintFilter();
    const prog = loadProgress();          // 并行，不挡住首屏

    const q = new URLSearchParams(location.search);
    const v = q.get('v') || '';
    // 新地址会同时带 p（列表目录）和 v（视频/图片）；旧地址只有 v 时，
    // 从文件路径倒推出它所在目录，刷新后中间列表才不会回到根目录。
    const startDir = q.get('p') || (v ? v.split('/').slice(0, -1).join('/') : '');
    await openDir(startDir, { push: false });
    buildTree();
    prog.then(() => {                     // 进度回来后再刷一次，补进度条
      if (S.list) renderHome(S.list);
      if (S.dir === '') renderGrid(S.list);
    });
    if (v) {
      if (isImgItem({ path: v, name: baseName(v) })) openLightboxAt(v);
      else await playPath(v, { push: false });
    }
    bindGlobal();

    if (!mqDesk.matches) {
      $('#btnShare').classList.remove('hidden');
    }
  }

  /* ================= 进度 ================= */
  async function loadProgress() {
    try {
      const d = await api('/api/progress');
      S.progress = d.items || {};
    } catch (e) { S.progress = {}; }
  }

  function saveProgress(force) {
    const v = V;
    // 必须用“当前真正加载在 video 里的路径”，不能用 S.current：
    // 切到下一个视频时 S.current 已经先变了，而旧视频的 pause / timeupdate
    // 事件还可能晚一步触发，否则会把旧进度写到新视频名下。
    const path = S.mediaPath;
    if (!path || !v || !isFinite(v.duration) || v.duration <= 0) return;
    const t = v.currentTime, d = v.duration;
    if (t < 0.5) return;
    S.progress[path] = { t, d, at: Date.now() / 1000 };
    const body = JSON.stringify({ path, t, d });
    try {
      if (force && navigator.sendBeacon) {
        navigator.sendBeacon('/api/progress', new Blob([body], { type: 'application/json' }));
      } else {
        fetch('/api/progress', { method: 'POST', body, keepalive: true });
      }
    } catch (e) { /* ignore */ }
  }

  function getProg(path) {
    const p = S.progress[path];
    if (!p || !p.d) return null;
    return p;
  }

  function folderProgress(path) {
    let best = null;
    for (const k in S.progress) {
      if (k === path || k.indexOf(path + '/') === 0) {
        const v = S.progress[k];
        if (v && (!best || (v.at || 0) > best.at)) best = Object.assign({ path: k }, v);
      }
    }
    return best;
  }

  /* ================= 封面（服务端生成） ================= */
  function thumbURL(path, isDir) {
    return '/thumb?path=' + enc(path) + (isDir ? '&dir=1' : '');
  }

  function imgURL(path) {
    return '/img?path=' + enc(path);
  }

  function isImgItem(v) {
    return !!(v && (v.kind === 'img' || /\.(jpg|jpeg|jfif|png|webp|gif|bmp|avif|svg|tif|tiff)$/i.test(v.name || v.path || '')));
  }

  function bindImgs(scope) {
    Array.from(scope.querySelectorAll('img[data-thumb]')).forEach((img) => {
      const ok = () => {
        img.classList.add('on');
        const t = img.closest('.thumb');
        if (t) t.classList.add('loaded');   // 有真封面就把占位图标收掉
      };
      img.addEventListener('load', ok);
      img.addEventListener('error', () => {
        // 封面还在生成（第一次打开新编码的片子会慢一点）：等一会儿再要一次
        if (!img.dataset.retry) {
          img.dataset.retry = '1';
          const src = img.getAttribute('src') || '';
          setTimeout(() => {
            if (!img.isConnected || !src) return;
            img.src = src + (src.indexOf('?') >= 0 ? '&' : '?') + 'rt=' + Date.now();
          }, 1800);
        } else {
          img.remove();
        }
      });
      if (img.complete && img.naturalWidth) ok();
    });
  }

  /* ================= 浏览 ================= */
  async function openDir(path, opt = {}) {
    path = path || '';
    let d;
    try {
      d = await api('/api/list?path=' + enc(path));
    } catch (e) {
      toast('打开失败：' + e.message);
      return;
    }
    S.dir = d.path;
    S.list = d;
    if (winModeActive() && !editing) { SEL.clear(); selAnchor = ''; }
    renderCrumbs(d);
    renderGrid(d);
    renderHome(d);
    if (opt.push !== false) {
      const q = d.path ? '?p=' + enc(d.path) : location.pathname;
      history.pushState({ p: d.path }, '', q);
    }
    syncTree(d.path);
    if (!opt.keep) $('#browse').scrollTop = 0;
  }

  function renderCrumbs(d) {
    const box = $('#crumbs');
    const rootName = S.cfg ? S.cfg.rootName : '首页';
    let html = `<button class="crumb ${d.path ? '' : 'cur'}" data-path="">${esc(rootName)}</button>`;
    d.crumbs.forEach((c, i) => {
      html += `<span class="crumb-sep">${icon('chev')}</span>`;
      html += `<button class="crumb ${i === d.crumbs.length - 1 ? 'cur' : ''}" data-path="${esc(c.path)}">${esc(c.name)}</button>`;
    });
    box.innerHTML = html;
    box.querySelectorAll('.crumb').forEach((b) => {
      b.onclick = () => openDir(b.dataset.path);
    });
    $('#mBack').classList.toggle('hidden', !d.path);
    box.scrollLeft = 9999;
  }

  function renderHome(d) {
    const home = $('#home');
    if (d.path !== '') { home.innerHTML = ''; return; }
    const recent = Object.keys(S.progress)
      .map((k) => Object.assign({ path: k }, S.progress[k]))
      .filter((v) => v && v.d)
      .sort((a, b) => (b.at || 0) - (a.at || 0))
      .slice(0, 12);
    if (!recent.length) { home.innerHTML = ''; return; }
    const cards = recent.map((r) => {
      const pct = Math.min(100, (r.t / r.d) * 100);
      const folder = baseName(r.path.split('/').slice(0, -1).join('/')) || S.cfg.rootName;
      return `<button class="mini-card" data-path="${esc(r.path)}">
        <div class="mt">
          <div class="ph">${fmtShort(r.t)} / ${fmtShort(r.d)}</div>
          <img data-thumb src="${thumbURL(r.path)}" loading="lazy" decoding="async" alt="">
          <div class="bar"><i style="width:${pct.toFixed(1)}%"></i></div>
        </div>
        <div class="mc"><b>${esc(stem(baseName(r.path)))}</b><span>${esc(folder)} · 看到 ${fmt(r.t)}</span></div>
      </button>`;
    }).join('');
    home.innerHTML = `<section class="shelf">
      <div class="shelf-head"><h2>继续观看</h2><span class="sub">${recent.length} 部</span>
        <button class="act" id="clearRecent">清除记录</button></div>
      <div class="shelf-row">${cards}</div>
    </section>`;
    $('#home').querySelectorAll('.mini-card').forEach((el) => {
      el.onclick = () => playPath(el.dataset.path);
    });
    bindImgs($('#home'));
    $('#clearRecent').onclick = async () => {
      await fetch('/api/progress/clear', { method: 'POST', body: '{}' });
      S.progress = {};
      renderHome(S.list);
      if (S.dir === '') renderGrid(S.list);
    };
  }

  function setEmpty(main, sub) {
    const box = $('#empty');
    const p = box.querySelector('p');
    const s = box.querySelector('span');
    if (main && p) p.textContent = main;
    if (sub && s) s.textContent = sub;
  }

  /* 一张视频卡的 HTML（列表和搜索结果共用） */
  function vcardHTML(v) {
    if (isImgItem(v)) return icardHTML(v);
    const p = getProg(v.path);
    const pct = p ? Math.min(100, (p.t / p.d) * 100) : 0;
    const dur = p && p.d ? fmt(p.d) : '';
    const badge = dur || v.sizeText || '';
    const sub = p ? `看到 ${fmt(p.t)} · ${fmt(p.d)}` : (v.sub ? '带字幕' : v.sizeText || '');
    const nm = stem(v.name);
    // 哈希/UUID 名字当占位文字没意义，换成图标
    const ugly = /^[0-9a-f]{8}[-_]/i.test(nm) || /^[0-9a-f]{16,}$/i.test(nm);
    return `<article class="card" data-kind="vid" data-path="${esc(v.path)}" tabindex="0" role="button">
        <div class="thumb">
          <div class="ph">${ugly
        ? icon('film') + '<div class="hint">视频</div>'
        : `<div class="big">${esc(nm).slice(-8)}</div><div class="hint">视频</div>`}</div>
          <img data-thumb src="${thumbURL(v.path)}" loading="lazy" decoding="async" alt="">
          <span class="eq" title="正在播放"><svg viewBox="0 0 24 24"><use href="#i-play"/></svg></span>
          <span class="pick"><svg viewBox="0 0 24 24"><use href="#i-check"/></svg></span>
          ${pct ? `<div class="tag">看 ${Math.round(pct)}%</div>` : ''}
          <span class="badge">${esc(badge)}</span>
          ${pct ? `<div class="wbar"><i style="width:${pct.toFixed(1)}%"></i></div>` : ''}
        </div>
        <div class="meta">
          <div class="cname">${esc(nm)}</div>
          <div class="csub">${esc(sub)}</div>
        </div>
      </article>`;
  }

  /* 一张图片卡：点击进灯箱看原图 */
  function icardHTML(v) {
    const nm = stem(v.name || baseName(v.path));
    const ext = ((v.ext || (v.name || '').split('.').pop() || '').replace('.', '') || '图片').toUpperCase();
    const sub = [v.sizeText || '', v.folder && searchQ ? v.folder : ''].filter(Boolean).join(' · ') || ext;
    return `<article class="card" data-kind="img" data-path="${esc(v.path)}" tabindex="0" role="button">
        <div class="thumb">
          <div class="ph">${icon('image')}<div class="hint">图片</div></div>
          <img data-thumb src="${thumbURL(v.path)}" loading="lazy" decoding="async" alt="">
          <span class="kind">${icon('image')}</span>
          <span class="pick"><svg viewBox="0 0 24 24"><use href="#i-check"/></svg></span>
          <span class="badge">${esc(v.sizeText || ext)}</span>
        </div>
        <div class="meta">
          <div class="cname">${esc(nm)}</div>
          <div class="csub">${esc(sub)}</div>
        </div>
      </article>`;
  }

  function renderGrid(d) {
    if (searchQ) return renderSearch();
    const grid = $('#grid');
    const title = d.path ? d.name : '全部内容';
    $('#secTitle').textContent = title;
    const vids = S.filter === 'img' ? [] : (d.videos || []);
    const imgs = S.filter === 'vid' ? [] : (d.images || []);
    const bits = [];
    if (d.dirs.length) bits.push(d.dirs.length + ' 个分类');
    if (vids.length) bits.push(vids.length + ' 个视频');
    if (imgs.length) bits.push(imgs.length + ' 张图片');
    $('#secCount').textContent = bits.join(' · ');

    let html = '';
    d.dirs.forEach((f) => {
      const fp = folderProgress(f.path);
      const pct = fp && fp.d ? Math.min(100, (fp.t / fp.d) * 100) : 0;
      const nv = f.count || 0, ni = f.imgCount || 0;
      let sub;
      if (fp) {
        sub = `继续 ${esc(stem(baseName(fp.path)))}`;
      } else if (S.filter === 'img') {
        sub = ni ? ni + ' 张图片' : '空文件夹';
      } else if (S.filter === 'vid') {
        sub = nv ? nv + ' 个视频' : '空文件夹';
      } else {
        const ps = [];
        if (nv) ps.push(nv + ' 个视频');
        if (ni) ps.push(ni + ' 张图片');
        sub = ps.length ? ps.join(' · ') : '空文件夹';
      }
      if (f.mount) {
        const ps = [];
        if (nv) ps.push(nv + ' 个视频');
        if (ni) ps.push(ni + ' 张图片');
        sub = '外部目录 · ' + (ps.length ? ps.join(' · ') : '空');
      }
      const big = S.filter === 'img' ? ni : (S.filter === 'vid' ? nv : nv + ni);
      const hint = S.filter === 'img' ? (ni ? '张图片' : '待放入图片')
        : (S.filter === 'vid' ? (nv ? '个视频' : '待放入视频')
          : (nv + ni ? '个视频 / 图片' : '待放入内容'));
      html += `<article class="card" data-kind="dir" data-path="${esc(f.path)}" data-count="${nv + ni}" tabindex="0" role="button">
        <div class="thumb">
          <div class="ph">
            ${icon(f.mount ? 'hdd' : 'folder')}
            <div class="big">${big}</div>
            <div class="hint">${hint}</div>
          </div>
          <img data-thumb src="${thumbURL(f.path, true)}" loading="lazy" decoding="async" alt="">
          <span class="kind">${icon(f.mount ? 'hdd' : 'folder')}</span>
          <span class="pick"><svg viewBox="0 0 24 24"><use href="#i-check"/></svg></span>
          ${fp ? `<div class="tag">看过 ${Math.round(pct)}%</div>` : ''}
          ${pct ? `<div class="wbar"><i style="width:${pct.toFixed(1)}%"></i></div>` : ''}
        </div>
        <div class="meta">
          <div class="cname">${esc(f.name)}</div>
          <div class="csub">${sub}</div>
        </div>
      </article>`;
    });
    vids.forEach((v) => { html += vcardHTML(v); });
    imgs.forEach((v) => { html += icardHTML(v); });

    grid.innerHTML = '';
    grid.insertAdjacentHTML('beforeend', html);
    if (S.filter === 'img') {
      setEmpty('这个位置还没有图片', '把 jpg / png / webp 拖进这个文件夹，点右上角刷新即可');
    } else if (S.filter === 'vid') {
      setEmpty('这个位置还没有视频', '把 mp4 拖进这个文件夹，点右上角刷新即可');
    } else {
      setEmpty('这个位置还没有视频或图片', '把 mp4 / jpg / png 拖进这个文件夹，点右上角刷新即可');
    }
    $('#empty').classList.toggle('hidden', !!(d.dirs.length || vids.length || imgs.length));

    bindCards(grid);
    bindImgs(grid);
    syncCols();          // 换目录后更新列数显示
    markCurrent(S.activePath);   // 正在看的视频/图片，列表里保持选中
    paintEditBar();
  }

  /* 搜索结果直接铺在中间列表里 */
  function renderSearch() {
    const grid = $('#grid');
    const items = searchItems.filter((x) => S.filter === 'all'
      || (S.filter === 'vid' ? !isImgItem(x) : isImgItem(x)));
    $('#secTitle').textContent = '搜索：' + searchQ;
    $('#secCount').textContent = items.length + ' 个结果';
    grid.innerHTML = items.map(vcardHTML).join('');
    setEmpty('没有找到匹配的内容', '换个关键词，或者按 Esc 退出搜索');
    $('#empty').classList.toggle('hidden', items.length > 0);
    bindCards(grid);
    bindImgs(grid);
    syncCols();
    markCurrent(S.activePath);
    paintEditBar();
  }

  function bindCards(grid) {
    grid.querySelectorAll('.card').forEach((card) => {
      card.onclick = (e) => {
        if (lpFired) { lpFired = false; return; }        // 刚长按弹过菜单，别再触发点击
        e.preventDefault();
        if (editing) { clickPick(card, e); return; }      // 编辑状态：视频、图片、文件夹都只是多选
        if (winModeActive()) {
          if (e.detail > 1) return;                      // 双击的第二下：保持选中，交给 dblclick 打开
          pickWin(card, e);
          return;
        }
        activateCard(card);
      };
      card.ondblclick = (e) => {
        if (editing || !winModeActive()) return;
        e.preventDefault();
        activateCard(card);
      };
      card.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (winModeActive() && !editing) activateCard(card); else card.click();
        } else if (e.key === ' ') {
          e.preventDefault();
          card.click();
        }
      };
    });
  }

  const coarse = window.matchMedia('(pointer:coarse)').matches;

  /* 把列表里对应的那一项标成选中；播放到下一集时也会跟着跳过来 */
  function markCurrent(path) {
    const grid = $('#grid');
    if (!grid) return;
    const cards = grid.querySelectorAll('.card');
    let hit = null;
    for (let i = 0; i < cards.length; i++) {
      const on = path != null && cards[i].dataset.path === path;
      cards[i].classList.toggle('sel', on);
      if (on) hit = cards[i];
    }
    if (!hit) return;
    const main = $('#main');
    const r = hit.getBoundingClientRect();
    const box = main.getBoundingClientRect();
    if (r.top < box.top + 6 || r.bottom > box.bottom - 6) {
      hit.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
    }
  }

  let lastAct = { p: '', t: 0 };
  function activateCard(card) {
    const p = card.dataset.path;
    const now = Date.now();
    if (p === lastAct.p && now - lastAct.t < 600) return;   // 双击的第二下别再开一遍
    lastAct = { p: p, t: now };
    if (card.dataset.kind === 'dir') {
      openDir(p);
      return;
    }
    if (card.dataset.kind === 'img') {
      openLightboxAt(p);
      return;
    }
    const grid = $('#grid');
    if (grid) grid.querySelectorAll('.card.sel').forEach((c) => c.classList.remove('sel'));
    card.classList.add('sel');
    playPath(p);
  }

  $('#mBack').onclick = () => {
    if (!S.dir) return;
    openDir(S.list && S.list.parent != null ? S.list.parent : '');
  };

  /* ================= 编辑 / 多选 / 删除 ================= */
  let editing = false;
  let lpFired = false;
  const SEL = new Set();
  let selAnchor = '';
  /* 左栏目录树自己的选择集（和中间列表互不干扰） */
  const TSEL = new Set();
  let tselAnchor = '';

  function setEditing(on) {
    editing = !!on;
    document.body.classList.toggle('editing', editing);
    if (!editing) { SEL.clear(); selAnchor = ''; }
    const btn = $('#btnEdit');
    if (btn) {
      btn.querySelector('use').setAttribute('href', editing ? '#i-check' : '#i-edit');
      btn.title = editing ? '完成' : '编辑（多选删除）';
      btn.classList.toggle('on', editing);
    }
    paintEditBar();
  }

  function paintEditBar() {
    const n = SEL.size;
    const c = $('#ebCount');
    if (c) c.textContent = n ? ('已选 ' + n + ' 个')
      : (coarse ? '点选要删的视频 / 图片 / 文件夹' : '点选 · Shift 连选 · Ctrl 加减');
    const del = $('#ebDel');
    if (del) del.disabled = !n;
    const wine = winModeActive() && !editing;
    $$('#grid .card').forEach((el) => {
      el.classList.toggle('sel-edit', editing && SEL.has(el.dataset.path));
      el.classList.toggle('wsel', wine && SEL.has(el.dataset.path));
    });
  }

  function clickPick(card, e) {
    const p = card.dataset.path;
    const cards = $$('#grid .card');
    if (e.shiftKey && selAnchor) {
      const a = cards.findIndex((c) => c.dataset.path === selAnchor);
      const b = cards.findIndex((c) => c.dataset.path === p);
      if (a >= 0 && b >= 0) {
        const from = Math.min(a, b), to = Math.max(a, b);
        for (let i = from; i <= to; i++) SEL.add(cards[i].dataset.path);
        paintEditBar();
        return;
      }
    }
    // 编辑模式：点一个加一个，再点同一个取消；不再清掉之前的选择。
    // 移动端没有 Ctrl/Shift，必须靠这个行为才能连续多选。
    if (SEL.has(p)) SEL.delete(p); else SEL.add(p);
    selAnchor = p;
    paintEditBar();
  }

  /* Windows 操作模式：单击选中，Shift 连选，Ctrl 加减选 */
  function pickWin(card, e) {
    clearTreeSel();
    const p = card.dataset.path;
    const cards = $$('#grid .card');
    if (e.shiftKey && selAnchor) {
      const a = cards.findIndex((c) => c.dataset.path === selAnchor);
      const b = cards.findIndex((c) => c.dataset.path === p);
      if (a >= 0 && b >= 0) {
        if (!(e.ctrlKey || e.metaKey)) SEL.clear();
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) SEL.add(cards[i].dataset.path);
        paintEditBar();
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) {
      if (SEL.has(p)) SEL.delete(p); else SEL.add(p);
      selAnchor = p;
    } else if (SEL.size === 1 && SEL.has(p)) {
      // 已经只选中它：保持选中，等双击打开
    } else {
      SEL.clear();
      SEL.add(p);
      selAnchor = p;
    }
    paintEditBar();
  }

  function selectAllCards() {
    if (!editing) clearTreeSel();
    SEL.clear();
    $$('#grid .card').forEach((c) => SEL.add(c.dataset.path));
    paintEditBar();
  }

  /* 顶部编辑按钮 */
  $('#btnEdit').onclick = () => setEditing(!editing);

  /* 删除确认 */
  let cfPaths = [];
  function cardInfo(p, map) {
    const c = map.get(p);
    const dir = !!(c && c.dataset.kind === 'dir');
    const kind = c && c.dataset.kind ? c.dataset.kind : 'vid';
    let name;
    if (!p) name = (S.cfg && S.cfg.rootName) || '站点根目录';
    else if (/^@[^/]+$/.test(p)) {
      const mid = p.slice(1);
      const m = ((S.cfg && S.cfg.mounts) || []).find((x) => x.id === mid);
      name = m ? m.name : p;
    } else name = dir ? baseName(p) : stem(baseName(p));
    return {
      dir,
      kind,
      count: c ? (parseInt(c.dataset.count || '0', 10) || 0) : 0,
      name,
    };
  }

  function askDelete(paths) {
    cfPaths = paths.slice();
    if (!cfPaths.length) return;
    // 父目录和里面的子项同时选中时，只保留父目录：子项会跟着父目录一起删掉
    const kept = [];
    cfPaths.slice().sort((a, b) => a.length - b.length).forEach((p) => {
      const inside = kept.some((q) => q && (p === q || p.startsWith(q + '/')));
      if (!inside) kept.push(p);
    });
    cfPaths = kept;
    const map = new Map();
    $$('#grid .card').forEach((c) => map.set(c.dataset.path, c));
    $$('#tree .tnode').forEach((n) => { if (!map.has(n.dataset.path)) map.set(n.dataset.path, n); });
    let nVid = 0, nImg = 0, nDir = 0, nInside = 0;
    cfPaths.forEach((p) => {
      const it = cardInfo(p, map);
      if (it.dir) { nDir++; nInside += it.count; }
      else if (it.kind === 'img') { nImg++; }
      else { nVid++; }
    });
    let head;
    if (cfPaths.length === 1) {
      const it = cardInfo(cfPaths[0], map);
      head = it.dir
        ? `确定删除文件夹《${esc(it.name)}》吗？`
        : `确定删除${it.kind === 'img' ? '图片' : '视频'}《${esc(it.name)}》吗？`;
    } else {
      const bits = [];
      if (nVid) bits.push(nVid + ' 个视频');
      if (nImg) bits.push(nImg + ' 张图片');
      if (nDir) bits.push(nDir + ' 个文件夹');
      head = `确定删除选中的 ${bits.join(' + ')}吗？`;
    }
    if (nDir) {
      head += `<div class="cf-warn">文件夹会整个删掉，里面的 ${nInside} 个视频/图片一起消失</div>`;
    }
    $('#cfText').innerHTML = head;
    $('#confirmSheet').classList.add('open');
  }
  function closeConfirm() { $('#confirmSheet').classList.remove('open'); }
  $('#cfClose').onclick = closeConfirm;
  $('#cfCancel').onclick = closeConfirm;
  $('#confirmSheet').addEventListener('click', (e) => {
    if (e.target.id === 'confirmSheet') closeConfirm();
  });

  $('#ebDel').onclick = () => askDelete(Array.from(SEL));

  let deleting = false;
  $('#cfOk').onclick = async () => {
    const paths = cfPaths.slice();
    if (!paths.length || deleting) return;
    deleting = true;
    closeConfirm();
    toast(paths.length > 1 ? `正在删除 ${paths.length} 个…` : '正在删除…', 2000);
    let d = null;
    try {
      d = await api('/api/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: paths }),
      });
    } catch (e) {
      deleting = false;
      toast('删除失败：' + (e.message || '网络错误'), 3200);
      return;
    }
    deleting = false;
    const gone = (d && d.removed) || [];
    const bad = (d && d.failed) || [];
    const dirs = (d && d.folders) || [];
    if (gone.length) dropCards(gone, dirs);
    if (gone.length) {
      const fileVids = gone.filter((p) => !/\.(jpg|jpeg|jfif|png|webp|gif|bmp|avif|svg|tif|tiff)$/i.test(p)).length;
      const fileImgs = gone.length - fileVids;
      let msg;
      if (dirs.length) {
        const dv = dirs.reduce((s, x) => s + (x.videos || 0), 0);
        const di = dirs.reduce((s, x) => s + (x.images || 0), 0);
        msg = `已删除 ${dirs.length} 个文件夹（共 ${dv} 个视频 · ${di} 张图片）`;
      } else {
        const bits = [];
        if (fileVids) bits.push(fileVids + ' 个视频');
        if (fileImgs) bits.push(fileImgs + ' 张图片');
        msg = `已删除 ${bits.join(' · ')}`;
      }
      if (bad.length) msg += `，${bad.length} 个失败`;
      toast(msg, 2800);
    } else {
      toast('没删掉：' + (bad[0] && bad[0].why ? bad[0].why : '未知原因'), 3800);
    }
  };

  /* 从列表和左栏树里把删掉的项摘掉，不动滚动位置 */
  function dropCards(paths, dirs) {
    const set = new Set(paths);
    $$('#grid .card').forEach((c) => { if (set.has(c.dataset.path)) c.remove(); });
    const gone = (p) => {
      if (p == null) return false;
      for (const x of set) { if (p === x || p.startsWith(x + '/')) return true; }
      return false;
    };
    // 左栏树：先记下各目录带走的媒体数，删掉对应行，再把上级的计数减掉
    const weight = new Map(paths.map((p) => [p, 1]));
    (dirs || []).forEach((d) => {
      if (d && d.path) weight.set(d.path, (d.videos || 0) + (d.images || 0));
    });
    Array.from(set).forEach((p) => removeTreePath(p));
    bumpTreeCounts(weight);
    Array.from(TSEL).forEach((p) => { if (gone(p)) TSEL.delete(p); });
    paintTreeSel();
    if (S.list) {
      if (S.list.videos) S.list.videos = S.list.videos.filter((v) => !set.has(v.path));
      if (S.list.images) S.list.images = S.list.images.filter((v) => !set.has(v.path));
      if (S.list.dirs) S.list.dirs = S.list.dirs.filter((f) => !set.has(f.path));
    }
    if (searchItems && searchItems.length) searchItems = searchItems.filter((v) => !gone(v.path));
    SEL.clear();
    paintEditBar();
    updateCount();
    if (S.current && gone(S.current.path)) closePlayer();
    if (LB.items && LB.items.some((x) => gone(x.path))) {
      LB.items = LB.items.filter((x) => !gone(x.path));
      if (!LB.items.length) closeLightbox();
      else if (LB.i >= LB.items.length) lbShow(LB.items.length - 1);
      else lbShow(LB.i, true);
    }
    if (searchQ) { $('#secCount').textContent = searchItems.length + ' 个结果'; }
    // 正在看的目录被删了：退到最近一个还存在的上级
    if (S.dir) {
      const safe = safeDirAfterDelete(S.dir, set);
      if (safe !== S.dir) openDir(safe, { keep: true });
    }
  }

  function updateCount() {
    if (searchQ) { $('#secCount').textContent = searchItems.length + ' 个结果'; return; }
    if (!S.list) return;
    const bits = [];
    const nv = S.filter === 'img' ? 0 : ((S.list.videos && S.list.videos.length) || 0);
    const ni = S.filter === 'vid' ? 0 : ((S.list.images && S.list.images.length) || 0);
    if (S.list.dirs && S.list.dirs.length) bits.push(S.list.dirs.length + ' 个分类');
    if (nv) bits.push(nv + ' 个视频');
    if (ni) bits.push(ni + ' 张图片');
    $('#secCount').textContent = bits.join(' · ');
  }

  /* ---------- 右键 / 长按菜单 ---------- */
  const menu = $('#cmenu');
  function closeMenu() { menu.hidden = true; menu.innerHTML = ''; }
  function openMenu(x, y, items) {
    menu.innerHTML = items.map((i) => (i.sep
      ? '<div class="sep"></div>'
      : `<button data-act="${i.act}"${i.cls ? ` class="${i.cls}"` : ''}${i.dis ? ' disabled' : ''}>${i.label}</button>`)).join('');
    menu.hidden = false;
    const r = menu.getBoundingClientRect();
    const px = Math.max(8, Math.min(x, window.innerWidth - r.width - 8));
    const py = Math.max(8, Math.min(y, window.innerHeight - r.height - 8));
    menu.style.left = px + 'px';
    menu.style.top = py + 'px';
    menu.querySelectorAll('button').forEach((b) => {
      b.onclick = () => {
        const act = b.dataset.act;
        closeMenu();
        onMenuAct(act);
      };
    });
  }
  let menuCtx = null;
  let menuTree = null;
  function onMenuAct(act) {
    if (act === 'play') { if (menuCtx) activateCard(menuCtx); return; }
    if (act === 'topen') { if (menuTree) openDir(menuTree.dataset.path); return; }
    if (act === 'tdel') {
      const ctx = menuTree;
      if (TSEL.size > 1 && ctx && TSEL.has(ctx.dataset.path)) askDelete(Array.from(TSEL));
      else if (ctx) askDelete([ctx.dataset.path]);
      return;
    }
    if (act === 'tnone') { clearTreeSel(); return; }
    if (act === 'del') {
      const ctx = menuCtx;
      if (SEL.size > 1 && ctx && SEL.has(ctx.dataset.path)) askDelete(Array.from(SEL));
      else if (ctx) askDelete([ctx.dataset.path]);
      return;
    }
    if (act === 'all') { if (!editing && !winModeActive()) setEditing(true); selectAllCards(); return; }
    if (act === 'none') { SEL.clear(); paintEditBar(); return; }
    if (act === 'edit') { setEditing(true); if (menuCtx) { SEL.clear(); SEL.add(menuCtx.dataset.path); selAnchor = menuCtx.dataset.path; paintEditBar(); } return; }
  }

  function menuForCard(card, x, y) {
    menuCtx = card;
    menuTree = null;
    clearTreeSel();
    const isDir = card.dataset.kind === 'dir';
    const wine = winModeActive() && !editing;
    if (wine && !SEL.has(card.dataset.path)) {      // 像 Windows：右键先选中这一项
      SEL.clear();
      SEL.add(card.dataset.path);
      selAnchor = card.dataset.path;
      paintEditBar();
    }
    const picked = SEL.has(card.dataset.path);
    const n = SEL.size;
    const items = [];
    if (!editing) items.push({ act: 'play', label: isDir ? '打开' : '播放' });
    if (picked && n > 1) items.push({ act: 'del', label: `删除选中的 ${n} 项`, cls: 'danger' });
    else items.push({ act: 'del', label: isDir ? '删除文件夹' : '删除', cls: 'danger' });
    if (!editing) items.push({ sep: 1 });
    if (editing) {
      if (n) items.push({ act: 'none', label: '取消选择' });
      items.push({ act: 'all', label: '全选' });
    } else if (wine) {
      if (n) items.push({ act: 'none', label: '取消选择' });
      items.push({ act: 'all', label: '全选' });
    } else {
      items.push({ act: 'edit', label: '多选删除' });
    }
    openMenu(x, y, items);
  }

  $('#grid').addEventListener('contextmenu', (e) => {
    const card = e.target.closest('.card');
    if (!card) return;
    e.preventDefault();
    menuForCard(card, e.clientX, e.clientY);
  });

  /* 左栏目录树：右键菜单。根目录和挂载根只读，不能整个删 */
  function isTreeProtected(p) {
    return !p || /^@[^/]+$/.test(p);
  }

  function menuForTree(row, x, y) {
    const p = row.dataset.path;
    if (SEL.size) { SEL.clear(); selAnchor = ''; paintEditBar(); }
    // 右键点在没选中的节点上：先把它单选，让菜单动作和看到的选中状态一致
    if (!TSEL.has(p)) {
      clearTreeSel();
      if (!isTreeProtected(p)) { TSEL.add(p); tselAnchor = p; }
      paintTreeSel();
    }
    menuTree = row;
    menuCtx = null;
    const items = [{ act: 'topen', label: '打开' }];
    items.push({ sep: 1 });
    if (isTreeProtected(p)) {
      items.push({ act: 'noop', label: p ? '外部目录不能整个删掉' : '站点根目录不能删掉', dis: 1 });
    } else if (TSEL.size > 1 && TSEL.has(p)) {
      items.push({ act: 'tdel', label: `删除选中的 ${TSEL.size} 项`, cls: 'danger' });
    } else {
      items.push({ act: 'tdel', label: '删除文件夹', cls: 'danger' });
    }
    if (TSEL.size) items.push({ act: 'tnone', label: '取消选择' });
    openMenu(x, y, items);
  }

  $('#tree').addEventListener('contextmenu', (e) => {
    const row = e.target.closest('.tnode');
    if (!row) return;
    e.preventDefault();
    menuForTree(row, e.clientX, e.clientY);
  });

  // 触屏没有右键：长按 550ms 弹同一个菜单
  let lpTimer = 0, lpX = 0, lpY = 0, lpCard = null;
  const gridEl = $('#grid');
  gridEl.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    const card = e.target.closest('.card');
    if (!card) return;
    lpCard = card; lpX = e.clientX; lpY = e.clientY; lpFired = false;
    clearTimeout(lpTimer);
    lpTimer = setTimeout(() => {
      lpFired = true;
      setTimeout(() => { lpFired = false; }, 800);   // 长按后可能不来 click，别把下一次点击吃掉
      if (navigator.vibrate) { try { navigator.vibrate(12); } catch (err) { /* ignore */ } }
      menuForCard(lpCard, lpX, lpY);
    }, 550);
  });
  gridEl.addEventListener('pointermove', (e) => {
    if (!lpCard) return;
    if (Math.abs(e.clientX - lpX) > 10 || Math.abs(e.clientY - lpY) > 10) {
      clearTimeout(lpTimer); lpCard = null;
    }
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((k) => {
    gridEl.addEventListener(k, () => { clearTimeout(lpTimer); lpCard = null; });
  });

  document.addEventListener('click', (e) => {
    if (!menu.hidden && !menu.contains(e.target)) closeMenu();
  });
  window.addEventListener('scroll', () => { if (!menu.hidden) closeMenu(); }, true);
  window.addEventListener('resize', () => { if (!menu.hidden) closeMenu(); });

  /* 键盘：Ctrl+A 全选，Esc 退出编辑 / 关搜索 */
  document.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea';
    if (e.key === 'Escape') {
      if (!menu.hidden) { closeMenu(); return; }
      if ($('#confirmSheet').classList.contains('open')) { closeConfirm(); return; }
      if (document.body.classList.contains('searching')) { exitSearch(); return; }
      if (TSEL.size) { clearTreeSel(); return; }
      if (!editing && SEL.size) { SEL.clear(); selAnchor = ''; paintEditBar(); return; }
      if (editing) { setEditing(false); return; }
      return;
    }
    if (typing) return;
    if (!editing) {
      if ((e.key === 'Delete' || e.key === 'Backspace') && (SEL.size || TSEL.size)) {
        e.preventDefault();
        askDelete(SEL.size ? Array.from(SEL) : Array.from(TSEL));
        return;
      }
      if (winModeActive() && (e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
        e.preventDefault();
        selectAllCards();
        return;
      }
      if (winModeActive() && e.key === 'Enter' && SEL.size === 1) {
        const p = Array.from(SEL)[0];
        const card = $$('#grid .card').find((c) => c.dataset.path === p);
        if (card) { e.preventDefault(); activateCard(card); }
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
      e.preventDefault();
      selectAllCards();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      askDelete(Array.from(SEL));
    }
  });

  /* ================= 图片灯箱 =================
     桌面：滚轮缩放、拖拽平移、双击放大、←/→ 切换、Esc 关闭
     手机：双指缩放、双击放大、左右滑动切换、下拉关闭 */
  const LB = {
    items: [], i: 0, on: false,
    scale: 1, tx: 0, ty: 0,
    ptrs: new Map(), mode: '', start: { x: 0, y: 0, tx: 0, ty: 0 },
    pinch: { d: 0, scale: 1 }, moved: false,
    lastTap: 0, lastX: 0, lastY: 0,
    hintTimer: 0,
    ghostDir: 0, ghostTarget: -1, animating: false,
    settleToken: 0, doneTimer: 0,
    wasStage: false, videoWasPlaying: false,
    fs: false,
  };
  const lbStage = $('#lbStage');
  const lbImg = $('#lbImg');
  const lbImg2 = $('#lbImg2');
  const lbRoot = $('#lightbox');
  // 图片不再用全屏灯箱：放进右侧播放器里，和视频共用同一个 stage。
  // 桌面端是右侧一栏，手机端是向上滑出的全屏，打开/关闭方式与视频一致。
  $('#player').appendChild(lbRoot);
  lbRoot.setAttribute('inert', '');
  lbRoot.setAttribute('aria-hidden', 'true');

  function lbPaintFullIcon() {
    const b = $('#lbFull');
    if (!b) return;
    const use = b.querySelector('use');
    if (use) use.setAttribute('href', LB.fs ? '#i-compress' : '#i-expand');
    b.title = LB.fs ? '退出全屏' : '全屏显示';
  }

  function enterImageFullscreen() {
    if (!LB.on || LB.fs) return;
    LB.fs = true;
    document.body.appendChild(lbRoot);       // 先挂到 body，避免被播放器的 transform 限制在右侧栏里
    lbRoot.classList.add('lb-fs');
    document.body.classList.add('img-fs');
    lbPaintFullIcon();
    requestAnimationFrame(() => { lbPaint(); });
  }

  function exitImageFullscreen() {
    if (!LB.fs) return;
    LB.fs = false;
    document.body.classList.remove('img-fs');
    lbRoot.classList.remove('lb-fs');
    const pl = $('#player');
    if (pl && lbRoot.parentElement !== pl) pl.appendChild(lbRoot);
    lbPaintFullIcon();
    requestAnimationFrame(() => { lbPaint(); });
  }

  function toggleImageFullscreen() {
    if (LB.fs) exitImageFullscreen();
    else enterImageFullscreen();
  }

  function lbImageItems() {
    if (searchQ) return searchItems.filter(isImgItem);
    if (S.list) return (S.list.images || []).slice();
    return [];
  }

  function openLightboxAt(path) {
    let items = lbImageItems();
    if (!items.some((x) => x.path === path)) {
      items = [{ path: path, name: baseName(path), sizeText: '' }].concat(items);
    }
    const i = items.findIndex((x) => x.path === path);
    lbOpen(items, i < 0 ? 0 : i);
  }

  function lbOpen(items, i) {
    if (!items || !items.length) return;
    if (LB.fs) exitImageFullscreen();
    LB.items = items.slice();
    LB.wasStage = document.body.classList.contains('is-playing')
      && !document.body.classList.contains('img-open');
    LB.videoWasPlaying = !!(S.current && V && !V.paused);
    if (LB.videoWasPlaying) V.pause();
    LB.on = true;
    document.body.classList.add('lb-open', 'is-playing', 'img-open');
    $('#app').classList.add('is-playing');
    $('#stageEmpty').classList.add('hidden');
    setPanel(true);
    player.style.transition = '';
    player.style.transform = '';
    player.style.opacity = '';
    const pl = $('#player');
    if (pl && lbRoot.parentElement !== pl) pl.appendChild(lbRoot);
    lbRoot.classList.add('on');
    lbRoot.removeAttribute('inert');
    lbRoot.setAttribute('aria-hidden', 'false');
    const first = LB.items[Math.max(0, Math.min(items.length - 1, i))];
    S.activePath = first ? first.path : '';
    if (first) setMediaUrl(first.path, dirForMedia(first.path));
    lbPaintFullIcon();
    lbShow(i);
    clearTimeout(LB.hintTimer);
    const hint = $('#lbHint');
    hint.classList.add('show');
    LB.hintTimer = setTimeout(() => hint.classList.remove('show'), 2600);
  }

  function closeLightbox(opt = {}) {
    if (!LB.on) return;
    if (LB.fs) exitImageFullscreen();
    const closeStage = !!opt.closeStage;
    const backToVideo = !closeStage && LB.wasStage && !!S.current;
    const resume = LB.videoWasPlaying;
    LB.on = false;
    document.body.classList.remove('lb-open', 'img-open');
    lbRoot.classList.remove('on');
    lbRoot.setAttribute('inert', '');
    lbRoot.setAttribute('aria-hidden', 'true');
    LB.ptrs.clear();
    LB.mode = '';
    lbCancelSettle();
    lbHideGhost();
    if (backToVideo) {
      S.activePath = S.current.path;
      markCurrent(S.activePath);
      setMediaUrl(S.current.path, dirForMedia(S.current.path));
      if (resume) V.play().catch(() => { });
    } else {
      document.body.classList.remove('is-playing');
      $('#app').classList.remove('is-playing');
      setPanel(true);
      $('#stageEmpty').classList.remove('hidden');
      S.activePath = '';
      markCurrent('');
      setMediaUrl('', S.dir);
    }
    LB.wasStage = false;
    LB.videoWasPlaying = false;
    setTimeout(() => {
      if (!LB.on) {
        lbImg.removeAttribute('src');
        lbImg2.removeAttribute('src');
      }
    }, 240);
  }

  function closeImagePanel() {
    if (!LB.on) return;
    const hadVideo = !!S.current;
    closeLightbox({ closeStage: true });
    if (hadVideo) closePlayer();       // 图片是从视频上打开的，也把右侧窗口一起关掉
  }

  function lbHideGhost() {
    LB.ghostDir = 0;
    LB.ghostTarget = -1;
    if (!lbImg2) return;
    lbImg2.getAnimations().forEach((a) => { try { a.cancel(); } catch (e) { /* ignore */ } });
    lbImg2.style.transition = 'none';
    lbImg2.style.opacity = '0';
    lbImg2.style.transform = 'translate3d(0,0,0)';
  }

  // 每次切换都用 token 标记归属，旧的 onload / 900ms 兜底一旦过期必须失效。
  // 之前只判断 LB.animating，上一张的延时回调会误伤正在切换的下一张，出现黑屏。
  function lbCancelSettle() {
    LB.settleToken++;
    if (LB.doneTimer) {
      clearTimeout(LB.doneTimer);
      LB.doneTimer = 0;
    }
    LB.animating = false;
  }

  function lbX(v) {
    if (!v || v === 'none') return 0;
    const m3 = v.match(/matrix3d\(([^)]+)\)/);
    if (m3) return parseFloat(m3[1].split(',')[12]) || 0;
    const m = v.match(/matrix\(([^)]+)\)/);
    return m ? (parseFloat(m[1].split(',')[4]) || 0) : 0;
  }

  function lbReset() {
    if (LB.animating) lbCancelSettle();
    LB.scale = 1;
    LB.tx = 0;
    LB.ty = 0;
    lbHideGhost();
    if (lbImg) {
      lbImg.getAnimations().forEach((a) => { try { a.cancel(); } catch (e) { /* ignore */ } });
      lbImg.style.transition = 'none';
      lbImg.style.transform = 'translate3d(0,0,0) scale(1)';
      lbImg.style.opacity = '1';
    }
    const z = $('#lbZoom');
    if (z) z.textContent = '100%';
  }

  function lbClamp() {
    const maxX = Math.max(0, (LB.scale - 1) * lbStage.clientWidth / 2);
    const maxY = Math.max(0, (LB.scale - 1) * lbStage.clientHeight / 2);
    LB.tx = Math.max(-maxX, Math.min(maxX, LB.tx));
    LB.ty = Math.max(-maxY, Math.min(maxY, LB.ty));
  }

  function lbPaint(extraX = 0, extraY = 0) {
    if (!lbImg) return;
    lbImg.style.transform = `translate3d(${LB.tx + extraX}px,${LB.ty + extraY}px,0) scale(${LB.scale})`;
    const z = $('#lbZoom');
    if (z) z.textContent = Math.round(LB.scale * 100) + '%';
  }

  function lbUpdateMeta() {
    const n = LB.items.length;
    const it = LB.items[LB.i];
    if (!it) return;
    const nm = stem(it.name || baseName(it.path));
    $('#lbName').textContent = nm;
    const ext = ((it.ext || (it.name || '').split('.').pop() || '')).replace('.', '').toUpperCase();
    $('#lbMeta').textContent = [it.folder, it.sizeText, ext].filter(Boolean).join(' · ');
    const src = imgURL(it.path);
    $('#lbCount').textContent = (LB.i + 1) + ' / ' + n;
    lbPaintFullIcon();
    const dl = $('#lbDown');
    dl.href = src;
    dl.setAttribute('download', it.name || baseName(it.path));
    $('#lbPrev').style.visibility = n > 1 ? 'visible' : 'hidden';
    $('#lbNext').style.visibility = n > 1 ? 'visible' : 'hidden';

    // 刷新地址、列表选中和滚动位置都跟着当前图片走：
    // 左右滑到下一张，中间列表也会自动定位到下一张。
    if (LB.on) {
      S.activePath = it.path;
      markCurrent(it.path);
      setMediaUrl(it.path, dirForMedia(it.path));
    }

    // 预取相邻两张，滑动时不用等
    [LB.i - 1, LB.i + 1].forEach((k) => {
      const j = ((k % n) + n) % n;
      if (n < 2 || j === LB.i) return;
      const pre = new Image();
      pre.src = imgURL(LB.items[j].path);
    });
  }

  function lbShow(i) {
    const n = LB.items.length;
    if (!n) return;
    LB.i = ((i % n) + n) % n;
    const idx = LB.i;
    lbCancelSettle();
    lbReset();
    const it = LB.items[LB.i];
    const img = lbImg;
    $('#lbErr').classList.remove('on');
    img.style.transition = 'opacity .18s';
    img.style.opacity = '0';
    const onload = () => {
      if (LB.i !== idx) return;
      img.style.opacity = '1';
    };
    img.onload = onload;
    img.onerror = () => {
      if (LB.i !== idx) return;
      img.style.opacity = '1';
      $('#lbErr').classList.add('on');
    };
    img.src = imgURL(it.path);
    if (img.complete && img.naturalWidth) onload();
    lbUpdateMeta();
  }

  function lbPrepareGhost(dir) {
    const n = LB.items.length;
    if (n < 2) return false;
    const target = ((LB.i + dir) % n + n) % n;
    const w = lbStage.clientWidth || 1;
    LB.ghostDir = dir;
    LB.ghostTarget = target;
    lbImg2.style.transition = 'none';
    lbImg2.style.opacity = '1';
    lbImg2.style.transform = `translate3d(${dir > 0 ? w : -w}px,0,0)`;
    const src = imgURL(LB.items[target].path);
    if (lbImg2.getAttribute('src') !== src) lbImg2.src = src;
    return true;
  }

  function lbDragPaint(dx) {
    const dir = dx < 0 ? 1 : -1;
    if (LB.ghostDir !== dir || LB.ghostTarget < 0) lbPrepareGhost(dir);
    const w = lbStage.clientWidth || 1;
    lbImg.style.transition = 'none';
    lbImg.style.transform = `translate3d(${dx}px,0,0)`;
    lbImg2.style.transition = 'none';
    lbImg2.style.transform = `translate3d(${dx + (dir > 0 ? w : -w)}px,0,0)`;
    lbImg2.style.opacity = '1';
  }

  function lbSettle(dir, commit) {
    if (LB.animating) return;
    if (LB.doneTimer) {
      clearTimeout(LB.doneTimer);
      LB.doneTimer = 0;
    }
    const token = ++LB.settleToken;
    LB.animating = true;
    const target = LB.ghostTarget;
    const w = lbStage.clientWidth || 1;
    const out = dir > 0 ? -w : w;
    const ghostHome = 0;
    const ghostOut = dir > 0 ? w : -w;
    const fromA = lbX(getComputedStyle(lbImg).transform);
    const fromB = lbX(getComputedStyle(lbImg2).transform);
    const toA = commit ? out : 0;
    const toB = commit ? ghostHome : ghostOut;
    const opts = { duration: 360, easing: 'cubic-bezier(.22,.9,.28,1)', fill: 'both' };

    // 用 Web Animations 而不是 CSS transition：
    // 系统开了“减少动态效果”时，CSS 过渡会被全局禁用，这里仍然能保持跟手滑动。
    lbImg.style.transition = 'none';
    lbImg2.style.transition = 'none';
    lbImg.style.transform = `translate3d(${toA}px,0,0)`;
    lbImg2.style.transform = `translate3d(${toB}px,0,0)`;
    const animA = lbImg.animate([
      { transform: `translate3d(${fromA}px,0,0)` },
      { transform: `translate3d(${toA}px,0,0)` },
    ], opts);
    const animB = lbImg2.animate([
      { transform: `translate3d(${fromB}px,0,0)` },
      { transform: `translate3d(${toB}px,0,0)` },
    ], opts);

    const finish = () => {
      if (token !== LB.settleToken) return;
      try { animA.cancel(); animB.cancel(); } catch (e) { /* ignore */ }
      if (commit && target >= 0) {
        // 第二层已经停在正中间了，等原图解码完再把它“交班”给第一层。
        // done 和 900ms 兜底都要带 token：上一张的延时回调绝不能关掉下一张。
        let settled = false;
        let started = Date.now();

        const done = () => {
          if (settled || !LB.animating || token !== LB.settleToken) return;
          if (!lbImg.complete || !lbImg.naturalWidth) return;
          settled = true;
          if (LB.doneTimer) {
            clearTimeout(LB.doneTimer);
            LB.doneTimer = 0;
          }
          LB.i = target;
          lbImg.style.transition = 'none';
          lbImg.style.transform = 'translate3d(0,0,0)';
          lbImg.style.opacity = '1';
          lbHideGhost();
          lbUpdateMeta();
          lbImg.style.transition = '';
          lbImg.style.transform = 'translate3d(0,0,0) scale(1)';
          lbImg.style.opacity = '1';
          LB.animating = false;
        };

        const fail = () => {
          if (settled || token !== LB.settleToken) return;
          settled = true;
          if (LB.doneTimer) {
            clearTimeout(LB.doneTimer);
            LB.doneTimer = 0;
          }
          LB.i = target;
          lbImg.style.transition = 'none';
          lbImg.style.transform = 'translate3d(0,0,0)';
          lbImg.style.opacity = '1';
          lbHideGhost();
          lbUpdateMeta();
          $('#lbErr').classList.add('on');
          LB.animating = false;
        };

        const recheck = () => {
          if (settled || token !== LB.settleToken) return;
          if (lbImg.complete && lbImg.naturalWidth) { done(); return; }
          if (lbImg.complete) { fail(); return; }
          if (Date.now() - started < 8000) {
            LB.doneTimer = setTimeout(recheck, 500);
          } else {
            fail();
          }
        };

        lbImg.onload = done;
        lbImg.onerror = fail;
        lbImg.style.transition = 'none';
        lbImg.style.transform = `translate3d(${out}px,0,0)`;
        lbImg.style.opacity = '0';
        if (lbImg2.src) lbImg.src = lbImg2.src;
        if (lbImg.complete && lbImg.naturalWidth) done();
        else LB.doneTimer = setTimeout(recheck, 900);
        return;
      }
      lbHideGhost();
      lbImg.style.transition = '';
      lbImg.style.transform = 'translate3d(0,0,0) scale(1)';
      lbImg.style.opacity = '1';
      LB.animating = false;
    };
    Promise.all([animA.finished, animB.finished]).then(finish).catch(finish);
  }

  function lbSlide(dir) {
    const n = LB.items.length;
    if (LB.animating || n < 2) return;
    if (LB.scale > 1.01) lbReset();
    if (!lbPrepareGhost(dir)) return;
    const w = lbStage.clientWidth || 1;
    lbImg.style.transition = 'none';
    lbImg.style.transform = 'translate3d(0,0,0)';
    lbImg2.style.transition = 'none';
    lbImg2.style.transform = `translate3d(${dir > 0 ? w : -w}px,0,0)`;
    void lbStage.offsetWidth;
    lbSettle(dir, true);
  }

  function lbNext() { lbSlide(1); }
  function lbPrev() { lbSlide(-1); }

  function lbZoomAt(scale, clientX, clientY) {
    const ns = Math.max(1, Math.min(6, scale));
    if (Math.abs(ns - LB.scale) < 0.0001) return;
    const r = lbStage.getBoundingClientRect();
    const cx = (clientX == null ? r.left + r.width / 2 : clientX) - (r.left + r.width / 2);
    const cy = (clientY == null ? r.top + r.height / 2 : clientY) - (r.top + r.height / 2);
    const px = (cx - LB.tx) / LB.scale;
    const py = (cy - LB.ty) / LB.scale;
    LB.scale = ns;
    LB.tx = cx - px * ns;
    LB.ty = cy - py * ns;
    lbClamp();
    lbPaint();
  }

  function lbToggleZoom(clientX, clientY) {
    if (LB.scale > 1.05) lbReset();
    else lbZoomAt(2.5, clientX, clientY);
  }

  $('#lbClose').onclick = closeImagePanel;
  $('#lbFull').onclick = (e) => { e.stopPropagation(); toggleImageFullscreen(); };
  $('#lbPrev').onclick = (e) => { e.stopPropagation(); lbPrev(); };
  $('#lbNext').onclick = (e) => { e.stopPropagation(); lbNext(); };
  $('#lbZoomIn').onclick = (e) => { e.stopPropagation(); lbZoomAt(LB.scale * 1.4); };
  $('#lbZoomOut').onclick = (e) => { e.stopPropagation(); lbZoomAt(LB.scale / 1.4); };
  $('#lightbox').addEventListener('click', (e) => {
    if (LB.moved) { LB.moved = false; return; }   // 刚滑完/拖完，不把这一下当成点空白关闭
    if (e.target.id === 'lightbox' || e.target === lbStage) {
      if (LB.fs) { exitImageFullscreen(); return; }
      closeLightbox();
    }
  });

  lbStage.addEventListener('dblclick', (e) => {
    if (TOUCH_UI) return;                 // 触屏的双击由 pointerup 里自己识别，避免放大又还原
    e.preventDefault();
    lbToggleZoom(e.clientX, e.clientY);
  });
  lbStage.addEventListener('wheel', (e) => {
    if (!LB.on) return;
    e.preventDefault();
    const f = Math.exp(-e.deltaY * 0.0016);
    lbZoomAt(LB.scale * f, e.clientX, e.clientY);
  }, { passive: false });

  lbStage.addEventListener('pointerdown', (e) => {
    if (!LB.on || LB.animating || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    try { lbStage.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    lbHideGhost();
    LB.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (LB.ptrs.size === 2) {
      const [a, b] = Array.from(LB.ptrs.values());
      LB.pinch.d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      LB.pinch.scale = LB.scale;
      LB.mode = 'pinch';
      LB.moved = true;
    } else if (LB.ptrs.size === 1) {
      LB.start = { x: e.clientX, y: e.clientY, tx: LB.tx, ty: LB.ty };
      LB.mode = LB.scale > 1.01 ? 'pan' : 'swipe';
      LB.moved = false;
      lbStage.classList.add('grabbing');
    }
  });

  lbStage.addEventListener('pointermove', (e) => {
    const p = LB.ptrs.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    const vals = Array.from(LB.ptrs.values());
    if (vals.length >= 2) {
      const [a, b] = vals;
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const ns = Math.max(1, Math.min(6, LB.pinch.scale * d / LB.pinch.d));
      const r = lbStage.getBoundingClientRect();
      const cx = (a.x + b.x) / 2 - (r.left + r.width / 2);
      const cy = (a.y + b.y) / 2 - (r.top + r.height / 2);
      const ratio = ns / LB.scale;
      LB.tx = cx - (cx - LB.tx) * ratio;
      LB.ty = cy - (cy - LB.ty) * ratio;
      LB.scale = ns;
      lbClamp();
      lbPaint();
      LB.moved = true;
      return;
    }
    if (LB.mode === 'pan') {
      LB.tx = LB.start.tx + (e.clientX - LB.start.x);
      LB.ty = LB.start.ty + (e.clientY - LB.start.y);
      lbClamp();
      lbPaint();
      LB.moved = true;
      return;
    }
    if (LB.mode === 'swipe') {
      const dx = e.clientX - LB.start.x;
      const dy = e.clientY - LB.start.y;
      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) LB.moved = true;
      if (Math.abs(dx) > Math.abs(dy)) {
        if (Math.abs(dx) > 3) lbDragPaint(dx);
      } else {
        if (LB.ghostTarget >= 0) lbHideGhost();
        lbImg.style.transition = 'none';
        lbImg.style.transform = `translate3d(0,${dy * 0.5}px,0)`;
      }
    }
  });

  function lbEndPointer(e, cancelled) {
    if (!LB.ptrs.has(e.pointerId)) return;
    LB.ptrs.delete(e.pointerId);
    if (LB.ptrs.size === 1) {
      const only = Array.from(LB.ptrs.values())[0];
      LB.start = { x: only.x, y: only.y, tx: LB.tx, ty: LB.ty };
      LB.mode = LB.scale > 1.01 ? 'pan' : 'swipe';
      return;
    }
    if (LB.ptrs.size > 0) return;
    lbStage.classList.remove('grabbing');
    const mode = LB.mode;
    LB.mode = '';
    if (cancelled) { lbHideGhost(); lbImg.style.transition = ''; lbImg.style.transform = 'translate3d(0,0,0)'; lbPaint(); return; }
    if (mode === 'pinch') {
      if (LB.scale < 1.05) lbReset();
      else { lbClamp(); lbPaint(); }
      return;
    }
    if (mode === 'pan') { lbClamp(); lbPaint(); return; }
    if (mode === 'swipe') {
      const dx = e.clientX - LB.start.x;
      const dy = e.clientY - LB.start.y;
      const w = lbStage.clientWidth || 1;
      if (Math.abs(dx) > Math.max(60, w * 0.16) && Math.abs(dx) > Math.abs(dy) * 1.15) {
        const dir = dx < 0 ? 1 : -1;
        if (LB.ghostTarget >= 0 && LB.ghostDir === dir) { lbSettle(dir, true); return; }
      }
      if (dy > 95 && Math.abs(dy) > Math.abs(dx) && LB.scale <= 1.01) {
        if (LB.fs) exitImageFullscreen();
        else closeLightbox();
        return;
      }
      if (LB.ghostTarget >= 0) { lbSettle(LB.ghostDir || (dx < 0 ? 1 : -1), false); return; }
      lbImg.style.transition = '';
      lbImg.style.transform = 'translate3d(0,0,0)';
      if (!LB.moved && e.pointerType !== 'mouse') {
        const now = Date.now();
        if (now - LB.lastTap < 320 && Math.abs(e.clientX - LB.lastX) < 34 && Math.abs(e.clientY - LB.lastY) < 34) {
          LB.lastTap = 0;
          lbToggleZoom(e.clientX, e.clientY);
          return;
        }
        LB.lastTap = now;
        LB.lastX = e.clientX;
        LB.lastY = e.clientY;
      }
      lbPaint();
    }
  }
  lbStage.addEventListener('pointerup', (e) => lbEndPointer(e, false));
  lbStage.addEventListener('pointercancel', (e) => lbEndPointer(e, true));
  lbStage.addEventListener('lostpointercapture', (e) => lbEndPointer(e, true));

  document.addEventListener('keydown', (e) => {
    if (!LB.on) return;
    const k = e.key;
    if (k === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (LB.fs) exitImageFullscreen();
      else closeLightbox();
      return;
    }
    if (k === 'ArrowRight') { e.preventDefault(); e.stopImmediatePropagation(); lbNext(); return; }
    if (k === 'ArrowLeft') { e.preventDefault(); e.stopImmediatePropagation(); lbPrev(); return; }
    if (k === '+' || k === '=') { e.preventDefault(); e.stopImmediatePropagation(); lbZoomAt(LB.scale * 1.3); return; }
    if (k === '-' || k === '_') { e.preventDefault(); e.stopImmediatePropagation(); lbZoomAt(LB.scale / 1.3); return; }
    if (k === '0') { e.preventDefault(); e.stopImmediatePropagation(); lbReset(); }
  }, true);

  /* ================= 顶部内嵌搜索 ================= */
  let searchQ = '';
  let searchItems = [];
  let searchTimer = 0;

  function enterSearch() {
    document.body.classList.add('searching');
    setTimeout(() => { const q = $('#qInput'); if (q) q.focus(); }, 40);
  }
  function exitSearch() {
    document.body.classList.remove('searching');
    const q = $('#qInput');
    if (q) { q.value = ''; q.blur(); }
    searchQ = '';
    searchItems = [];
    if (S.list) renderGrid(S.list);
  }
  async function runSearch(q) {
    try {
      const d = await api('/api/search?q=' + enc(q));
      const cur = ($('#qInput').value || '').trim();
      if (cur !== q) return;                      // 已经改词了，丢掉旧结果
      searchQ = q;
      searchItems = d.items || [];
      renderSearch();
    } catch (e) { /* 网络抖动就算了 */ }
  }

  $('#btnSearch').onclick = () => {
    if (document.body.classList.contains('searching')) {
      const q = $('#qInput');
      if (q) q.focus();
      return;
    }
    enterSearch();
  };
  $('#qClear').onclick = (e) => { e.preventDefault(); exitSearch(); };
  $('#qInput').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    const q = e.target.value.trim();
    if (!q) {
      searchQ = '';
      searchItems = [];
      if (S.list) renderGrid(S.list);
      return;
    }
    searchTimer = setTimeout(() => runSearch(q), 220);
  });
  $('#treeSearch').addEventListener('focus', (e) => {
    e.target.blur();
    enterSearch();
  });

  /* ---------- 全部 / 视频 / 图片 ---------- */
  function paintFilter() {
    $$('#mFilter button').forEach((b) => b.classList.toggle('on', b.dataset.f === S.filter));
  }
  function setFilter(f) {
    if (f !== 'all' && f !== 'vid' && f !== 'img') f = 'all';
    if (S.filter === f) return;
    S.filter = f;
    paintFilter();
    if (searchQ) renderSearch();
    else if (S.list) renderGrid(S.list);
    $('#browse').scrollTop = 0;
  }
  $('#mFilter').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-f]');
    if (b) setFilter(b.dataset.f);
  });

  /* ================= 目录树 ================= */
  function buildTree() {
    const tree = $('#tree');
    tree.innerHTML = '';
    TSEL.clear();
    tselAnchor = '';
    const rootRow = document.createElement('div');
    rootRow.className = 'tnode lv0';
    rootRow.style.paddingLeft = '6px';
    rootRow.dataset.path = '';
    rootRow.dataset.kind = 'dir';
    rootRow.innerHTML = `<span class="chev open">${icon('chev')}</span>
      <span class="tico">${icon('film')}</span>
      <span class="tname">${esc(S.cfg.rootName)}</span>`;
    tree.appendChild(rootRow);
    const rootBox = document.createElement('div');
    rootBox.className = 'tchild';
    tree.appendChild(rootBox);
    rootRow.onclick = (e) => {
      if (e.target.closest('.chev')) { toggleTree(rootRow, rootBox, ''); return; }
      treeClick(e, rootRow, () => openDir(''));
    };
    S.treeNodes.set('', rootRow);
    loadTree(rootBox, '', 1);

    // 额外挂载的目录（可能在别的盘符）
    (S.cfg.mounts || []).forEach((m) => {
      const vp = '@' + m.id;
      const row = document.createElement('div');
      row.className = 'tnode lv0';
      row.style.paddingLeft = '6px';
      row.dataset.path = vp;
      row.dataset.depth = '1';
      row.dataset.kind = 'dir';
      row.innerHTML = `<span class="chev">${icon('chev')}</span>
        <span class="tico">${icon('hdd')}</span>
        <span class="tname" title="${esc(m.path)}">${esc(m.name)}</span>`;
      const box = document.createElement('div');
      box.className = 'tchild';
      box.style.display = 'none';
      tree.appendChild(row);
      tree.appendChild(box);
      S.treeNodes.set(vp, row);
      row.onclick = (e) => {
        if (e.target.closest('.chev')) { e.stopPropagation(); toggleTree(row, box, vp); return; }
        treeClick(e, row, () => openDir(vp));
      };
    });
    syncTree(S.dir);
    paintTreeSel();
  }

  async function loadTree(box, path, depth) {
    box.dataset.loaded = '1';
    try {
      const d = await api('/api/list?path=' + enc(path));
      box.innerHTML = '';
      // 挂载目录在 buildTree 里已经单列为顶层节点，这里不再重复
      const dirs = d.dirs.filter((f) => !f.mount);
      dirs.forEach((f) => {
        const row = document.createElement('div');
        row.className = 'tnode';
        row.style.paddingLeft = (6 + depth * 14) + 'px';
        row.dataset.path = f.path;
        row.dataset.depth = depth;
        row.dataset.kind = 'dir';
        const total = (f.count || 0) + (f.imgCount || 0);
        row.dataset.count = String(total);
        row.innerHTML = `<span class="chev ${f.subs ? '' : 'empty'}">${icon('chev')}</span>
          <span class="tico">${icon('folder')}</span>
          <span class="tname" title="${esc(f.name)}${(f.imgCount ? ' · ' + f.imgCount + ' 张图片' : '')}">${esc(f.name)}</span>
          <span class="tc">${total}</span>`;
        const sub = document.createElement('div');
        sub.className = 'tchild';
        sub.dataset.loaded = '';
        box.appendChild(row);
        box.appendChild(sub);
        S.treeNodes.set(f.path, row);
        row.onclick = (e) => {
          if (e.target.closest('.chev')) { e.stopPropagation(); toggleTree(row, sub, f.path); return; }
          treeClick(e, row, () => openDir(f.path));
        };
      });
      if (!dirs.length) { box.innerHTML = ''; }
      paintTreeSel();
    } catch (e) { /* ignore */ }
  }

  /* ---------- 左栏树：Shift 连选 / Ctrl 加减选 ---------- */
  function paintTreeSel() {
    $$('#tree .tnode').forEach((n) => n.classList.toggle('tsel', TSEL.has(n.dataset.path)));
  }

  function clearTreeSel() {
    if (!TSEL.size) return;
    TSEL.clear();
    tselAnchor = '';
    paintTreeSel();
  }

  function toggleTreeSel(p) {
    if (isTreeProtected(p)) return;
    if (TSEL.has(p)) TSEL.delete(p); else TSEL.add(p);
    tselAnchor = p;
    paintTreeSel();
  }

  function rangeTreeSel(p, add) {
    const rows = $$('#tree .tnode');
    const b = rows.findIndex((r) => r.dataset.path === p);
    if (b < 0) return;
    let a = rows.findIndex((r) => r.dataset.path === tselAnchor);
    if (a < 0) a = rows.findIndex((r) => r.classList.contains('active'));
    if (a < 0) a = b;
    const from = Math.min(a, b), to = Math.max(a, b);
    if (!add) TSEL.clear();
    for (let i = from; i <= to; i++) {
      const rp = rows[i].dataset.path;
      if (!isTreeProtected(rp)) TSEL.add(rp);
    }
    paintTreeSel();
  }

  function treeClick(e, row, open) {
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      if (SEL.size) { SEL.clear(); selAnchor = ''; paintEditBar(); }
    }
    if (e.shiftKey) { e.preventDefault(); rangeTreeSel(row.dataset.path, e.ctrlKey || e.metaKey); return; }
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); toggleTreeSel(row.dataset.path); return; }
    clearTreeSel();
    open();
  }

  /* 删除成功后同步左栏树：摘行 + 修上级计数 + 判断当前目录是否被删 */
  function removeTreePath(p) {
    if (!p || isTreeProtected(p)) return;
    $$('#tree .tnode').forEach((row) => {
      if (row.dataset.path !== p) return;
      const box = row.nextElementSibling;
      if (box && box.classList.contains('tchild')) box.remove();
      row.remove();
    });
    Array.from(S.treeNodes.keys()).forEach((k) => {
      if (k === p || k.startsWith(p + '/')) S.treeNodes.delete(k);
    });
  }

  function bumpTreeCounts(weight) {
    weight.forEach((n, p) => {
      if (!n || isTreeProtected(p)) return;
      let q = p;
      while (q.includes('/')) {
        q = q.slice(0, q.lastIndexOf('/'));
        const row = S.treeNodes.get(q);
        const tc = row && row.querySelector(':scope > .tc');
        if (tc) {
          const next = Math.max(0, (parseInt(tc.textContent, 10) || 0) - n);
          tc.textContent = next;
          row.dataset.count = String(next);
        }
      }
    });
  }

  function safeDirAfterDelete(path, goneSet) {
    if (!path) return '';
    const parts = path.split('/');
    let cur = '';
    for (const part of parts) {
      const next = cur ? cur + '/' + part : part;
      if (goneSet.has(next)) return cur;
      cur = next;
    }
    return path;
  }

  async function toggleTree(row, box, path) {
    const open = row.classList.toggle('open');
    if (open && !box.dataset.loaded) {
      await loadTree(box, path, (parseInt(row.dataset.depth || '1', 10) || 1) + 1);
    }
    box.style.display = open ? '' : 'none';
  }

  function syncTree(path) {
    $$('#tree .tnode').forEach((n) => n.classList.remove('active'));
    const node = S.treeNodes.get(path);
    if (node) {
      node.classList.add('active');
      node.scrollIntoView({ block: 'nearest' });
      return;
    }
    // 未加载：按层级向上找，逐级展开
    const parts = path.split('/').filter(Boolean);
    let cur = '';
    parts.forEach((p) => {
      cur = cur ? cur + '/' + p : p;
      const n = S.treeNodes.get(cur);
      if (!n) return;
      const nxt = n.nextElementSibling;
      if (nxt && nxt.classList.contains('tchild') && !nxt.dataset.loaded) {
        loadTree(nxt, cur, (parseInt(n.dataset.depth || '1', 10) || 1) + 1)
          .then(() => { if (cur === path) syncTree(path); });
      }
      n.classList.add('open');
      if (nxt) nxt.style.display = '';
    });
    const last = S.treeNodes.get(path);
    if (last) last.classList.add('active');
  }

  /* ================= 设置：额外视频目录 ================= */
  const gb = (n) => (n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(1) + ' GB'
    : n >= 1024 ** 2 ? (n / 1024 ** 2).toFixed(0) + ' MB' : '0 MB');

  async function paintCache() {
    try {
      const d = await api('/api/cache');
      $('#cacheSize').textContent = d.ffmpeg
        ? (d.count ? d.count + ' 个已转码 · ' + gb(d.bytes) : '转码引擎已就绪')
        : '没找到 ffmpeg';
      $('#cacheInfo').textContent = d.ffmpeg
        ? '最多占用 ' + gb(d.limit) + '，满了自动删旧的'
        : '放进 .vong/bin/ffmpeg 就能支持更多格式';
    } catch (e) { /* ignore */ }
  }

  async function loadConfig() {
    try {
      S.cfg = await api('/api/config');
    } catch (e) { /* 保持旧配置 */ }
    if (S.cfg) {
      $('#rootPath').textContent = S.cfg.root;
      const lan = (S.cfg.lan && S.cfg.lan[0]) || S.cfg.local;
      $('#lanLabel').textContent = lan.replace('http://', '');
    }
    return S.cfg;
  }

  function openSettings() {
    renderSettings();
    $('#setSheet').classList.add('open');
    loadConfig().then(renderSettings);
  }

  const winModeChk = $('#winModeChk');
  if (winModeChk) {
    winModeChk.onchange = () => {
      S.winMode = !!winModeChk.checked;
      try { localStorage.setItem('vong.winmode', S.winMode ? '1' : '0'); } catch (e) { /* ignore */ }
      if (!editing) { SEL.clear(); selAnchor = ''; }
      paintEditBar();
      toast(S.winMode
        ? (TOUCH_UI ? '已开启：触屏上仍然单击打开' : '已切换：单击选中，双击打开')
        : '已恢复：单击直接打开');
    };
  }

  function renderSettings() {
    const c = S.cfg || {};
    $('#baseName').textContent = c.rootName || '—';
    $('#basePath').textContent = c.root || '';
    const wm = $('#winModeChk');
    if (wm) wm.checked = !!S.winMode;
    paintCache();
    const list = c.mounts || [];
    const box = $('#mountList');
    if (!list.length) {
      box.innerHTML = '<div class="set-empty">还没有额外目录<br>点下面把另一个盘符里的视频文件夹加进来</div>';
      return;
    }
    box.innerHTML = list.map((m) => `<div class="dir-row">
      <div class="ico">${icon('hdd')}</div>
      <div class="dr-main"><b>${esc(m.name)}</b><span>${esc(m.path)}</span></div>
      <button class="del" data-del="${esc(m.id)}" title="移除">${icon('trash')}</button>
    </div>`).join('');
    box.querySelectorAll('[data-del]').forEach((b) => {
      b.onclick = () => removeMount(b.dataset.del);
    });
  }

  async function removeMount(id) {
    try {
      await api('/api/mounts', { method: 'POST', body: JSON.stringify({ action: 'remove', id }) });
    } catch (e) {
      toast('移除失败：' + e.message);
      return;
    }
    await afterMountsChanged(id);
  }

  async function afterMountsChanged(removedId) {
    await loadConfig();
    buildTree();
    if (removedId && S.dir.indexOf('@' + removedId) === 0) {
      await openDir('', { push: false });
    } else if (S.list) {
      await openDir(S.dir, { push: false, keep: true });
    }
    renderSettings();
  }

  /* --- 目录选择器 --- */
  let pickCur = { path: '', parent: null, drives: true };

  function openPicker(path) {
    $('#pickSheet').classList.add('open');
    loadPick(path || '');
  }

  async function loadPick(path) {
    let d;
    $('#pickPath').textContent = '读取中…';
    $('#pickList').innerHTML = '<div class="set-empty">正在读取文件夹…</div>';
    try {
      d = await api('/api/browse?path=' + enc(path || ''));
    } catch (e) {
      toast('打不开这个目录：' + e.message);
      $('#pickPath').textContent = path || '选择磁盘';
      $('#pickList').innerHTML = '<div class="set-empty">打不开这个目录</div>';
      return;
    }
    pickCur = { path: d.path, parent: d.parent, drives: !!d.drives };
    $('#pickPath').textContent = d.path || '选择磁盘';
    $('#pickUp').classList.toggle('hidden', !!d.drives);
    $('#pickOk').classList.toggle('hidden', !!d.drives);
    const list = $('#pickList');
    if (!d.dirs.length) {
      list.innerHTML = '<div class="set-empty">这个文件夹里没有子文件夹</div>';
      return;
    }
    list.innerHTML = d.dirs.map((x) => {
      const bits = [];
      if (x.videos) bits.push(x.videos + ' 视频');
      if (x.images) bits.push(x.images + ' 图片');
      return `<button class="pick-item" data-p="${esc(x.path)}">
      ${icon(d.drives ? 'hdd' : 'folder')}
      <span class="pi-name">${esc(x.name)}</span>
      ${bits.length ? `<span class="pi-num">本层 ${bits.join(' · ')}</span>` : ''}
    </button>`;
    }).join('');
    list.querySelectorAll('.pick-item').forEach((b) => {
      b.onclick = () => loadPick(b.dataset.p);
    });
    list.scrollTop = 0;
  }

  async function addCurrentPick() {
    if (!pickCur.path) return;
    const btn = $('#pickOk');
    btn.disabled = true;
    try {
      await api('/api/mounts', { method: 'POST', body: JSON.stringify({ action: 'add', path: pickCur.path }) });
    } catch (e) {
      btn.disabled = false;
      toast(e.message || '添加失败');
      return;
    }
    btn.disabled = false;
    $('#pickSheet').classList.remove('open');
    await afterMountsChanged();
    toast('已加入：' + pickCur.path, 2600);
  }

  $('#btnSet').onclick = openSettings;
  $('#setClose').onclick = () => $('#setSheet').classList.remove('open');
  $('#addMount').onclick = () => openPicker('');
  $('#cacheClear').onclick = async () => {
    try {
      const d = await api('/api/cache/clear', { method: 'POST', body: '{}' });
      PLAN.clear();
      toast(d.removed ? '已清掉 ' + d.removed + ' 个转码缓存' : '缓存已经是空的', 1800);
      paintCache();
    } catch (e) { toast('清空失败'); }
  };
  $('#pickClose').onclick = () => $('#pickSheet').classList.remove('open');
  $('#pickUp').onclick = () => { if (pickCur.drives) return; loadPick(pickCur.parent || ''); };
  $('#pickOk').onclick = addCurrentPick;
  $('#setSheet').addEventListener('click', (e) => {
    if (e.target.id === 'setSheet') $('#setSheet').classList.remove('open');
  });
  $('#pickSheet').addEventListener('click', (e) => {
    if (e.target.id === 'pickSheet') $('#pickSheet').classList.remove('open');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if ($('#pickSheet').classList.contains('open')) {
      $('#pickSheet').classList.remove('open');
    } else if ($('#setSheet').classList.contains('open')) {
      $('#setSheet').classList.remove('open');
    }
  });

  /* 左栏 / 顶部搜索 —— 已改为顶栏内嵌搜索框（见上方 searchQ / enterSearch） */

  /* ================= 播放器 ================= */
  const V = $('#vid');
  const player = $('#player');
  const stage = $('#stage');
  const seek = $('#pSeek');
  const fill = $('#pFill');
  const knob = $('#pKnob');
  const buf = $('#pBuf');
  const seekTip = $('#pSeekTip');
  const remainEl = $('#pRemain');
  const drawer = $('#drawer');
  const drawerMask = $('#drawerMask');

  /* --- 兼容播放：HEVC / AV1 / MKV / 10bit 这些浏览器解不了的，
     让服务端先重封装或转码一份缓存，准备好再播 --- */
  const PLAN = new Map();           // 路径 → 服务端的判定结果
  const PROBING = new Map();        // 路径 → 探测中的 promise（避免重复请求）
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let playGen = 0;                  // 每次换片 +1，用于取消上一次的准备流程

  // 这个浏览器自己报告的能耐：能解 HEVC 就不用转码，直接播
  const CAPS = (function () {
    const out = [];
    try {
      const ms = window.MediaSource;
      if (ms && ms.isTypeSupported) {
        if (ms.isTypeSupported('video/mp4; codecs="hvc1.1.6.L93.B0"')) out.push('hevc');
        if (ms.isTypeSupported('video/mp4; codecs="av01.0.05M.08"')) out.push('av1');
      }
    } catch (e) { /* 老浏览器忽略 */ }
    return out.join(',');
  })();

  function probeFile(path) {
    if (PLAN.has(path)) return Promise.resolve(PLAN.get(path));
    if (PROBING.has(path)) return PROBING.get(path);
    const p = api('/api/probe?path=' + enc(path) + (CAPS ? '&caps=' + CAPS : ''))
      .then((d) => { PLAN.set(path, d); PROBING.delete(path); return d; })
      .catch((e) => { PROBING.delete(path); throw e; });
    PROBING.set(path, p);
    return p;
  }

  /* 放不了的时候：播放器不关，原地提示原因 */
  function clearFail() {
    const el = $('#pErr');
    if (el) el.classList.remove('on');
    player.classList.remove('p-err');
  }

  function playFail(why, retry) {
    prepShow(false);
    $('#pErrWhy').textContent = why || '这个文件现在打不开';
    $('#pErrRetry').hidden = retry === false;
    $('#pErr').classList.add('on');
    player.classList.add('p-err');
    player.classList.add('paused');
    setPlayIcon(false);
    showUI(true);
  }

  $('#pErrRetry').onclick = () => {
    if (!S.current) return;
    PLAN.delete(S.current.path);          // 丢掉缓存判定，重新探测 + 重新转码
    S.softRetry = '';
    clearFail();
    loadIndex(S.idx);
  };
  $('#pErrClose').onclick = () => { clearFail(); closePlayer(); };

  function prepShow(on, mode, pct) {
    const box = $('#pPrep');
    if (!box) return;
    box.classList.toggle('on', !!on);
    $('#pLoader').classList.toggle('on', !!on);
    if (!on) return;
    const p = Math.max(0, Math.min(100, Math.round(pct || 0)));
    $('#pPrepT').textContent = mode === 'remux'
      ? '正在转换封装…' : (p > 0 ? '正在转码 ' + p + '%' : '正在转码…');
    $('#pPrepBar').style.width = (mode === 'remux' ? Math.max(12, p) : p) + '%';
    $('#pPrepS').textContent = mode === 'remux'
      ? '只是换个容器，一两秒，画质无损'
      : '这个编码浏览器放不了，第一次要转一份，之后秒开';
  }

  async function ensureCompat(item, gen) {
    let info;
    try {
      info = await probeFile(item.path);
    } catch (e) {
      const msg = (e && e.message) || '';
      if (/不存在|not found|404/i.test(msg)) {
        return { broken: true, why: '硬盘上找不到这个文件了（可能被移走或删掉了）', retry: false };
      }
      return { mode: '' };                       // 探测失败就照原样试播
    }
    if (gen !== playGen) return { abort: true };
    if (!info || info.ok === false) {
      return { broken: true, why: (info && (info.why || info.error)) || '这个文件读不出来（可能没下载完整）' };
    }
    const vcodec = info.vcodec || '';
    if (info.plan === 'direct') return { mode: '', vcodec: vcodec };
    const mode = info.mode || 'transcode';
    if (info.ready) return { mode, vcodec: vcodec };

    prepShow(true, mode, 0);
    try {
      await api('/api/prepare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: item.path, mode }),
      });
    } catch (e) { /* 交给下面的轮询兜底 */ }

    const t0 = Date.now();
    while (Date.now() - t0 < 45 * 60 * 1000) {
      if (gen !== playGen) { prepShow(false); return { abort: true }; }
      await sleep(600);
      let st;
      try {
        st = await api('/api/prepare?path=' + enc(item.path) + '&m=' + mode);
      } catch (e) { continue; }
      if (st.state === 'done') { prepShow(false); return { mode, vcodec: vcodec }; }
      if (st.state === 'error') {
        prepShow(false);
        return { broken: true, why: '转码失败：' + (st.err || '未知原因') };
      }
      prepShow(true, mode, st.pct || 0);
    }
    prepShow(false);
    return { broken: true, why: '等转码等太久了（超过 45 分钟），点“再试一次”继续' };
  }

  /* 后台把下一集的转码先排队，连着看不至于每集都等 */
  async function prefetchNext() {
    const nx = S.playlist[S.idx + 1];
    if (!nx) return;
    try {
      const info = await probeFile(nx.path);
      if (info.ok && info.mode && !info.ready) {
        api('/api/prepare', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: nx.path, mode: info.mode }),
        }).catch(() => { });
      }
    } catch (e) { /* ignore */ }
  }

  async function playPath(path, opt = {}) {
    probeFile(path).catch(() => { });            // 预热探测，和取目录并行，省掉开播前的那一下等待
    const parent = path.split('/').slice(0, -1).join('/');
    let items = [];
    try {
      const d = await api('/api/flat?path=' + enc(parent));
      items = d.items || [];
    } catch (e) { items = [{ path, name: baseName(path), folder: '' }]; }
    if (!items.some((i) => i.path === path)) {
      items.unshift({ path, name: baseName(path), folder: '', sizeText: '' });
    }
    S.playlist = items;
    const i = items.findIndex((x) => x.path === path);
    await loadIndex(i < 0 ? 0 : i, opt);
  }

  async function loadIndex(i, opt = {}) {
    if (!S.playlist.length) return;
    i = Math.max(0, Math.min(S.playlist.length - 1, i));
    saveProgress(false);
    S.mediaPath = '';          // 旧源马上会被卸载，之后的 pause / timeupdate 不再记到新视频名下
    S.idx = i;
    S.current = S.playlist[i];
    S.activePath = S.current.path;
    const item = S.current;
    const n = S.playlist.length;

    document.body.classList.add('is-playing');
    $('#app').classList.add('is-playing');
    $('#stageEmpty').classList.add('hidden');
    setPanel(true);

    $('#pName').textContent = item.folder || S.cfg.rootName;
    markCurrent(item.path);        // 列表里同步选中（自动跳到下一集时也会跟着跳）
    const num = n > 1 ? `第 ${i + 1} / ${n} 集 · ` : '';
    $('#pSub').textContent = num + stem(item.name);

    // 视频源：先问服务端这个文件在当前浏览器能不能直接播
    // （HEVC / AV1 / MKV / 10bit 这类要重封装或转码，服务端会准备一份缓存）
    V.pause();
    V.removeAttribute('src');
    $$('track', V).forEach((t) => t.remove());
    const plan = await ensureCompat(item, ++playGen);
    if (plan.abort) return;
    if (plan.broken) {
      playFail(plan.why, plan.retry);         // 播放器留着，原地说明为什么放不了
      return;
    }
    clearFail();
    // v=fsp：带上版本号，绕开浏览器里旧的分片缓存（服务端已改成头部索引）
    const mq = plan.mode ? '&m=' + plan.mode : '';
    V.src = '/stream?path=' + enc(item.path) + '&v=fsp' + mq;
    V.load();

    // 背景
    const pbg = $('#pbg');
    pbg.style.backgroundImage = `url(${thumbURL(item.path)})`;
    pbg.classList.add('on');

    // 字幕
    if (item.sub !== false) addSubtitle(item.path);

    // 恢复进度
    const pr = getProg(item.path);
    let resumed = false;
    const onMeta = () => {
      V.removeEventListener('loadedmetadata', onMeta);
      // 连续快速切视频时，旧源的 metadata 可能晚到；它不能给新视频设置进度。
      if (!S.current || S.current.path !== item.path) return;
      S.mediaPath = item.path;           // 从现在开始，进度只记到这个文件
      if (pr && pr.t > 6 && pr.t < pr.d - 12) {
        V.currentTime = pr.t;
        resumed = true;
        toast(`已从 ${fmt(pr.t)} 继续播放`);
      }
      updateTime();
    };
    V.addEventListener('loadedmetadata', onMeta);

    // 兜底：有些浏览器嘴上说能解，实际画面是空的（videoWidth=0，只有声音）。
    // 这时候偷偷换成转码版再放一次，用户只需要多等一两秒
    const decodeGuard = () => {
      V.removeEventListener('loadedmetadata', decodeGuard);
      if (V.videoWidth > 0) return;
      if (!S.current || S.current.path !== item.path) return;
      if (plan.mode === 'transcode') return;
      if (plan.vcodec === 'h264') return;
      if (S.softRetry === item.path) return;
      S.softRetry = item.path;
      PLAN.set(item.path, { ok: true, plan: 'transcode', mode: 'transcode', ready: false });
      toast('这个编码直接放不出画面，转一份再放', 2400);
      loadIndex(S.idx);
    };
    V.addEventListener('loadedmetadata', decodeGuard);

    renderEpisodes();
    updateMediaSession(item);

    setMediaUrl(item.path, dirForMedia(item.path));
    showUI(true);          // 打开就常显底部按钮，触屏上不再自动隐藏
    try {
      await V.play();
      wantWake();
    } catch (e) {
      player.classList.add('paused');
      toast('点一下中间的播放键开始');
    }
    if (!resumed) lastResumeHint = 0;
    if (plan.mode) {
      // 连着看时，下一集先在后台转好；等开局稳定 20 秒再动，别跟当前这一路抢资源
      const g = playGen;
      setTimeout(() => { if (g === playGen && !V.paused) prefetchNext(); }, 20000);
    }
  }

  let lastResumeHint = 0;

  async function addSubtitle(path) {
    try {
      $$('track', V).forEach((t) => t.remove());
      const tr = document.createElement('track');
      tr.kind = 'subtitles';
      tr.label = '中文字幕';
      tr.srclang = 'zh';
      tr.src = '/subtitle?path=' + enc(path);
      tr.default = true;
      tr.onload = () => { if (tr.track) tr.track.mode = S.subOn ? 'showing' : 'hidden'; };
      tr.onerror = () => tr.remove();
      V.appendChild(tr);
    } catch (e) { /* ignore */ }
  }

  function renderEpisodes() {
    const box = $('#pEps');
    $('#drawerCount').textContent = S.playlist.length ? `${S.idx + 1}/${S.playlist.length}` : '';
    box.innerHTML = S.playlist.map((it, i) => {
      const p = getProg(it.path);
      const pct = p ? Math.min(100, (p.t / p.d) * 100) : 0;
      return `<button class="ep ${i === S.idx ? 'cur' : ''}" data-i="${i}" title="${esc(it.name)}">
        ${esc(stem(it.name))}
        ${pct > 1 ? `<span class="epbar"><i style="width:${pct.toFixed(0)}%"></i></span>` : ''}
      </button>`;
    }).join('');
    box.querySelectorAll('.ep').forEach((b) => {
      b.onclick = () => { loadIndex(+b.dataset.i); closeDrawer(); };
    });
    const cur = box.querySelector('.ep.cur');
    if (cur && $('#drawer').classList.contains('open')) cur.scrollIntoView({ block: 'center' });
  }

  function playPause() {
    if (V.paused) {
      V.play().catch(() => { });
      wantWake();
    } else {
      V.pause();
    }
  }

  function seekBy(dt) {
    if (!V.duration) return;
    V.currentTime = Math.max(0, Math.min(V.duration - 0.2, V.currentTime + dt));
    showUI();
        updateTime();
  }

  function nextEp(auto) {
    if (S.idx < S.playlist.length - 1) {
      switchTo(S.idx + 1, 1);
      return true;
    }
    if (!auto) toast('已经是最后一集了');
    return false;
  }

  function prevEp() {
    if (S.idx > 0) { switchTo(S.idx - 1, -1); return true; }
    toast('已经是第一集了');
    return false;
  }

  let switching = false;
  let switchToken = 0;

  function makeVideoGhost() {
    if (!V || V.readyState < 2 || !V.videoWidth || !V.videoHeight) return null;
    const c = document.createElement('canvas');
    c.className = 'vghost';
    // 4K 视频不要把整帧原尺寸画进 canvas：切换动画只需要一张屏幕尺寸的缩略帧，
    // 原尺寸 drawImage 在 iPad 上会产生几十 MB 的临时位图，切换会明显卡一下。
    const k = Math.min(1, 1280 / Math.max(V.videoWidth, V.videoHeight));
    c.width = Math.max(1, Math.round(V.videoWidth * k));
    c.height = Math.max(1, Math.round(V.videoHeight * k));
    try {
      c.getContext('2d').drawImage(V, 0, 0, c.width, c.height);
    } catch (e) { return null; }
    player.appendChild(c);
    return c;
  }

  function switchTo(i, dir, fromY) {
    if (switching) return;
    if (i < 0 || i >= S.playlist.length) return;
    switching = true;
    const token = ++switchToken;
    saveProgress(true);
    const h = player.clientHeight || window.innerHeight || 1;
    const startY = Number.isFinite(fromY) ? fromY : 0;
    const ghost = makeVideoGhost();

    // 旧画面先定格成一张“幽灵”，整页跟着手指/按钮滑出去；
    // 新视频在后台加载，加载完再从另一侧滑进来，避免换源时“咔”地闪一下。
    player.style.transition = 'none';
    player.style.transform = '';
    player.style.opacity = '1';
    V.style.transition = 'none';
    V.style.transform = `translate3d(0,${dir > 0 ? h * 0.05 : -h * 0.05}px,0)`;
    V.style.opacity = '0';
    if (ghost) {
      ghost.style.transition = 'none';
      ghost.style.transform = `translate3d(0,${startY}px,0)`;
      ghost.style.opacity = '1';
    }
    void player.offsetHeight;
    if (ghost) {
      const ga = ghost.animate([
        { transform: `translate3d(0,${startY}px,0)`, opacity: 1 },
        { transform: `translate3d(0,${startY - dir * h}px,0)`, opacity: 0 },
      ], { duration: 400, easing: 'cubic-bezier(.22,.9,.28,1)', fill: 'both' });
      ga.finished.then(() => ghost.remove()).catch(() => ghost.remove());
      setTimeout(() => { if (ghost.isConnected) ghost.remove(); }, 700);
    }

    loadIndex(i, { push: true }).catch(() => { }).finally(() => {
      const enterY = startY + dir * h;
      V.style.transition = 'none';
      V.style.transform = `translate3d(0,${enterY}px,0)`;
      V.style.opacity = '0';
      void V.offsetWidth;
      const va = V.animate([
        { transform: `translate3d(0,${enterY}px,0)`, opacity: 0 },
        { transform: 'translate3d(0,0,0)', opacity: 1 },
      ], { duration: 400, easing: 'cubic-bezier(.22,.9,.28,1)', fill: 'both' });
      const done = () => {
        if (token !== switchToken || !switching) return;
        V.style.transition = '';
        V.style.transform = '';
        V.style.opacity = '';
        try { va.cancel(); } catch (e) { /* ignore */ }
        switching = false;
      };
      va.finished.then(done).catch(done);
      setTimeout(() => { if (token === switchToken && switching) done(); }, 900);
    });
  }

  function closePlayer() {
    saveProgress(true);
    S.mediaPath = '';
    stopRewind();
    playGen++;                 // 取消还没完成的转码等待
    prepShow(false);
    clearFail();
    V.playbackRate = S.rate;
    V.pause();
    document.body.classList.remove('is-playing');
    $('#app').classList.remove('is-playing');
    drawer.classList.remove('open');
    drawer.style.transform = '';
    drawerMask.classList.remove('on');
    document.body.classList.remove('land');
    setPseudoFs(false);
    setPanel(true);
    S.activePath = '';
    markCurrent('');
    setMediaUrl('', S.dir);
    $('#stageEmpty').classList.remove('hidden');
    releaseWake();
    // 刷新列表上的进度
    if (S.list) { renderGrid(S.list); renderHome(S.list); }
  }

  /* --- 播放器事件 --- */
  V.addEventListener('timeupdate', () => {
    updateTime();
    if (Date.now() - S.saveTick > 5000) { S.saveTick = Date.now(); saveProgress(false); }
  });
  V.addEventListener('progress', updateBuffer);
  V.addEventListener('play', () => {
    player.classList.remove('paused');
    setPlayIcon(true);
    showUI();
    wantWake();
  });
  V.addEventListener('pause', () => {
    player.classList.add('paused');
    setPlayIcon(false);
    showUI(true);
    saveProgress(true);
    releaseWake();
  });
  V.addEventListener('waiting', () => $('#pLoader').classList.add('on'));
  V.addEventListener('playing', () => {
    $('#pLoader').classList.remove('on');
    clearFail();
  });
  V.addEventListener('canplay', () => $('#pLoader').classList.remove('on'));
  V.addEventListener('ended', () => {
    saveProgress(true);
    if (S.autoplay && nextEp(true)) return;
    player.classList.add('paused');
  });
  V.addEventListener('error', () => {
    $('#pLoader').classList.remove('on');
    const it = S.current;
    const cur = V.currentSrc || V.getAttribute('src') || '';
    const err = V.error;
    if (!it || !cur || !err) return;
    if (!document.body.classList.contains('is-playing')) return;
    if (err.code === 1) return;                       // aborted：多半是我们自己换源
    if (cur.indexOf(encodeURIComponent(it.path)) < 0) return;   // 旧源的迟到报错，忽略
    // 说能直接播结果播不了（个别浏览器声称支持 HEVC 其实解不动）：换转码版再来一次
    if (!/[?&]m=/.test(cur) && S.softRetry !== it.path) {
      S.softRetry = it.path;
      PLAN.set(it.path, { ok: true, plan: 'transcode', mode: 'transcode', ready: false });
      toast('这个编码直接播不动，转一份再放', 2200);
      loadIndex(S.idx);
      return;
    }
    const why = err.code === 3 ? '浏览器解不开这个编码（HEVC / AV1 / 10bit 这类），转码也没成功'
      : err.code === 2 ? '读取视频的时候连接断了，点“再试一次”'
        : err.code === 4 ? '这个文件的编码或封装格式浏览器不支持'
          : '播放出错了（错误码 ' + err.code + '）';
    playFail(why, true);
  });

  function setPlayIcon(playing) {
    const use = $('#pPlay').querySelector('use');
    const big = $('#pBig').querySelector('use');
    if (use) use.setAttribute('href', playing ? '#i-pause' : '#i-play');
    if (big) big.setAttribute('href', '#i-play');
    player.classList.toggle('paused', !playing);
  }

  function updateTime() {
    const t = V.currentTime || 0;
    const d = V.duration;
    const ok = isFinite(d) && d > 0;
    $('#pTime').innerHTML = `${fmt(t)} <i>/</i> ${ok ? fmt(d) : '--:--'}`;
    if (remainEl) {
      remainEl.textContent = '-' + (ok ? fmt(Math.max(0, d - t)) : '--:--');
      remainEl.classList.toggle('near', ok && d - t < 60);
    }
    fill.style.width = (ok ? (t / d) * 100 : 0) + '%';
  }
  function updateBuffer() {
    try {
      const d = V.duration;
      if (!isFinite(d) || !d || !V.buffered.length) return;
      const end = V.buffered.end(V.buffered.length - 1);
      buf.style.width = ((end / d) * 100).toFixed(1) + '%';
    } catch (e) { /* ignore */ }
  }

  /* --- 进度条交互 --- */
  let dragging = false;
  const ratioAt = (x) => {
    const r = seek.getBoundingClientRect();
    return Math.max(0, Math.min(1, (x - r.left) / r.width));
  };
  function seekPreview(ratio, showTip, clientX) {
    const d = V.duration || 0;
    fill.style.width = (ratio * 100) + '%';
    if (showTip && d) {
      seekTip.textContent = fmt(ratio * d);
      const r = seek.getBoundingClientRect();
      const px = Math.max(24, Math.min(r.width - 24, (clientX || r.left + ratio * r.width) - r.left));
      seekTip.style.left = px + 'px';
    }
  }
  seek.addEventListener('pointerdown', (e) => {
    if (!V.duration) return;
    dragging = true;
    seek.classList.add('drag');
    seek.setPointerCapture(e.pointerId);
    seekPreview(ratioAt(e.clientX), true, e.clientX);
    e.preventDefault();
  });
  seek.addEventListener('pointermove', (e) => {
    if (dragging) { seekPreview(ratioAt(e.clientX), true, e.clientX); }
    else if (e.pointerType === 'mouse') seekPreview((V.currentTime / (V.duration || 1)), true, e.clientX);
  });
  seek.addEventListener('pointerup', (e) => {
    if (!dragging) return;
    dragging = false;
    seek.classList.remove('drag');
    const r = ratioAt(e.clientX);
    if (V.duration) V.currentTime = r * V.duration;
    updateTime();
    showUI();
  });
  seek.addEventListener('pointercancel', () => { dragging = false; seek.classList.remove('drag'); });

  /* --- 控件 --- */
  $('#pPlay').onclick = playPause;
  $('#pBig').onclick = playPause;
  $('#pPrev').onclick = () => prevEp();
  $('#pNext').onclick = () => nextEp(false);
  $('#pBack').onclick = closePlayer;
  $('#pListBtn').onclick = toggleDrawer;
  $('#drawerClose').onclick = closeDrawer;

  /* --- 收起 / 展开播放器（和左侧导航一个思路） --- */
  function setPanel(show) {
    document.body.classList.toggle('panel-off', !show);
    if (!show) {
      setPseudoFs(false);
      document.body.classList.remove('land');
    }
    const btn = $('#btnPanel');
    if (btn) btn.classList.toggle('hidden', show);
  }
  $('#pCollapse').onclick = () => { setPanel(false); saveProgress(true); };
  $('#btnPanel').onclick = () => { setPanel(true); showUI(); };

  let drawerHideTimer = 0;
  function toggleDrawer() {
    if (drawer.classList.contains('open')) closeDrawer();
    else openDrawer();
  }
  function openDrawer() {
    clearTimeout(drawerHideTimer);
    drawer.style.display = '';
    drawer.style.visibility = '';
    document.body.classList.remove('land');   // 选集列表要正着看，先退出旋转
    drawer.style.transform = '';
    drawer.classList.add('open');
    drawerMask.classList.add('on');
    player.classList.remove('hide-ui');
    clearTimeout(S.hideTimer);
    renderEpisodes();
  }
  function closeDrawer() {
    drawer.style.transform = '';
    drawer.classList.remove('open');
    drawerMask.classList.remove('on');
    // 退场动画结束后彻底 display:none，避免任何残留块留在画面底部
    clearTimeout(drawerHideTimer);
    drawerHideTimer = setTimeout(() => {
      if (!drawer.classList.contains('open')) drawer.style.display = 'none';
    }, 380);
    showUI();
    clearTimeout(S.hideTimer);
  }
  drawerMask.onclick = () => closeDrawer();
  // 兜底：Esc 也能关掉选集面板
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && drawer.classList.contains('open')) closeDrawer();
  });

  /* 下滑关闭：按住把手 / 标题栏向下拖 */
  let ddrag = null;
  function beginDrag(e) {
    if (e.target.closest('button')) return;
    ddrag = { y: e.clientY, dy: 0, id: e.pointerId };
    drawer.style.transition = 'none';
    try { drawer.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  }
  function moveDrag(e) {
    if (!ddrag) return;
    ddrag.dy = Math.max(0, e.clientY - ddrag.y);
    drawer.style.transform = `translateY(${ddrag.dy}px)`;
  }
  function endDrag() {
    if (!ddrag) return;
    const dy = ddrag.dy;
    ddrag = null;
    drawer.style.transition = '';
    if (dy > 56) { closeDrawer(); return; }
    drawer.style.transform = '';
  }
  ['#drawerBar', '#drawerHead'].forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.addEventListener('pointerdown', beginDrag);
    el.addEventListener('pointermove', moveDrag);
    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
  });
  drawer.addEventListener('pointermove', moveDrag);
  drawer.addEventListener('pointerup', endDrag);
  drawer.addEventListener('pointercancel', endDrag);

  /* 长按倍速：2x / 3x / 4x 可选，记住上次选择 */
  const HOLD_RATES = [2, 3, 4];
  let holdRate = parseFloat(localStorage.getItem('vong.holdrate') || '') || 2;
  if (HOLD_RATES.indexOf(holdRate) < 0) holdRate = 2;
  function paintHoldBtn() {
    const b = $('#holdSpd');
    if (b) b.textContent = '长按 ' + holdRate + 'x';
    const chip = $('#rateChip');
    if (chip) chip.textContent = holdRate + 'x 快进中';
  }
  $('#holdSpd').onclick = () => {
    holdRate = HOLD_RATES[(HOLD_RATES.indexOf(holdRate) + 1) % HOLD_RATES.length];
    try { localStorage.setItem('vong.holdrate', String(holdRate)); } catch (e) { /* ignore */ }
    paintHoldBtn();
    toast('长按：右半边快进 / 左半边快退 ' + holdRate + 'x');
  };
  paintHoldBtn();

  /* 左右滑拖进度：一次最多能拖多远，可选 1/3/5/8 分钟 */
  const SEEK_STEPS = [60, 180, 300, 480];
  let seekStep = parseInt(localStorage.getItem('vong.seekstep') || '', 10);
  if (SEEK_STEPS.indexOf(seekStep) < 0) seekStep = 60;   // 默认 1 分钟
  function paintSeekBtn() {
    const b = $('#seekStep');
    if (b) b.textContent = '滑动 ' + (seekStep / 60) + '分';
  }
  const seekBtn = $('#seekStep');
  if (seekBtn) {
    seekBtn.onclick = () => {
      seekStep = SEEK_STEPS[(SEEK_STEPS.indexOf(seekStep) + 1) % SEEK_STEPS.length];
      try { localStorage.setItem('vong.seekstep', String(seekStep)); } catch (e) { /* ignore */ }
      paintSeekBtn();
      toast('左右滑一次最多拖 ' + (seekStep / 60) + ' 分钟（横跨整屏）', 1800);
    };
    paintSeekBtn();
  }

  /* 手动兜底：真觉得错位了，点一下重排（不用刷新整页） */
  const syncBtn = $('#pSync');
  if (syncBtn) {
    syncBtn.onclick = () => {
      const wasPaused = V.paused;
      V.pause();
      setTimeout(() => {
        try {
          const t = Math.min(V.currentTime + 0.05, (V.duration || 0) - 0.05);
          if (t > 0) V.currentTime = t;       // 同位置重排：两条时间线拉回同一点
        } catch (e) { /* ignore */ }
        if (!wasPaused) V.play().catch(() => { });
      }, 40);
      toast('已重新对齐音画', 1500);
    };
  }

  $('#pRate').onclick = () => {
    const list = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
    const i = list.indexOf(S.rate);
    setRate(list[(i + 1) % list.length]);
    toast('倍速 ' + S.rate + 'x');
  };
  function setRate(r) {
    S.rate = r;
    V.playbackRate = r;
    $('#pRate').textContent = r.toFixed(1).replace('.0', '') + 'x';
  }

  $('#pMute').onclick = toggleMute;
  function toggleMute() {
    V.muted = !V.muted;
    $('#pMute').querySelector('use').setAttribute('href', V.muted ? '#i-mute' : '#i-volume');
  }
  $('#pVol').addEventListener('input', (e) => {
    S.vol = +e.target.value;
    V.volume = S.vol;
    V.muted = S.vol === 0;
    localStorage.setItem('vong.vol', String(S.vol));
    $('#pMute').querySelector('use').setAttribute('href', V.muted ? '#i-mute' : '#i-volume');
  });
  function loadVol() {
    const v = localStorage.getItem('vong.vol');
    S.vol = v == null ? 1 : Math.max(0, Math.min(1, +v));
    V.volume = S.vol;
    $('#pVol').value = S.vol;
  }

  $('#pSubBtn').onclick = () => {
    S.subOn = !S.subOn;
    const t = $$('track', V)[0];
    if (t && t.track) t.track.mode = S.subOn ? 'showing' : 'hidden';
    $('#pSubBtn').classList.toggle('off', !S.subOn);
    if (!t) toast('这个视频没有字幕文件');
  };

  $('#pPip').onclick = async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await V.requestPictureInPicture();
    } catch (e) { toast('这个浏览器不支持画中画'); }
  };

  /* --- 全屏：两个功能同时保留，各给一个按钮 ---
     ① #pFull   = 铺满网页：播放器铺满页面，长按加速 / 左右半屏快退快进都能用
     ② #pNative = 系统全屏：调系统原生全屏（手机上会连地址栏一起隐藏），画面最大但网页手势失效
     触屏设备（手机 / 平板，含 iPad 桌面版 UA）上两个按钮都显示；桌面只显示 ①（它走浏览器原生全屏） */
  if (TOUCH_UI) {
    document.body.classList.add('touch-ui');
    // 触屏上把选集抽屉挂到 body 下：避免播放器 transform / overflow 把 fixed 元素带偏，
    // 也避免它残留一块挡在画面下方
    document.body.appendChild(drawerMask);
    document.body.appendChild(drawer);
  }
  function fsIcon() {
    const on = !!(document.fullscreenElement || document.webkitFullscreenElement ||
                  document.body.classList.contains('pseudo-fs'));
    $('#pFull').querySelector('use').setAttribute('href', on ? '#i-compress' : '#i-expand');
  }
  function setPseudoFs(on) {
    document.body.classList.toggle('pseudo-fs', on);
    const realFs = !!(document.fullscreenElement || document.webkitFullscreenElement);
    document.documentElement.classList.toggle('fs-lock', on || realFs);
    if (!on) document.body.classList.remove('land');   // 退出全屏就回到原始方向
    fsIcon();
    showUI();
  }
  /* 系统全屏：优先整页元素全屏（iPad / 安卓 / 桌面都支持），这样网页手势、自制按钮全部保留，
     上下滑切集照常能用；只有在连元素全屏都不支持时（如 iPhone Safari）才退到系统播放器 */
  function enterNativeFullscreen() {
    const docEl = document.documentElement;
    const inFs = !!(document.fullscreenElement || document.webkitFullscreenElement);
    if (inFs) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) { try { exit.call(document); } catch (e) { } }
      fsIcon();
      return;
    }
    if (drawer.classList.contains('open')) closeDrawer();   // 进全屏先收起选集面板
    const req = docEl.requestFullscreen || docEl.webkitRequestFullscreen;

    function fallbackNative() {
      const vfs = V.webkitEnterFullscreen;
      if (vfs) {
        try {
          vfs.call(V);
          toast('系统播放器全屏里网页手势用不了，按返回键回到页面就能上下滑', 3200);
          return;
        } catch (e) { /* 继续 */ }
      }
      setPseudoFs(true);
      toast('这个浏览器不支持真全屏，已铺满显示（手势照常可用）', 2800);
    }

    if (!req) { fallbackNative(); return; }
    if (document.body.classList.contains('pseudo-fs')) setPseudoFs(false);

    let settled = false;
    try {
      const ret = req.call(docEl);
      if (ret && typeof ret.then === 'function') {
        ret.then(() => { settled = true; fsIcon(); })
           .catch(() => { if (!settled) { settled = true; fallbackNative(); } });
      }
    } catch (e) {
      settled = true;
      fallbackNative();
      return;
    }
    // iPad 有的版本会「假装接受」，900ms 内没真的进全屏就算失败
    setTimeout(() => {
      if (settled) return;
      settled = true;
      if (!document.fullscreenElement && !document.webkitFullscreenElement) fallbackNative();
    }, 900);
  }

  $('#pFull').onclick = toggleFull;
  function toggleFull() {
    const doc = document;
    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      const exit = doc.exitFullscreen || doc.webkitExitFullscreen;
      if (exit) { try { exit.call(doc); } catch (e) { /* ignore */ } }
      return;
    }
    if (document.body.classList.contains('pseudo-fs')) { setPseudoFs(false); return; }
    if (drawer.classList.contains('open')) closeDrawer();   // 进全屏先收起选集面板

    if (TOUCH_UI) { setPseudoFs(true); return; }      // 触屏：铺满网页，手势全保留
    const el = player;
    const req = el.requestFullscreen || el.webkitRequestFullscreen;
    if (!req) { setPseudoFs(true); return; }          // 原生不支持 → 直接样式全屏
    let ok = false;
    try {
      const ret = req.call(el);
      if (ret && typeof ret.then === 'function') {
        ret.then(() => { ok = true; fsIcon(); })
           .catch(() => { if (!ok) setPseudoFs(true); });
      }
    } catch (e) {
      setPseudoFs(true);
      return;
    }
    // Safari 上即便返回 undefined 也可能没真的进全屏，1 秒后兜底检查
    setTimeout(() => {
      if (!document.fullscreenElement && !document.webkitFullscreenElement) setPseudoFs(true);
    }, 900);
  }
  /* 系统全屏按钮：触屏设备上显示，点它直接进系统原生全屏 */
  const pNative = $('#pNative');
  if (pNative) {
    pNative.onclick = () => {
      if (document.body.classList.contains('pseudo-fs')) setPseudoFs(false);
      enterNativeFullscreen();
    };
  }
  ['fullscreenchange', 'webkitfullscreenchange'].forEach((ev) => {
    document.addEventListener(ev, () => {
      const on = !!(document.fullscreenElement || document.webkitFullscreenElement);
      document.body.classList.toggle('fs', on);
      document.documentElement.classList.toggle('fs-lock',
        on || document.body.classList.contains('pseudo-fs'));
      if (on) {
        fsIcon();
        if (drawer.classList.contains('open')) closeDrawer();
      } else if (!document.body.classList.contains('pseudo-fs')) fsIcon();
    });
  });
  // 原生视频全屏（长按触发）时同步图标
  ['webkitbeginfullscreen', 'webkitendfullscreen'].forEach((ev) => {
    V.addEventListener(ev, () => fsIcon());
  });

  /* --- 横屏铺满：竖着拿手机看横视频时，把画面转 90° 填满屏幕 --- */
  function updateRotBtn() {
    const btn = $('#pRot');
    if (!btn) return;
    const isLandVideo = V.videoWidth > 0 && V.videoWidth > V.videoHeight;
    const portrait = window.innerHeight >= window.innerWidth;
    // 手机已经横过来了，画面本来就铺满，自动退出旋转态
    if (document.body.classList.contains('land') && !portrait) {
      document.body.classList.remove('land');
    }
    const inFull = document.body.classList.contains('land');
    btn.classList.toggle('hidden', !(isLandVideo && (portrait || inFull)));
  }
  $('#pRot').onclick = () => {
    const on = document.body.classList.toggle('land');
    updateRotBtn();
    showUI();
    toast(on ? '横屏铺满：左右滑切集、上下滑拖进度，再点一次这个按钮还原' : '已还原竖屏', 2200);
  };
  V.addEventListener('loadedmetadata', updateRotBtn);
  window.addEventListener('resize', updateRotBtn);
  window.addEventListener('orientationchange', () => setTimeout(updateRotBtn, 300));

  /* --- UI 自动隐藏 --- */
  function showUI(sticky) {
    player.classList.remove('hide-ui');
    clearTimeout(S.hideTimer);
    // 触屏设备一律不自动隐藏，按钮常驻（打开视频不用先划一下）；
    // 但「横屏铺满（旋转态）」是沉浸观看，允许自动隐藏，点一下画面再唤出
    const land = document.body.classList.contains('land');
    if (!sticky && !V.paused && (!TOUCH_UI || land)) {
      S.hideTimer = setTimeout(() => player.classList.add('hide-ui'), 3000);
    }
  }
  player.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse') showUI();
  });

  let toastTimer = 0;
  function toast(msg, ms) {
    const el = $('#pToast');
    el.textContent = msg;
    el.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('on'), ms || 2200);
  }

  /* --- 音画同步：Safari 的音频时钟会在下面这些操作后跑偏 ---
     ① 反复写 currentTime（手势拖进度、长按快退的定时回退）
     ② playbackRate 来回改（长按 2x/3x/4x）
     ③ 解码卡顿（waiting/stalled）之后恢复
     这几下会把音频管线和画面时间戳错开，表现就是“看着看着不同步，刷新才好”。
     对策：把①的次数压到最低，并在②③之后做一次很轻的重新对齐
     （pause + play 会重建音频管线，两条时钟回到同一个位置，画面不跳、几乎无感）。 */
  let resyncTimer = 0;
  function softResync(delay) {
    if (V.paused) return;
    clearTimeout(resyncTimer);
    resyncTimer = setTimeout(() => {
      if (V.paused) return;              // 期间用户自己暂停了，就别动
      V.pause();
      setTimeout(() => { V.play().catch(() => { }); }, 40);
    }, delay == null ? 120 : delay);
  }

  /* 卡顿恢复后补一次对齐：卡顿是音画最容易错位的时刻 */
  let stallAt = 0;
  V.addEventListener('waiting', () => { if (!V.paused) stallAt = Date.now(); });
  V.addEventListener('stalled', () => { if (!V.paused) stallAt = Date.now(); });
  V.addEventListener('playing', () => {
    if (stallAt && Date.now() - stallAt > 900) {
      stallAt = 0;
      softResync(700);
    }
  });
  let g = null, tapTimer = 0, lastTap = 0;
  const gesture = $('#gesture');

  /* 长按快退：浏览器不支持负倍速，用定时回退 currentTime 实现。
     每 100ms 写一次 currentTime 是音画不同步的头号元凶（Safari 的音频管线
     每次都重排），所以拉到 240ms 一次、单步相应放大，速度不变但写入次数降 60%。 */
  let rewTimer = 0;
  function startRewind() {
    stopRewind();
    if (!V.paused) V.pause();
    player.classList.add('rewind');
    rewTimer = setInterval(() => {
      if (!V.duration) return;
      const step = 0.6 * holdRate;             // 每 240ms 后退的秒数
      V.currentTime = Math.max(0, Math.min(V.duration - 0.05, V.currentTime - step));
      updateTime();
    }, 240);
  }
  function stopRewind() {
    if (rewTimer) { clearInterval(rewTimer); rewTimer = 0; }
    player.classList.remove('rewind');
  }

  function endHold() {
    stopRewind();
    V.playbackRate = S.rate;
    $('#rateChip').classList.remove('on');
    const wasPlaying = g ? g.wasPlaying : false;
    g = null;
    if (wasPlaying) {
      V.play().catch(() => { });
      softResync(260);          // 倍速/回退之后对齐一次
    }
  }

  /* iOS 长按会弹系统菜单 / 放大镜，屏蔽掉，长按才专用于加速 */
  ['contextmenu', 'selectstart'].forEach((ev) => {
    player.addEventListener(ev, (e) => e.preventDefault());
    V.addEventListener(ev, (e) => e.preventDefault());
  });

  /* 上下滑切集：像短视频那样，手指拖动画面跟着走，松手超过阈值就翻上/下一集 */
  const SLIDE_MIN = 58;          // 至少滑这么多像素才算翻页
  const SLIDE_RATIO = 0.16;      // 或者超过画面高度的 16%
  let sliding = false;

  function slideClear(ms) {
    setTimeout(() => {
      player.style.transition = '';
      player.style.transform = '';
      player.style.opacity = '';
    }, ms || 0);
  }
  function slideBack() {
    player.style.transition = 'transform .26s cubic-bezier(.22,.7,.35,1), opacity .26s';
    player.style.transform = 'translateY(0)';
    player.style.opacity = '1';
    slideClear(280);
  }
  function slideTo(dir) {          // dir = 1 下一集（向上翻），-1 上一集
    if (sliding || switching) return;
    const target = S.idx + dir;
    if (target < 0 || target >= S.playlist.length) { slideBack(); return; }
    sliding = true;
    let fromY = 0;
    const tf = getComputedStyle(player).transform;
    if (tf && tf !== 'none') {
      const m3 = tf.match(/matrix3d\(([^)]+)\)/);
      const m = tf.match(/matrix\(([^)]+)\)/);
      if (m3) fromY = parseFloat(m3[1].split(',')[13]) || 0;
      else if (m) fromY = parseFloat(m[1].split(',')[5]) || 0;
    }
    player.style.transition = 'none';
    player.style.transform = '';
    player.style.opacity = '1';
    switchTo(target, dir, fromY);
    setTimeout(() => {
      sliding = false;
      player.style.transition = '';
      player.style.transform = '';
      player.style.opacity = '1';
    }, 760);
  }

  gesture.addEventListener('pointerdown', (e) => {
    if (!S.current || sliding || switching) return;
    if (drawer.classList.contains('open')) { closeDrawer(); return; }  // 面板开着时，点画面就收起
    g = { x: e.clientX, y: e.clientY, t: Date.now(), dy: 0, dx: 0, moved: false, held: false,
          id: e.pointerId, axis: '', vx: 0, vy: 0, lastX: e.clientX, lastY: e.clientY,
          lastT: Date.now(), land: document.body.classList.contains('land'),
          startT: 0, dur: 0, target: null };
    gesture.setPointerCapture(e.pointerId);
    const px = e.clientX;
    g.longTimer = setTimeout(() => {
      if (!g || g.moved) return;
      const r = player.getBoundingClientRect();
      const back = (px - r.left) < r.width / 2;      // 左半边 = 快退，右半边 = 快进
      g.held = true;
      g.wasPlaying = !V.paused;
      if (back) {
        $('#rateChip').textContent = holdRate + 'x 快退中';
        $('#rateChip').classList.add('on');
        startRewind();
      } else {
        V.playbackRate = holdRate;
        $('#rateChip').textContent = holdRate + 'x 快进中';
        $('#rateChip').classList.add('on');
      }
    }, 480);
  });

  gesture.addEventListener('pointermove', (e) => {
    if (!g) return;
    g.dx = e.clientX - g.x;
    g.dy = e.clientY - g.y;
    const now = Date.now();
    if (now > g.lastT) {
      g.vx = (e.clientX - g.lastX) / (now - g.lastT);
      g.vy = (e.clientY - g.lastY) / (now - g.lastT);
      g.lastT = now;
    }
    g.lastX = e.clientX;
    g.lastY = e.clientY;

    // 旋转铺满（land）时画面转了 90°，手指的横竖要对应过来：
    // 物理右滑 = 画面里向上（下一集），物理下滑 = 画面里向右（快进）
    const ldx = g.land ? g.dy : g.dx;
    const ldy = g.land ? -g.dx : g.dy;

    if (!g.axis && (Math.abs(ldy) > 9 || Math.abs(ldx) > 16)) {
      g.moved = true;
      clearTimeout(g.longTimer);
      g.axis = Math.abs(ldy) > Math.abs(ldx) * 1.2 ? 'y' : 'x';
      if (g.axis === 'x') {
        g.startT = V.currentTime || 0;
        g.dur = isFinite(V.duration) && V.duration > 0 ? V.duration : 0;
        player.classList.remove('hide-ui');
        clearTimeout(S.hideTimer);
      }
    }
    if (g.held) return;

    if (g.axis === 'y') {
      let d = ldy;
      const atLast = S.idx >= S.playlist.length - 1;
      const atFirst = S.idx <= 0;
      // 到边界了：只给一点阻尼，不让人把画面拉走
      if ((d < 0 && atLast) || (d > 0 && atFirst)) d *= 0.3;
      player.style.transition = 'none';
      player.style.transform = `translateY(${d}px)`;
      player.style.opacity = String(Math.max(.75, 1 - Math.abs(d) / (window.innerHeight * 4)));
      return;
    }

    /* 左右滑 = 拖进度条：整屏横跨 = 设定的 1/3/5/8 分钟，避免一划跳几十分钟 */
    const dur = g.dur || (isFinite(V.duration) && V.duration > 0 ? V.duration : 0);
    if (g.axis === 'x' && dur) {
      if (!g.dur) { g.dur = dur; g.startT = V.currentTime || 0; }
      const span = (g.land ? player.clientHeight : player.clientWidth) || 900;
      const perPx = seekStep / span;                 // 像素 → 秒
      let ds = Math.max(-seekStep, Math.min(seekStep, ldx * perPx));
      let target = g.startT + ds;
      target = Math.max(0, Math.min(g.dur - 0.05, target));
      g.target = target;
      if (now - (g.lastSeek || 0) > 160) {
        g.lastSeek = now;
        V.currentTime = target;
        updateTime();
        const delta = target - g.startT;
        toast((delta >= 0 ? '快进 +' : '快退 ') + fmt(Math.abs(delta)) + ' → ' + fmt(target), 1200);
      }
    }
  });

  gesture.addEventListener('pointerup', (e) => {
    if (!g) return;
    clearTimeout(g.longTimer);
    if (g.held) { endHold(); return; }

    if (g.axis === 'x' && g.target != null) {
      V.currentTime = g.target;
      updateTime();
      const delta = g.target - g.startT;
      toast((delta >= 0 ? '快进到 ' : '快退到 ') + fmt(g.target), 1600);
      g = null;
      showUI(true);
      return;
    }

    const ldx = g.land ? g.dy : g.dx;
    const ldy = g.land ? -g.dx : g.dy;
    const lvy = g.land ? -g.vx : g.vy;

    if (g.axis === 'y' && !sliding) {
      const h = player.clientHeight || window.innerHeight;
      const thr = Math.max(SLIDE_MIN, h * SLIDE_RATIO);
      const fast = Math.abs(lvy) > 0.7 && Math.abs(ldy) > 26;   // 快速一甩也算
      const up = ldy < 0;
      const pass = Math.abs(ldy) > thr || fast;
      const canNext = S.idx < S.playlist.length - 1;
      const canPrev = S.idx > 0;
      if (pass && ((up && canNext) || (!up && canPrev))) {
        g = null;
        slideTo(up ? 1 : -1);
        return;
      }
      if (pass && up && !canNext) toast('已经是最后一集了');
      if (pass && !up && !canPrev) toast('已经是第一集了');
      g = null;
      slideBack();
      return;
    }
    player.style.transform = '';
    player.style.opacity = '';
    if (g.moved) { g = null; return; }
    // 点击 / 双击
    const now = Date.now();
    const w = player.clientWidth;
    const x = e.clientX - player.getBoundingClientRect().left;
    if (now - lastTap < 260) {
      clearTimeout(tapTimer);
      lastTap = 0;
      if (x < w / 3) { seekBy(-10); zap('left'); }
      else if (x > w * 2 / 3) { seekBy(10); zap('right'); }
      else playPause();
      g = null;
      return;
    }
    lastTap = now;
    tapTimer = setTimeout(() => {
      // 旋转铺满且控制栏已隐藏时，点一下先把按钮唤出来，不打断播放
      if (document.body.classList.contains('land') && player.classList.contains('hide-ui')) {
        showUI(true);
        lastTap = 0;
        return;
      }
      playPause();
      showUI();
      lastTap = 0;
    }, 230);
    g = null;
  });

  gesture.addEventListener('pointercancel', () => {
    if (!g) return;
    clearTimeout(g.longTimer);
    if (g.axis === 'y') { g = null; slideBack(); return; }
    if (g.axis === 'x' && g.target != null) { V.currentTime = g.target; updateTime(); }
    player.style.transform = '';
    player.style.opacity = '';
    if (g.held) endHold(); else g = null;
  });

  function zap(side) {
    const el = side === 'left' ? $('#zapL') : $('#zapR');
    el.classList.add('on');
    setTimeout(() => el.classList.remove('on'), 420);
  }

  /* --- 滚轮切集 --- */
  let wheelAcc = 0, wheelLock = 0;
  stage.addEventListener('wheel', (e) => {
    if (!S.current) return;
    if ($('#drawer').classList.contains('open')) return;
    const now = Date.now();
    if (now < wheelLock) return;
    wheelAcc += e.deltaY;
    if (Math.abs(wheelAcc) > 56) {
      const dir = wheelAcc > 0 ? 1 : -1;
      wheelAcc = 0;
      wheelLock = now + 700;
      if (dir > 0) nextEp(false); else prevEp();
    }
  }, { passive: true });

  /* --- 媒体会话 --- */
  function updateMediaSession(item) {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: stem(item.name),
        artist: item.folder || S.cfg.rootName,
        album: S.cfg.rootName,
        artwork: [],
      });
      navigator.mediaSession.setActionHandler('play', () => V.play());
      navigator.mediaSession.setActionHandler('pause', () => V.pause());
      navigator.mediaSession.setActionHandler('previoustrack', () => prevEp());
      navigator.mediaSession.setActionHandler('nexttrack', () => nextEp(false));
      navigator.mediaSession.setActionHandler('seekbackward', () => seekBy(-10));
      navigator.mediaSession.setActionHandler('seekforward', () => seekBy(10));
    } catch (e) { /* ignore */ }
  }

  /* --- 常亮 --- */
  let wake = null;
  async function wantWake() {
    try {
      if (wake || !('wakeLock' in navigator)) return;
      wake = await navigator.wakeLock.request('screen');
      wake.addEventListener('release', () => { wake = null; });
    } catch (e) { wake = null; }
  }
  function releaseWake() {
    try { if (wake) { wake.release(); wake = null; } } catch (e) { /* ignore */ }
  }

  /* ================= 全局事件 ================= */
  function bindGlobal() {
    document.addEventListener('keydown', (e) => {
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      if (!S.current) return;
      const k = e.key;
      if (k === ' ' || k === 'k') { e.preventDefault(); playPause(); showUI(); }
      else if (k === 'ArrowLeft') { e.preventDefault(); seekBy(-10); }
      else if (k === 'ArrowRight') { e.preventDefault(); seekBy(10); }
      else if (k === 'ArrowUp') { e.preventDefault(); setVol(V.volume + 0.1); }
      else if (k === 'ArrowDown') { e.preventDefault(); setVol(V.volume - 0.1); }
      else if (k === 'PageUp') { e.preventDefault(); prevEp(); }
      else if (k === 'PageDown') { e.preventDefault(); nextEp(false); }
      else if (k === 'f' || k === 'F') { e.preventDefault(); toggleFull(); }
      else if (k === 'm' || k === 'M') { toggleMute(); }
      else if (k === 'Escape') {
        if ($('#drawer').classList.contains('open')) closeDrawer();
        else if (document.body.classList.contains('searching')) exitSearch();
        else if ($('#lanSheet').classList.contains('open')) $('#lanClose').click();
        else if (S.current && !document.fullscreenElement) closePlayer();
      }
    });

    function setVol(v) {
      v = Math.max(0, Math.min(1, v));
      S.vol = v; V.volume = v; V.muted = v === 0;
      $('#pVol').value = v;
      localStorage.setItem('vong.vol', String(v));
      toast('音量 ' + Math.round(v * 100) + '%', 1200);
    }

    window.addEventListener('beforeunload', () => saveProgress(true));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) saveProgress(true);
      else if (!V.paused) wantWake();
    });
    window.addEventListener('popstate', (e) => {
      const st = (e.state || {});
      if (st.v) {
        const path = st.v;
        if (path !== (S.current && S.current.path)) playPath(path, { push: false });
        return;
      }
      if (S.current && document.body.classList.contains('is-playing')) closePlayer();
      openDir(st.p || '', { push: false });
    });

    // 侧栏拖拽调宽
    const dragger = $('#dragger');
    let dx = 0, startW = 0, dragging2 = false;
    dragger.addEventListener('pointerdown', (e) => {
      dragging2 = true; startW = $('#side').getBoundingClientRect().width;
      dx = e.clientX; dragger.setPointerCapture(e.pointerId);
      document.body.style.cursor = 'col-resize';
    });
    dragger.addEventListener('pointermove', (e) => {
      if (!dragging2) return;
      const w = Math.max(200, Math.min(420, startW + e.clientX - dx));
      document.documentElement.style.setProperty('--side-w', w + 'px');
      localStorage.setItem('vong.sidew', String(w));
    });
    dragger.addEventListener('pointerup', () => { dragging2 = false; document.body.style.cursor = ''; });
    const sw = localStorage.getItem('vong.sidew');
    if (sw) document.documentElement.style.setProperty('--side-w', sw + 'px');

    // 分享 / 局域网
    const openLan = () => {
      const url = (S.cfg.lan && S.cfg.lan[0]) || S.cfg.local;
      $('#lanUrl').textContent = url;
      const others = (S.cfg.lan || []).slice(1);
      $('#lanAlt').innerHTML = others.length
        ? '其他地址：' + others.map(esc).join(' · ')
        : '手机与电脑需连接同一个 WiFi / 局域网';
      if (S.cfg.qr) {
        $('#qrImg').src = '/qr.png?text=' + enc(url) + '&t=' + Date.now();
        $('.qr-wrap').style.display = '';
      } else {
        $('.qr-wrap').style.display = 'none';
      }
      $('#lanSheet').classList.add('open');
    };
    $('#lanBtn').onclick = openLan;
    $('#btnShare').onclick = openLan;
    $('#lanClose').onclick = () => $('#lanSheet').classList.remove('open');
    $('#lanCopy').onclick = async () => {
      const txt = $('#lanUrl').textContent;
      try {
        if (navigator.clipboard) await navigator.clipboard.writeText(txt);
        else throw new Error('no');
        toast('已复制：' + txt);
      } catch (e) {
        // 退路：选中文本
        const r = document.createRange();
        r.selectNodeContents($('#lanUrl'));
        const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
        toast('长按上面地址复制');
      }
    };
    $('#btnRescan').onclick = async () => {
      await fetch('/api/rescan', { method: 'POST', body: '{}' });
      await loadProgress();
      await openDir(S.dir, { push: false, keep: true });
      toast('已重新扫描目录');
    };
    const sideBtn = $('#btnSide');
    if (sideBtn) sideBtn.onclick = toggleSide;
  }

  function toggleSide() {
    const s = $('#side');
    s.classList.toggle('collapsed');
    $('#dragger').classList.toggle('hidden', s.classList.contains('collapsed'));
  }

  // 主界面点空白处收起搜索
  $('#lanSheet').addEventListener('click', (e) => {
    if (e.target.id === 'lanSheet') $('#lanClose').click();
  });

  /* ================= 卡片宽度（滑块 + 记住上次） ================= */
  // 高度固定，只调宽度：卡片越窄，一行放得越多
  const CW_MIN = 110, CW_MAX = 340, CW_DEF = 150, CW_KEY = 'vong.cwidth';
  let cwVal = CW_DEF, cwRaf = 0;

  function syncCols() {
    const g = $('#grid');
    if (!g) return 0;
    const tpl = getComputedStyle(g).gridTemplateColumns || '';
    const cols = tpl.split(' ').filter(Boolean).length;
    const cc = $('#ratioCols');
    if (cc) cc.textContent = cols ? cols + '列' : '';
    return cols;
  }

  function applyWidth(w, save) {
    w = Number(w);
    if (!isFinite(w) || w <= 0) w = CW_DEF;
    w = Math.round(Math.min(CW_MAX, Math.max(CW_MIN, w)));
    cwVal = w;
    document.documentElement.style.setProperty('--cmin', w + 'px');
    const el = $('#ratioRange'), lab = $('#ratioVal');
    if (el) el.value = w;
    if (lab) lab.textContent = w + 'px';
    if (save) { try { localStorage.setItem(CW_KEY, String(w)); } catch (e) { /* 隐私模式忽略 */ } }
    syncCols();
    return w;
  }

  function bindWidth() {
    let saved = NaN;
    try { saved = parseFloat(localStorage.getItem(CW_KEY) || ''); } catch (e) { /* ignore */ }
    applyWidth(isFinite(saved) ? saved : CW_DEF, false);

    const el = $('#ratioRange'), ctl = $('#ratioCtl'), lab = $('#ratioVal');
    if (!el) return;
    const onSlide = () => applyWidth(el.value, true);
    el.addEventListener('input', onSlide);      // 拖动时实时重排
    el.addEventListener('change', onSlide);
    const reset = (e) => { e.preventDefault(); applyWidth(CW_DEF, true); };
    if (lab) lab.addEventListener('dblclick', reset);
    if (ctl) ctl.addEventListener('dblclick', (e) => { if (e.target !== el) reset(e); });

    // 面板宽度变了（开/关播放器、拖分隔条、改窗口）只更新列数显示
    const relax = () => {
      if (cwRaf) return;
      cwRaf = requestAnimationFrame(() => { cwRaf = 0; syncCols(); });
    };
    if (window.ResizeObserver) {
      const grid = $('#grid');
      if (grid) new ResizeObserver(relax).observe(grid);
    }
    window.addEventListener('resize', relax);
  }

  window.VONG = { S, V, playPath, loadIndex, nextEp, prevEp, openDir, thumbURL,
    applyWidth, syncCols, markCurrent,
    el: { player, stage, player2: null } };
  bindWidth();
  boot();
})();

