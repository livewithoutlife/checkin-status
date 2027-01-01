/* 每日自动签到 · 运行看板 v3.8 —— 纯静态前端：读取 status/*.json 并渲染（桌面 Bento + 手机方案 I 极简大排版 / 顶部分页 / 独立详情 / 标题随机标语 / 状态请求超时重试与失败保留上次数据） */
(function () {
  'use strict';

  var PROJECTS = [
    { id: 'trae', name: 'TRAE 每日签到', sub: 'Trae CN 每日签到 · GitHub Actions 定时', mark: 'T', markClass: 'mark-trae', repo: 'https://github.com/livewithoutlife/trae-daily-checkin', reloginUrl: 'https://github.com/livewithoutlife/trae-daily-checkin/actions/workflows/relogin.yml', scanApp: '豆包 / 飞书 App', scanTip: '截图上方二维码 → 打开豆包或飞书 App「扫一扫」→ 相册选图 → 确认授权（若出现授权按钮会自动点）' },
    { id: 'doubao', name: '豆包每日签到', sub: '豆包「天天领额度」· GitHub Actions 定时', mark: '豆', markClass: 'mark-doubao', repo: 'https://github.com/livewithoutlife/doubao-daily-checkin', reloginUrl: 'https://github.com/livewithoutlife/doubao-daily-checkin/actions/workflows/relogin.yml', scanApp: '豆包 App', scanTip: '截图上方二维码 → 打开豆包 App「扫一扫」→ 相册选图（请用原本签到的那个豆包账号）' },
    { id: 'workbuddy', name: 'WorkBuddy 每日签到', sub: 'WorkBuddy 每日签到领积分 · GitHub Actions 定时', mark: 'W', markClass: 'mark-workbuddy', repo: 'https://github.com/livewithoutlife/workbuddy-daily-checkin', reloginUrl: 'https://github.com/livewithoutlife/workbuddy-daily-checkin/actions/workflows/relogin.yml', scanApp: '微信', scanTip: '截图上方二维码 → 打开微信「扫一扫」→ 相册选图 → 确认登录（用你平时登录 WorkBuddy 的微信）' }
  ];
  var STATUS_OWNER = 'livewithoutlife';
  var STATUS_REPO = 'checkin-status';
  var RAW_BASE = 'https://raw.githubusercontent.com/' + STATUS_OWNER + '/' + STATUS_REPO + '/main/';
  var RELOGIN_POLL_MS = 1500;
  var SHORT_NAMES = { trae: 'TRAE', doubao: '豆包', workbuddy: 'WorkBuddy' };
  var SHORT_SUBS = { trae: '每日签到 · 积分奖励', doubao: '每日签到 · 奖励额度', workbuddy: '每日签到 · 积分奖励' };
  // 各仓库 GitHub Actions 的 cron（换算为北京时间分钟数），用于“下次自动运行”面板
  var SCHEDULES = {
    trae: [8 * 60 + 30, 10 * 60 + 30, 12 * 60 + 30, 14 * 60 + 30, 16 * 60 + 30, 18 * 60 + 30, 20 * 60 + 30, 22 * 60 + 30],
    doubao: [5, 35, 8 * 60 + 30],
    workbuddy: [10, 40, 8 * 60 + 40]
  };

  var STATE_META = {
    success: { pill: '签到成功', tone: 'green' },
    already: { pill: '今日已签到', tone: 'green' },
    pending: { pill: '今日待签到', tone: 'blue' },
    skipped: { pill: '今日已处理', tone: 'green' },
    error: { pill: '运行异常', tone: 'red' },
    rate_limited: { pill: '接口限流', tone: 'amber' },
    auth_expired: { pill: '登录已过期', tone: 'red' },
    no_task: { pill: '无签到任务', tone: 'amber' },
    disabled: { pill: '活动未开放', tone: 'amber' },
    none: { pill: '暂无数据', tone: 'gray' },
    unknown: { pill: '未知状态', tone: 'gray' }
  };

  var REFRESH_MS = 60000;
  var STALE_HOURS = 26;
  var STATUS_FETCH_TIMEOUT_MS = 8000;
  var STATUS_FETCH_ATTEMPTS = 3;
  var STATUS_RETRY_DELAY_MS = 600;
  var WEATHER_FETCH_TIMEOUT_MS = 10000;
  var WEATHER_FETCH_ATTEMPTS = 2;

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  function setText(id, text) {
    var el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  function fmtTime(iso, withSeconds) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    try {
      var parts = new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: withSeconds ? '2-digit' : undefined, hour12: false
      }).formatToParts(d);
      var m = {};
      parts.forEach(function (p) { m[p.type] = p.value; });
      var or = m.hour === '24' ? '00' : m.hour;
      return m.year + '-' + m.month + '-' + m.day + ' ' + or + ':' + m.minute + (withSeconds ? ':' + m.second : '');
    } catch (e) {
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    }
  }

  function fmtTrigger(t) {
    var s = String(t || '').toLowerCase();
    if (!s) return '自动触发';
    if (s.indexOf('schedule') >= 0) return '定时触发';
    if (s.indexOf('dispatch') >= 0 || s.indexOf('manual') >= 0) return '手动触发';
    if (s.indexOf('cli') >= 0) return '本机运行';
    if (s.indexOf('cron') >= 0) return '定时触发';
    return String(t);
  }

  function svgExternal() {
    return '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h7v7"/><path d="M13 3L5 11"/><path d="M11 9v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h3"/></svg>';
  }

  function unitFromLabel(label) {
    var str = String(label || '');
    if (str.indexOf('额度') >= 0) return '额度';
    if (str.indexOf('积分') >= 0) return '积分';
    return '';
  }

  function isPlainNumberish(v) {
    return /^[+\-]?\d[\d,.]*$/.test(String(v == null ? '' : v).trim());
  }

  function parseMetricNumber(v) {
    if (typeof v === 'number' && isFinite(v)) return v;
    var str = String(v == null ? '' : v).replace(/[,+\s]/g, '');
    if (!/^-?\d+(\.\d+)?$/.test(str)) return null;
    var n = Number(str);
    return isFinite(n) ? n : null;
  }

  function fmtNum(n) {
    if (n == null || !isFinite(n)) return '—';
    var val = Math.round(n * 100) / 100;
    return String(val).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function cstParts(ms) {
    var d = new Date((ms == null ? Date.now() : ms) + 8 * 3600 * 1000);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), min: d.getUTCMinutes(), wd: d.getUTCDay() };
  }

  /* ------------------------- 标题随机标语 ------------------------- */
  var SLOGAN_DAY = [
    ['今日祈愿，', '已结算'],
    ['今天，', '如你所愿吗？'],
    ['今日份阳光，', '已到账'],
    ['要不要', '许个愿？'],
    ['你好！', '世界！'],
    ['已捕捉一只', '认真的人类！'],
    ['愿望已受理，', '请保持期待']
  ];
  var SLOGAN_NIGHT = [
    ['星星', '还没下班'],
    ['今日份晚霞，', '已签收'],
    ['明日好运，', '正在预载'],
    ['给认真的', '今天盖章']
  ];
  var sloganState = { period: '', index: -1, text: '', swapTimer: 0, spinTimer: 0, enterTimer: 0 };

  // 白天（05:00–17:59）与晚上（18:00–04:59）使用两组标语，按北京时间切换
  function sloganPeriod(ms) {
    var h = cstParts(ms).h;
    return h >= 5 && h < 18 ? 'day' : 'night';
  }

  function sloganPool(period) {
    return period === 'night' ? SLOGAN_NIGHT : SLOGAN_DAY;
  }

  function sloganTargets() {
    var list = [];
    var heroText = document.getElementById('hero-slogan-text');
    var heroTitle = document.getElementById('hero-title');
    if (heroText && heroTitle) {
      list.push({ title: heroTitle, text: heroText, btn: document.getElementById('hero-slogan-btn') });
    }
    var mText = document.getElementById('m-slogan-text');
    var mTitle = document.getElementById('m-checkin-title');
    if (mText && mTitle) {
      list.push({ title: mTitle, text: mText, btn: document.getElementById('m-slogan-btn') });
    }
    return list;
  }

  function pickSloganIndex(pool, avoid) {
    var idx = Math.floor(Math.random() * pool.length);
    if (pool.length > 1 && idx === avoid) {
      idx = (idx + 1 + Math.floor(Math.random() * (pool.length - 1))) % pool.length;
    }
    return idx;
  }

  function sloganText(entry) {
    return entry.join('');
  }

  function applySlogan(entry) {
    var text = sloganText(entry);
    var html = '';
    for (var i = 0; i < entry.length; i += 1) {
      html += '<span class="slogan-chunk">' + esc(entry[i]) + '</span>';
    }
    var targets = sloganTargets();
    for (var j = 0; j < targets.length; j += 1) {
      targets[j].text.innerHTML = html;
      targets[j].title.classList.toggle('is-long', text.length > 8);
    }
  }

  function animateSloganIn() {
    if (sloganState.enterTimer) { clearTimeout(sloganState.enterTimer); sloganState.enterTimer = 0; }
    var targets = sloganTargets();
    for (var i = 0; i < targets.length; i += 1) {
      var t = targets[i];
      t.text.classList.remove('is-leaving');
      t.text.classList.remove('is-entering');
      void t.text.offsetWidth;
      t.text.classList.add('is-entering');
    }
    sloganState.enterTimer = window.setTimeout(function () {
      sloganState.enterTimer = 0;
      var list = sloganTargets();
      for (var j = 0; j < list.length; j += 1) list[j].text.classList.remove('is-entering');
    }, 440);
  }

  function spinSloganButtons() {
    var targets = sloganTargets();
    for (var i = 0; i < targets.length; i += 1) {
      var btn = targets[i].btn;
      if (!btn) continue;
      btn.classList.remove('is-spinning');
      void btn.offsetWidth;
      btn.classList.add('is-spinning');
    }
    if (sloganState.spinTimer) clearTimeout(sloganState.spinTimer);
    sloganState.spinTimer = window.setTimeout(function () {
      sloganState.spinTimer = 0;
      var list = sloganTargets();
      for (var j = 0; j < list.length; j += 1) if (list[j].btn) list[j].btn.classList.remove('is-spinning');
    }, 560);
  }

  function switchSlogan(manual) {
    var period = sloganPeriod();
    if (period !== sloganState.period) {
      sloganState.period = period;
      sloganState.index = -1;
    }
    var pool = sloganPool(period);
    var idx = pickSloganIndex(pool, sloganState.index);
    var nextEntry = pool[idx];
    var nextText = sloganText(nextEntry);
    var targets = sloganTargets();
    if (sloganState.swapTimer) { clearTimeout(sloganState.swapTimer); sloganState.swapTimer = 0; }
    for (var i = 0; i < targets.length; i += 1) {
      targets[i].text.classList.remove('is-entering');
      targets[i].text.classList.remove('is-leaving');
    }
    if (manual) spinSloganButtons();
    var commit = function () {
      sloganState.index = idx;
      sloganState.text = nextText;
      applySlogan(nextEntry);
      animateSloganIn();
    };
    if (reduceMotion || !sloganState.text) { commit(); return; }
    for (var j = 0; j < targets.length; j += 1) {
      void targets[j].text.offsetWidth;
      targets[j].text.classList.add('is-leaving');
    }
    sloganState.swapTimer = window.setTimeout(function () {
      sloganState.swapTimer = 0;
      commit();
    }, manual ? 145 : 150);
  }

  function syncSloganPeriod() {
    if (!sloganState.period) return;
    if (sloganPeriod() !== sloganState.period) switchSlogan(false);
  }

  function initSlogans() {
    var btns = [document.getElementById('hero-slogan-btn'), document.getElementById('m-slogan-btn')];
    for (var i = 0; i < btns.length; i += 1) {
      if (!btns[i]) continue;
      btns[i].addEventListener('click', function () { switchSlogan(true); });
    }
    switchSlogan(false);
    window.addEventListener('pageshow', function (ev) { if (ev.persisted) switchSlogan(false); });
  }

  function fmtShortTime(iso) {
    if (!iso) return '—';
    var full = fmtTime(iso, false);
    var parts = String(full).split(' ');
    if (parts.length < 2 || !/^\d{4}-\d{2}-\d{2}$/.test(parts[0])) return full;
    var now = cstParts();
    var today = now.y + '-' + pad(now.m) + '-' + pad(now.d);
    var hm = parts[1].slice(0, 5);
    if (parts[0] === today) return '今天 ' + hm;
    return parts[0].slice(5) + ' ' + hm;
  }

  function fmtClockShort(iso) {
    if (!iso) return '—';
    var full = fmtTime(iso, false);
    var parts = String(full).split(' ');
    return parts.length > 1 ? parts[1].slice(0, 5) : full;
  }

  function renderHeroDate() {
    var p = cstParts();
    var wdCn = ['日', '一', '二', '三', '四', '五', '六'][p.wd];
    var wdEn = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'][p.wd];
    setText('hero-date-pill', p.m + ' 月 ' + p.d + ' 日 · 周' + wdCn);
    setText('hero-date-en', wdEn + ' · ' + p.y + '.' + pad(p.m) + '.' + pad(p.d));
  }

  function svgRefresh() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v5h-5"/></svg>';
  }

  function isDoneState(state) {
    return state === 'success' || state === 'already' || state === 'skipped';
  }

  function shortMetricLabel(label) {
    var str = String(label || '');
    if (str.indexOf('连续') >= 0) return '连续';
    if (str.indexOf('额外') >= 0) return '额外';
    if (str.indexOf('余额') >= 0) return '余额';
    if (str.indexOf('累计') >= 0) return '累计';
    return str;
  }

  function formatMetricValue(v) {
    var str = String(v == null ? '' : v).trim();
    var n = parseMetricNumber(str);
    if (n != null && /^\d[\d,.]*$/.test(str) && str.replace(/[^\d]/g, '').length >= 4) return fmtNum(n);
    return str;
  }

  function buildCardModel(p, data) {
    var state = (data && data.today && data.today.state) || (data ? 'unknown' : 'none');
    var meta = STATE_META[state] || STATE_META.unknown;
    var tone = meta.tone || 'gray';
    var name = (data && data.name) || p.name;
    var displayName = SHORT_NAMES[p.id] || String(name).replace('每日签到', '') || name;
    var sub = SHORT_SUBS[p.id] || (data && data.tagline) || p.sub;
    var repo = (data && data.repo) || p.repo;
    var pillText = meta.pill;
    if (state === 'none' && !data) pillText = '加载失败';
    var headline = (data && data.today && (data.today.headline || data.today.message)) || (data ? '今日状态待更新' : '暂时无法获取状态');
    var message = (data && data.today && data.today.message) || (data ? '' : '状态文件读取失败，稍后会自动重试；请检查网络或 Pages 是否正常。');
    var metrics = (data && Array.isArray(data.metrics) && data.metrics.length) ? data.metrics.slice(0, 3) : [];
    while (metrics.length < 3) metrics.push({ label: '—', value: '—' });
    var main = metrics[0];
    var mainLabel = main.label || '今日状态';
    var mainValue = main.value || '—';
    var unit = unitFromLabel(mainLabel);
    var showUnit = !!unit && isPlainNumberish(mainValue);
    var note = message || headline || '';
    var tiles = metrics.slice(1, 3);
    if (tiles.length === 2 && String(tiles[1].label || '').indexOf('连续') >= 0 && String(tiles[0].label || '').indexOf('连续') < 0) tiles = [tiles[1], tiles[0]];
    var lastRun = (data && data.lastRun) || null;
    var chips = [];
    if (data) {
      if (lastRun && lastRun.ok === false) chips.push({ cls: 'bad', text: '本次结果：' + (lastRun.label || '失败') });
      if (data.auth) {
        if (data.auth.ok === false) chips.push({ cls: 'bad', text: '登录已过期 · 需重新扫码' });
        else if (data.auth.ok === true) chips.push({ cls: 'ok', text: '登录有效' });
      }
      if (typeof data.accounts === 'number' && data.accounts > 0) chips.push({ cls: '', text: '账号数 ' + data.accounts });
    }
    var shortStats = [];
    if (data) {
      tiles.forEach(function (mt) {
        if (!mt || !mt.label || mt.label === '—') return;
        var shortVal = formatMetricValue(mt.value);
        if (!shortVal || shortVal === '—') return;
        shortStats.push(shortMetricLabel(mt.label) + ' ' + shortVal);
      });
    }
    return {
      p: p, data: data, state: state, meta: meta, tone: tone, name: name, displayName: displayName,
      sub: sub, repo: repo, pillText: pillText, headline: headline, message: message, metrics: metrics,
      mainLabel: mainLabel, mainValue: mainValue, unit: unit, showUnit: showUnit, note: note,
      lastRun: lastRun, chips: chips, tiles: tiles, shortStats: shortStats
    };
  }

  function chipsHtml(chips) {
    if (!chips || !chips.length) return '';
    return chips.map(function (c) { return '<span class="chip ' + esc(c.cls || '') + '">' + esc(c.text) + '</span>'; }).join('');
  }

  function cardShell(p, data) {
    var m = buildCardModel(p, data);
    var unitHtml = m.showUnit ? '<small>' + esc(m.unit) + '</small>' : '';
    var tilesHtml = m.tiles.map(function (mt) {
      return '<div class="tile"><span>' + esc(mt.label || '—') + '</span><strong>' + esc(mt.value || '—') + '</strong></div>';
    }).join('');
    var chips = m.chips.length ? '<div class="badges">' + chipsHtml(m.chips) + '</div>' : '';
    var lastRunHtml = m.lastRun
      ? esc(fmtShortTime(m.lastRun.at)) + '<em class="run-trigger"> · ' + esc(fmtTrigger(m.lastRun.trigger)) + '</em>'
      : '—';
    var btnCls = 'btn relogin-btn' + (m.tone === 'red' ? ' attention' : '');
    var noteTitle = String(m.note || '').replace(/"/g, '&quot;');

    return '<article class="card" data-project="' + esc(p.id) + '" data-tone="' + esc(m.tone) + '">' +
      '<div class="svc-head">' +
        '<div class="brand"><span class="mark ' + esc(p.markClass) + '">' + esc(p.mark) + '</span>' +
          '<div><h2>' + esc(m.displayName) + '</h2><p title="' + esc(m.name) + '">' + esc(m.sub) + '</p></div>' +
        '</div>' +
        '<span class="pill tone-' + esc(m.tone) + '"><span class="pill-dot"></span>' + esc(m.pillText) + '</span>' +
      '</div>' +
      '<div class="pay">' +
        '<div class="pay-k">' + esc(m.mainLabel) + '</div>' +
        '<div class="pay-big"><span>' + esc(m.mainValue) + '</span>' + unitHtml + '</div>' +
        (m.note ? '<p class="pay-note" title="' + noteTitle + '">' + esc(m.note) + '</p>' : '') +
      '</div>' +
      '<div class="tiles">' + tilesHtml + '</div>' +
      chips +
      '<div class="svc-foot">' +
        '<div class="run"><span>最近运行</span><b>' + lastRunHtml + '</b></div>' +
        '<div class="btns">' +
          '<button type="button" class="btn link detail-btn" data-detail="' + esc(p.id) + '" title="查看累计签到与余额详情">详情</button>' +
          '<a class="btn link repo-link" href="' + esc(m.repo) + '" target="_blank" rel="noopener noreferrer" title="查看仓库 / 运行日志">日志 ' + svgExternal() + '</a>' +
          '<button type="button" class="' + btnCls + '" data-relogin="' + esc(p.id) + '">' + svgRefresh() + '重新登录</button>' +
        '</div>' +
      '</div>' +
    '</article>';
  }

  /* ------------------------- 动效：滚动 reveal + 视差 ------------------------- */
  var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var hasRenderedCards = false;
  var revealObserver = null;
  var parallaxTicking = false;

  function markSettled(el, delay) {
    var ms = Math.max(0, Number(delay) || 0) + 760;
    window.setTimeout(function () { el.classList.add('settled'); }, ms);
  }

  function observeReveals(scope) {
    var list = (scope || document).querySelectorAll('.reveal:not(.is-in):not(.observed)');
    for (var i = 0; i < list.length; i += 1) {
      var el = list[i];
      el.classList.add('observed');
      if (!revealObserver) {
        el.classList.add('is-in');
        el.classList.add('settled');
        continue;
      }
      revealObserver.observe(el);
    }
  }

  function updateParallax() {
    parallaxTicking = false;
    if (reduceMotion) return;
    var vh = window.innerHeight || 800;
    var els = document.querySelectorAll('.weather-card.reveal.is-in, .card-motion.reveal.is-in');
    for (var i = 0; i < els.length; i += 1) {
      var el = els[i];
      var rect = el.getBoundingClientRect();
      if (rect.bottom < -120 || rect.top > vh + 120) continue;
      var center = rect.top + rect.height / 2;
      var ratio = Math.max(-1, Math.min(1, (center - vh / 2) / vh));
      el.style.setProperty('--parallax', (-ratio * 8).toFixed(2) + 'px');
    }
    var y = window.pageYOffset || document.documentElement.scrollTop || 0;
    var glows = document.querySelectorAll('.bg-glow');
    for (var g = 0; g < glows.length; g += 1) {
      var shift = (g === 0 ? 1 : -1) * y * 0.055;
      glows[g].style.setProperty('--glow-shift', shift.toFixed(1) + 'px');
    }
  }

  function requestParallax() {
    if (parallaxTicking) return;
    parallaxTicking = true;
    window.requestAnimationFrame(updateParallax);
  }

  function initMotion() {
    if (reduceMotion || !('IntersectionObserver' in window)) {
      document.documentElement.classList.add('no-io');
      revealObserver = null;
    } else {
      revealObserver = new IntersectionObserver(function (entries, obs) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          var el = entry.target;
          el.classList.add('is-in');
          obs.unobserve(el);
          var delay = window.getComputedStyle(el).getPropertyValue('--reveal-delay');
          markSettled(el, parseFloat(delay) || 0);
          window.requestAnimationFrame(updateParallax);
        });
      }, { threshold: 0.1, rootMargin: '0px 0px -5% 0px' });
    }
    observeReveals(document);
    window.addEventListener('scroll', requestParallax, { passive: true });
    window.addEventListener('resize', requestParallax, { passive: true });
    window.requestAnimationFrame(updateParallax);
  }

  var latestById = {};
  var mobileView = 'checkin'; // checkin | detail | weather | run | news
  var detailProject = null;
  var heroNextTime = '—';
  var heroNextNames = '';

  function nextRunMinutes(id) {
    var list = (SCHEDULES[id] || []).slice().sort(function (a, b) { return a - b; });
    var now = cstParts();
    var cur = now.h * 60 + now.min;
    for (var i = 0; i < list.length; i += 1) if (list[i] > cur) return list[i];
    return list.length ? list[0] : null;
  }

  function fmtMinutes(mins) {
    if (mins == null) return '—';
    return pad(Math.floor(mins / 60)) + ':' + pad(mins % 60);
  }

  function renderSchedule() {
    var rows = [];
    var earliest = null;
    PROJECTS.forEach(function (p) {
      var t = nextRunMinutes(p.id);
      if (t != null && (earliest == null || t < earliest)) earliest = t;
      rows.push({ p: p, t: t });
    });
    var now = cstParts();
    var cur = now.h * 60 + now.min;
    var names = rows.filter(function (r) { return r.t === earliest; }).map(function (r) { return SHORT_NAMES[r.p.id] || r.p.name; });
    var nextTime = fmtMinutes(earliest);
    var meta;
    var etaText = '';
    if (earliest == null) { meta = '暂无定时计划'; etaText = '暂无定时计划'; }
    else {
      var diff = earliest - cur;
      if (diff < 0) diff += 24 * 60;
      var hrs = Math.floor(diff / 60);
      var mins = diff % 60;
      var eta = hrs > 0 ? (hrs + ' 小时 ' + mins + ' 分') : (mins + ' 分钟');
      etaText = '约 ' + eta + '后';
      meta = '约 ' + eta + '后' + (names.length ? ' · ' + names.join(' / ') : '') + ' · GitHub Actions 定时触发';
    }
    setText('next-run-time', nextTime);
    setText('next-run-meta', meta);
    var tl = document.getElementById('schedule-timeline');
    if (tl) {
      tl.innerHTML = rows.map(function (r) {
        var nm = SHORT_NAMES[r.p.id] || r.p.name.replace('每日签到', '');
        return '<span class="tl-item' + (r.t === earliest ? ' next' : '') + '"><i></i><span>' + esc(nm) + '</span><b>' + esc(fmtMinutes(r.t)) + '</b></span>';
      }).join('');
    }
    var dayLabel = earliest == null ? '' : (earliest > cur ? '今天' : '明天');
    setText('m-next-line', earliest == null ? '暂无定时计划' : (dayLabel + ' ' + nextTime + (names.length ? ' · ' + names.join(' / ') : '')));
    setText('mr-next-time', nextTime);
    setText('mr-next-eta', earliest == null ? '暂无定时计划' : (dayLabel + ' · ' + etaText + (names.length ? ' · ' + names.join(' / ') : '')));
    var mrList = document.getElementById('mr-list');
    if (mrList) {
      var hints = {
        trae: '每 2 小时 · 08:30–22:30',
        doubao: '每日 00:05 / 00:35 / 08:30',
        workbuddy: '每日 00:10 / 00:40 / 08:40'
      };
      mrList.innerHTML = rows.map(function (r) {
        var nm = SHORT_NAMES[r.p.id] || r.p.name.replace('每日签到', '');
        return '<div class="mr-row' + (r.t === earliest ? ' is-next' : '') + '" data-project="' + esc(r.p.id) + '">' +
          '<span class="mark ' + esc(r.p.markClass) + '">' + esc(r.p.mark) + '</span>' +
          '<div class="mr-info"><b>' + esc(nm) + '</b><span>' + esc(hints[r.p.id] || 'GitHub Actions 定时触发') + '</span></div>' +
          '<div class="mr-right"><b>' + esc(fmtMinutes(r.t)) + '</b><span>下次</span></div>' +
        '</div>';
      }).join('');
    }
    heroNextTime = nextTime;
    heroNextNames = names.join(' / ');
    return { nextTime: nextTime, names: names };
  }

  function renderOverview(dataById, syncInfo) {
    var total = PROJECTS.length;
    var syncFailed = !!(syncInfo && syncInfo.failedIds && syncInfo.failedIds.length);
    var loaded = 0, done = 0, attention = 0, pending = 0;
    var totalReward = 0, hasReward = false;
    var streaks = [];
    var rowsHtml = [], segHtml = [];
    var latestUpdated = 0;

    PROJECTS.forEach(function (p) {
      var data = dataById[p.id] || null;
      var m = buildCardModel(p, data);
      var state = m.state, tone = m.tone;
      if (data) loaded += 1;
      var isDone = !!data && isDoneState(state);
      if (isDone) done += 1;
      else if (state === 'pending') pending += 1;
      else if (!data) attention += 1;
      else if (tone === 'red' || tone === 'amber') attention += 1;

      var rewardVal = data && data.metrics && data.metrics[0] ? data.metrics[0].value : null;
      var num = parseMetricNumber(rewardVal);
      if (isDone && num != null) { totalReward += num; hasReward = true; }

      if (data && typeof data.streakOkDays === 'number') streaks.push(data.streakOkDays);

      var unit = unitFromLabel(data && data.metrics && data.metrics[0] ? data.metrics[0].label : '');
      var rewardText = '—';
      if (data && rewardVal != null && rewardVal !== '—') rewardText = String(rewardVal) + (unit && isPlainNumberish(rewardVal) ? ' ' + unit : '');
      else if (data) rewardText = m.headline || '暂无数据';

      var statusText = isDone ? '已完成' : (state === 'pending' ? '待签到' : m.pillText);
      var stateCls = isDone ? '' : (tone === 'red' ? ' red' : tone === 'amber' ? ' amber' : tone === 'blue' ? ' blue' : ' gray');
      rowsHtml.push('<div class="svc-row" data-tone="' + esc(tone) + '">' +
        '<span class="svc-dot"></span><b>' + esc(m.displayName) + '</b><em>' + esc(rewardText) + '</em>' +
        '<span class="svc-state' + stateCls + '">' + (isDone ? '✓ ' : '') + esc(statusText) + '</span></div>');
      segHtml.push('<i class="tone-' + esc(tone) + '"></i>');

      if (data && data.updatedAt) {
        var tt = Date.parse(data.updatedAt);
        if (!isNaN(tt) && tt > latestUpdated) latestUpdated = tt;
      }
    });

    var allComplete = loaded === total && done === total;
    var liveTone = syncFailed ? 'amber' : (allComplete ? 'green' : (attention > 0 || !loaded ? 'red' : (pending > 0 ? 'blue' : 'gray')));
    var liveText = syncFailed ? 'SYNC RETRY' : (allComplete ? 'ALL GOOD' : (attention > 0 || !loaded ? 'NEEDS ATTENTION' : (pending > 0 ? 'IN PROGRESS' : 'SYNCING')));
    var liveEl = document.getElementById('summary-live');
    if (liveEl) liveEl.className = 'live tone-' + liveTone;
    setText('summary-live-text', liveText);
    setText('summary-done', loaded ? done : '—');
    setText('summary-total', total);
    var statusEl = document.getElementById('summary-status');
    if (statusEl) {
      if (syncFailed) {
        statusEl.textContent = loaded ? '同步重试中 · 显示上次数据' : '读取失败 · 正在重试';
        statusEl.className = loaded ? 'warn' : 'bad';
      } else {
        statusEl.textContent = !loaded ? '读取失败' : (allComplete ? '全部已完成' : (attention > 0 ? '有 ' + attention + ' 项需查看' : (pending > 0 ? '等待今日签到' : '同步中')));
        statusEl.className = attention > 0 || !loaded ? 'bad' : (pending > 0 ? 'warn' : '');
      }
    }
    var streakMin = null;
    streaks.forEach(function (n) { if (typeof n === 'number') streakMin = streakMin == null ? n : Math.min(streakMin, n); });
    setText('summary-streak', '连续全勤 ' + (streakMin == null ? '—' : streakMin) + ' 天');
    var listEl = document.getElementById('summary-list');
    if (listEl) listEl.innerHTML = rowsHtml.join('');
    var progEl = document.getElementById('summary-progress');
    if (progEl) progEl.innerHTML = segHtml.join('');
    setText('summary-total-reward', hasReward ? '+' + fmtNum(totalReward) : '—');

    var sched = renderSchedule();
    var nextTime = sched.nextTime;
    var nextNames = sched.names.join(' / ');

    var hr = document.getElementById('hero-right');
    if (hr) {
      var cls = syncFailed ? 'warn' : (attention > 0 || !loaded ? 'bad' : (pending > 0 || !allComplete ? 'warn' : ''));
      hr.className = 'hero-right' + (cls ? ' ' + cls : '');
      hr.innerHTML = '<strong>' + (loaded ? done : '—') + ' / ' + total + '</strong> 项签到已完成<br>下次自动运行 <b>' + esc(nextTime) + '</b>' + (nextNames ? '（' + esc(nextNames) + '）' : '') + ' · 每 60 秒自动刷新';
    }
    var hm = document.getElementById('hero-meta');
    if (hm) {
      var mTone = syncFailed ? 'amber' : (attention > 0 || !loaded ? 'red' : (pending > 0 || !allComplete ? 'amber' : 'green'));
      var mLabel = !loaded ? '暂时无法读取' : (syncFailed ? (done + ' / ' + total + ' 已完成 · 同步重试中') : (attention > 0 ? (done + ' / ' + total + ' 已完成 · ' + attention + ' 项需查看') : (done + ' / ' + total + ' 已完成')));
      if (allComplete && !syncFailed) mLabel = '✓ ' + mLabel;
      hm.innerHTML = '<b class="tone-' + mTone + '">' + esc(mLabel) + '</b><i></i><span>下次 ' + esc(nextTime) + (nextNames ? ' · ' + esc(nextNames) : '') + '</span>';
    }
  }

  function buildStatusNotice(anyOk, newest, syncInfo) {
    var parts = [];
    if (anyOk && newest > 0 && Date.now() - newest > STALE_HOURS * 3600 * 1000) {
      var hrs = Math.floor((Date.now() - newest) / 3600000);
      parts.push('提示：状态数据已 ' + hrs + ' 小时未更新，自动任务可能暂停或状态同步失败，请到仓库 Actions 页面查看。');
    }
    if (syncInfo && syncInfo.failedIds && syncInfo.failedIds.length) {
      var fallbacks = syncInfo.fallbackIds ? syncInfo.fallbackIds.length : 0;
      if (!anyOk) {
        parts.push(syncInfo.failedIds.length >= PROJECTS.length
          ? '状态数据暂时读取失败，正在自动重试；请检查网络或稍后刷新。'
          : '部分状态数据暂时读取失败，正在自动重试。');
      } else if (fallbacks && fallbacks === syncInfo.failedIds.length) {
        parts.push('状态同步暂时失败，已保留上次成功读取的数据，并会在 60 秒后自动重试。');
      } else if (fallbacks) {
        parts.push('部分状态暂时读取失败，失败项已保留上次数据，并会在 60 秒后自动重试。');
      } else {
        parts.push('部分状态暂时读取失败，正在自动重试。');
      }
    }
    return parts.join(' ');
  }

  function render(dataById, syncInfo) {
    latestById = dataById || {};
    var root = document.getElementById('cards');
    var html = '';
    var newest = 0;
    var anyOk = false;
    var firstRender = !hasRenderedCards;
    PROJECTS.forEach(function (p, index) {
      var data = dataById[p.id] || null;
      var cardHtml = cardShell(p, data);
      if (firstRender) {
        html += '<div class="card-motion reveal" style="--reveal-delay:' + (120 + index * 90) + 'ms">' + cardHtml + '</div>';
      } else {
        html += '<div class="card-motion is-in settled">' + cardHtml + '</div>';
      }
      if (data && data.updatedAt) {
        anyOk = true;
        var t = Date.parse(data.updatedAt);
        if (!isNaN(t) && t > newest) newest = t;
      }
    });
    root.innerHTML = html;
    if (firstRender) {
      hasRenderedCards = true;
      observeReveals(root);
    }
    renderOverview(dataById, syncInfo);
    renderMobileCheckin(dataById, syncInfo);
    if (detailState.project) renderDetailModal();
    window.requestAnimationFrame(updateParallax);

    var stale = document.getElementById('stale-warn');
    if (!stale) {
      stale = document.createElement('p');
      stale.id = 'stale-warn';
      stale.className = 'stale-warn';
      root.parentNode.insertBefore(stale, root);
    }
    var staleMsg = buildStatusNotice(anyOk, newest, syncInfo);
    if (staleMsg) {
      stale.textContent = staleMsg;
      stale.style.display = '';
    } else {
      stale.style.display = 'none';
    }
    var mStale = document.getElementById('m-stale');
    if (mStale) {
      if (staleMsg) { mStale.textContent = staleMsg; mStale.hidden = false; }
      else { mStale.textContent = ''; mStale.hidden = true; }
    }
  }

  /* ------------------------- 手机端：方案 I 极简大排版 / 顶部分页 / 独立详情 ------------------------- */
  function isMobileViewport() {
    return !!(window.matchMedia && window.matchMedia('(max-width: 720px)').matches);
  }

  function cstDateLabel() {
    var p = cstParts();
    return p.m + ' 月 ' + p.d + ' 日 · 周' + ['日', '一', '二', '三', '四', '五', '六'][p.wd];
  }

  function mobileChevronSvg() {
    return '<svg viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="m5 3 4 4-4 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }

  function mobileLockSvg() {
    return '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="M8 11V8a4 4 0 0 1 8 0v3" stroke="currentColor" stroke-width="1.8"/></svg>';
  }

  function mobileItemHtml(p, data) {
    var m = buildCardModel(p, data);
    var unit = m.unit && m.mainValue !== '—' ? '<span>' + esc(m.unit) + '</span>' : '';
    var meta;
    if (m.data) {
      if (m.shortStats.length) meta = m.shortStats.join(' · ');
      else {
        var alt = (m.headline && m.headline !== m.pillText) ? m.headline : (m.message && m.message !== m.pillText ? m.message : '');
        meta = alt || '点按查看详情';
      }
    } else meta = '加载失败 · 稍后自动重试';
    return '<button type="button" class="m-item" data-mopen="' + esc(p.id) + '" data-tone="' + esc(m.tone) + '" aria-label="' + esc(m.displayName + '，' + m.pillText + '，' + meta + '，查看详情') + '">' +
      '<span class="m-item-top">' +
        '<span class="mark ' + esc(p.markClass) + '">' + esc(p.mark) + '</span>' +
        '<span class="m-item-info">' +
          '<b class="m-item-name">' + esc(m.displayName) + '</b>' +
          '<span class="m-item-status"><i aria-hidden="true"></i>' + esc(m.pillText) + '</span>' +
        '</span>' +
        '<span class="m-item-amt"><b>' + esc(m.mainValue) + '</b>' + unit + '</span>' +
      '</span>' +
      '<span class="m-item-meta">' +
        '<span class="m-item-sum">' + esc(meta) + '</span>' +
        '<span class="m-item-more">查看详情 ' + mobileChevronSvg() + '</span>' +
      '</span>' +
    '</button>';
  }

  function detailRowsHtml(data, tiles) {
    var rows = '';
    if (data && Array.isArray(data.details) && data.details.length) {
      data.details.forEach(function (it) {
        if (!it || !it.label) return;
        var val = it.value == null || it.value === '' ? '—' : String(it.value);
        rows += '<div class="md-row"><span>' + esc(it.label) + (it.sub ? '<small>' + esc(it.sub) + '</small>' : '') + '</span><b>' + esc(val) + '</b></div>';
      });
      return rows;
    }
    (tiles || []).forEach(function (mt) {
      var val = formatMetricValue(mt.value);
      if (!val || val === '—' || !mt.label || mt.label === '—') return;
      rows += '<div class="md-row"><span>' + esc(mt.label) + '</span><b>' + esc(val) + '</b></div>';
    });
    return rows;
  }

  function mobileDetailHtml(p, data) {
    var m = buildCardModel(p, data);
    var unit = m.unit && m.mainValue !== '—' ? '<span>' + esc(m.unit) + '</span>' : '';
    var rows = detailRowsHtml(m.data, m.tiles);
    var runText = m.lastRun
      ? fmtShortTime(m.lastRun.at) + ' · ' + fmtTrigger(m.lastRun.trigger) + (m.lastRun.ok === false ? ' · ' + (m.lastRun.label || '失败') : '')
      : '暂无运行记录';
    rows += '<div class="md-row md-row-run"><span>最近运行</span><b class="md-run-val">' + esc(runText) + '</b></div>';
    var note = m.note || m.headline || '';
    var chips = m.chips.length ? '<div class="md-chips">' + chipsHtml(m.chips) + '</div>' : '';
    var primaryCls = 'btn-primary md-primary';
    return '<button type="button" class="m-back" data-mback="checkin"><span aria-hidden="true">‹</span> 返回签到</button>' +
      '<div class="md-hero" data-project="' + esc(p.id) + '">' +
        '<div class="md-hero-row">' +
          '<span class="mark ' + esc(p.markClass) + '">' + esc(p.mark) + '</span>' +
          '<div class="md-hero-name"><h2>' + esc(m.displayName) + '</h2><p>' + esc(m.sub) + '</p></div>' +
        '</div>' +
        '<div class="md-big' + (m.mainValue === '—' ? ' is-empty' : '') + '"><b>' + esc(m.mainValue) + '</b>' + unit + '</div>' +
        (note ? '<p class="md-note" data-tone="' + esc(m.tone) + '">' + esc(note) + '</p>' : '') +
      '</div>' +
      '<div class="md-rows">' + rows + '</div>' +
      chips +
      '<div class="md-actions">' +
        '<button type="button" class="' + primaryCls + '" data-relogin="' + esc(p.id) + '">' + svgRefresh() + '重新登录（云端扫码）</button>' +
        '<a class="btn-ghost md-secondary" href="' + esc(m.repo) + '" target="_blank" rel="noopener noreferrer">' + svgExternal() + '查看运行日志</a>' +
      '</div>' +
      '<div class="md-tip">' + mobileLockSvg() + '<span>重新登录会在云端更新凭据，无需电脑 · 不影响其他签到</span></div>';
  }

  function renderMobileCheckin(dataById, syncInfo) {
    var list = document.getElementById('m-checkin-list');
    if (!list) return;
    var total = PROJECTS.length, loaded = 0, done = 0, newest = 0, anyOk = false;
    var syncFailed = !!(syncInfo && syncInfo.failedIds && syncInfo.failedIds.length);
    var html = '';
    PROJECTS.forEach(function (p) {
      var data = dataById[p.id] || null;
      var m = buildCardModel(p, data);
      if (data) loaded += 1;
      if (data && isDoneState(m.state)) done += 1;
      if (data && data.updatedAt) {
        anyOk = true;
        var tt = Date.parse(data.updatedAt);
        if (!isNaN(tt) && tt > newest) newest = tt;
      }
      html += mobileItemHtml(p, data);
    });
    list.innerHTML = html;
    var updatedText = newest ? fmtClockShort(new Date(newest).toISOString()) : '—';
    setText('m-checkin-date', cstDateLabel() + ' · 更新于 ' + updatedText);
    var doneEl = document.getElementById('m-checkin-done');
    if (doneEl) {
      doneEl.textContent = !loaded ? '读取失败' : (syncFailed ? '同步重试中 · ' + done + ' / ' + total + ' 已完成' : (done + ' / ' + total + ' 已完成'));
      doneEl.setAttribute('data-tone', !loaded ? 'red' : (syncFailed ? 'amber' : (done === total ? 'green' : (done > 0 ? 'amber' : 'blue'))));
    }
    if (mobileView === 'detail') renderMobileDetail();
  }

  function renderMobileDetail() {
    var root = document.getElementById('m-detail-root');
    if (!root) return;
    var p = detailProject ? projectById(detailProject) : null;
    if (!p) {
      root.innerHTML = '<button type="button" class="m-back" data-mback="checkin"><span aria-hidden="true">‹</span> 返回签到</button>' +
        '<div class="md-hero"><div class="md-hero-row"><div class="md-hero-name"><h2>服务不存在</h2><p>请返回签到页重新选择</p></div></div></div>';
      return;
    }
    root.innerHTML = mobileDetailHtml(p, latestById[p.id] || null);
  }

  function syncMobilePages() {
    var app = document.getElementById('m-app');
    if (!app) return;
    var activeTab = mobileView === 'detail' ? 'checkin' : mobileView;
    var pages = app.querySelectorAll('.m-page');
    for (var i = 0; i < pages.length; i += 1) {
      var on = pages[i].getAttribute('data-mpage') === mobileView;
      pages[i].classList.toggle('active', on);
      pages[i].hidden = !on;
    }
    var tabs = app.querySelectorAll('.m-tab');
    for (var j = 0; j < tabs.length; j += 1) {
      var isOn = tabs[j].getAttribute('data-mtab') === activeTab;
      tabs[j].classList.toggle('active', isOn);
      tabs[j].setAttribute('aria-selected', isOn ? 'true' : 'false');
      tabs[j].tabIndex = isOn ? 0 : -1;
    }
  }

  function setMobilePage(view, projectId) {
    if (view === 'detail') {
      if (!projectId || !projectById(projectId)) view = 'checkin';
      detailProject = view === 'detail' ? projectId : null;
    } else {
      detailProject = null;
    }
    mobileView = view;
    syncMobilePages();
    if (view === 'detail') renderMobileDetail();
    if (view === 'news') { renderNews(); loadNews(false); }
    try { window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' }); }
    catch (e) { window.scrollTo(0, 0); }
  }

  function fetchJsonWithTimeout(url, timeoutMs) {
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = 0;
    if (controller) timer = window.setTimeout(function () { try { controller.abort(); } catch (e) {} }, timeoutMs);
    var opts = { cache: 'no-store' };
    if (controller) opts.signal = controller.signal;
    return fetch(url, opts).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (json) {
      return json && typeof json === 'object' ? json : null;
    }).finally(function () {
      if (timer) window.clearTimeout(timer);
    });
  }

  function loadOne(project) {
    var attempt = 0;
    function once() {
      attempt += 1;
      var url = './status/' + project.id + '.json?t=' + Date.now();
      return fetchJsonWithTimeout(url, STATUS_FETCH_TIMEOUT_MS).then(function (data) {
        if (!data) throw new Error('empty status');
        return data;
      }).catch(function (error) {
        if (attempt >= STATUS_FETCH_ATTEMPTS) throw error;
        return new Promise(function (resolve) { window.setTimeout(resolve, STATUS_RETRY_DELAY_MS * attempt); }).then(once);
      });
    }
    return once().catch(function () { return null; });
  }

  var refreshInFlight = false;

  function refresh() {
    if (refreshInFlight) return;
    refreshInFlight = true;
    Promise.all(PROJECTS.map(function (p) {
      return loadOne(p).then(function (data) { return { id: p.id, data: data }; });
    })).then(function (list) {
      var prev = latestById || {};
      var map = {};
      var failedIds = [];
      var fallbackIds = [];
      list.forEach(function (item) {
        if (item.data) {
          map[item.id] = item.data;
        } else {
          failedIds.push(item.id);
          if (prev[item.id]) {
            map[item.id] = prev[item.id];
            fallbackIds.push(item.id);
          } else {
            map[item.id] = null;
          }
        }
      });
      render(map, { failedIds: failedIds, fallbackIds: fallbackIds });
      syncSloganPeriod();
      var el = document.getElementById('fetched-at');
      if (el) el.textContent = fmtTime(new Date().toISOString(), true);
      refreshInFlight = false;
    }).catch(function () {
      refreshInFlight = false;
    });
  }

  /* ------------------------- 云端重新登录（手机扫码） ------------------------- */
  var reloginState = { project: null, timer: null, ticker: null, session: null, lastKey: '', qrSig: '', qrFallbackTried: false, qrObjectUrl: '', loading: false, fetchFailed: false, refreshedAfterSuccess: false, etag: {}, remaining: 60, lastPollAt: 0, probeUntil: 0 };

  function projectById(id) {
    for (var i = 0; i < PROJECTS.length; i += 1) if (PROJECTS[i].id === id) return PROJECTS[i];
    return null;
  }

  function ensureModal() {
    var modal = document.getElementById('relogin-modal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'relogin-modal';
    modal.className = 'modal-backdrop';
    modal.hidden = true;
    modal.innerHTML =
      '<div class="modal" role="dialog" aria-modal="true" aria-labelledby="relogin-title">' +
        '<div class="modal-head">' +
          '<div><h3 id="relogin-title">云端重新登录</h3><p class="modal-sub" id="relogin-sub"></p></div>' +
          '<button type="button" class="modal-close" data-action="close" aria-label="关闭">✕</button>' +
        '</div>' +
        '<div class="modal-body" id="relogin-body"></div>' +
      '</div>';
    document.body.appendChild(modal);
    modal.addEventListener('click', function (ev) {
      if (ev.target === modal) { closeRelogin(); return; }
      var btn = ev.target.closest ? ev.target.closest('[data-action]') : null;
      if (!btn) return;
      var action = btn.getAttribute('data-action');
      var p = projectById(reloginState.project);
      if (action === 'close') closeRelogin();
      else if (action === 'open-workflow' && p) {
        reloginState.probeUntil = Date.now() + 120000;
        reloginState.lastPollAt = 0;
        window.open(p.reloginUrl, '_blank', 'noopener');
      }
      else if (action === 'check') { reloginState.fetchFailed = false; reloginState.lastKey = ''; pollRelogin(true); }
    });
    return modal;
  }

  function isSessionActive(s) {
    if (!s) return false;
    if (s.status !== 'starting' && s.status !== 'waiting') return false;
    var exp = Date.parse(s.expiresAt || '');
    var st = Date.parse(s.startedAt || '');
    if (!isNaN(exp) && Date.now() > exp + 45000) return false;
    if (!isNaN(st) && Date.now() - st > 15 * 60000) return false;
    return true;
  }

  function renderRelogin() {
    var p = projectById(reloginState.project);
    if (!p) return;
    var s = reloginState.session;
    var title = document.getElementById('relogin-title');
    var sub = document.getElementById('relogin-sub');
    var body = document.getElementById('relogin-body');
    if (!title || !body) return;

    var key = [
      s ? [s.status, s.startedAt, s.finishedAt, s.qrUpdatedAt, s.message].join('|') : 'none',
      reloginState.fetchFailed ? 'netfail' : 'ok',
      reloginState.loading ? 'checking' : ''
    ].join('~');
    if (key !== reloginState.lastKey) {
      reloginState.lastKey = key;
      reloginState.qrFallbackTried = false;
      title.textContent = p.name.replace('每日签到', '') + ' · 云端重新登录';
      sub.textContent = '无头浏览器在 GitHub 云端生成登录二维码，你在手机上扫码即可，不需要家里的电脑开着。';

      var html = '';
      if (!s) {
        html =
          '<div class="relogin-steps">' +
            (p.id === 'trae'
              ? '<p class="relogin-warn">⚠️ <b>TRAE 注意</b>：TRAE 的扫码授权页（www.trae.cn）目前只对中国大陆网络开放，GitHub 云端（海外机房）访问会被拒绝（HTTP 403），所以纯云端重登对 TRAE <b>通常无法完成</b>。只有给 TRAE 仓库工作流配置境内代理（CHROME_PROXY）后才可用；否则 TRAE 登录过期时，请用家里的电脑本机运行重登脚本，或远程控制家里电脑。豆包的云端重登不受影响，可正常使用。</p>'
              : '') +
            '<p class="relogin-lead">还没有检测到正在运行的重登任务。请按下面 3 步操作（第一次在手机上需要先登录 GitHub，之后通常已登录）：</p>' +
            '<ol>' +
              '<li><b>点下面的按钮</b>，在打开的 GitHub 页面里点绿色的 <b>Run workflow</b> → 再点绿色的 <b>Run workflow</b> 确认（需要先登录 GitHub 账号）。</li>' +
              '<li><b>回到本页面</b>，等待几秒，这里会自动出现登录二维码（通常 20–60 秒）。</li>' +
              '<li><b>截图二维码</b>，打开 ' + esc(p.scanApp) + ' 扫一扫 → 相册选图 → 确认登录。成功后这里会显示「重登成功」，签到状态也会自动刷新。</li>' +
            '</ol>' +
            '<p class="relogin-note">安全说明：二维码只在公开仓库临时存放约几分钟，登录成功或超时后立即删除；而且只有用你原来签到的那个账号扫码才会写入，别人扫了也没用。</p>' +
          '</div>' +
          '<div class="modal-actions">' +
            '<button type="button" class="btn-primary" data-action="open-workflow">① 打开 GitHub 启动重登 ' + svgExternal() + '</button>' +
            '<button type="button" class="btn-ghost" data-action="check">' + (reloginState.loading ? '检查中…' : '② 我启动好了，刷新状态') + '</button>' +
          '</div>';
      } else if (s.status === 'success') {
        html =
          '<div class="relogin-result ok">' +
            '<p class="relogin-emoji">✅</p>' +
            '<p class="relogin-msg">' + esc(s.message || '已重新登录成功，新的登录凭据已加密写入仓库。') + '</p>' +
            '<p class="relogin-note">完成时间：' + esc(fmtTime(s.finishedAt, true)) + '（北京时间）。凭据库已由 GitHub Actions 提交回仓库，后续定时签到会自动使用新凭据；下方状态数据会在稍后自动刷新。</p>' +
          '</div>' +
          '<div class="modal-actions"><button type="button" class="btn-primary" data-action="close">关闭</button></div>';
      } else if (s.status === 'failed') {
        html =
          '<div class="relogin-result bad">' +
            '<p class="relogin-emoji">❌</p>' +
            '<p class="relogin-msg">' + esc(s.message || '重登失败，请重试。') + '</p>' +
            '<p class="relogin-note">结束时间：' + esc(fmtTime(s.finishedAt, true)) + '（北京时间）。可以重新点一次 Run workflow 再试。</p>' +
          '</div>' +
          '<div class="modal-actions">' +
            '<button type="button" class="btn-primary" data-action="open-workflow">重新打开 GitHub 再启动一次 ' + svgExternal() + '</button>' +
            '<button type="button" class="btn-ghost" data-action="check">刷新状态</button>' +
          '</div>';
      } else if (isSessionActive(s)) {
        var waitingQr = s.status === 'waiting' && s.qrUpdatedAt;
        html =
          '<div class="relogin-process">' +
            '<p class="relogin-status"><span class="spinner"></span>' + esc(s.message || (s.status === 'starting' ? '正在准备二维码…' : '等待扫码…')) + '</p>' +
            '<p class="relogin-countdown" data-countdown data-expires="' + esc(s.expiresAt || '') + '"></p>' +
            (waitingQr
              ? '<div class="qr-wrap"><div class="qr-box" id="qr-box"><img id="relogin-qr" alt="登录二维码" /></div>' +
                  '<p class="qr-tip">' + esc(p.scanTip) + '</p>' +
                  '<p class="qr-tip dim">二维码会自动刷新（旧码过期没关系，等新图出现再截）；请认准「' + esc(p.scanApp) + '」扫码。</p>' +
                '</div>'
              : '<p class="relogin-note">GitHub 正在启动无头浏览器打开登录页，通常需要 20–60 秒，请稍候…</p>') +
          '</div>' +
          '<div class="modal-actions">' +
            '<button type="button" class="btn-ghost" data-action="check">' + (reloginState.loading ? '刷新中…' : '刷新状态') + '</button>' +
            '<button type="button" class="btn-ghost" data-action="open-workflow">打开 GitHub 运行页 ' + svgExternal() + '</button>' +
          '</div>';
      } else {
        html =
          '<div class="relogin-result warn">' +
            '<p class="relogin-emoji">⌛</p>' +
            '<p class="relogin-msg">上一次重登已超时或已结束' + (s.message ? '：' + esc(s.message) : '。') + '</p>' +
            '<p class="relogin-note">开始于 ' + esc(fmtTime(s.startedAt, true)) + '（北京时间）。重新启动一次即可生成新的二维码。</p>' +
          '</div>' +
          '<div class="modal-actions">' +
            '<button type="button" class="btn-primary" data-action="open-workflow">重新打开 GitHub 启动重登 ' + svgExternal() + '</button>' +
            '<button type="button" class="btn-ghost" data-action="check">刷新状态</button>' +
          '</div>';
      }
      body.innerHTML = html;

      // 二维码图片：先走 raw.githubusercontent（即时更新），失败再退回 Pages 地址
      var img = document.getElementById('relogin-qr');
      if (img) {
        var sig = s.qrUpdatedAt || '';
        reloginState.qrSig = sig;
        // 每次刷新二维码脚本都会换一个带时间戳的新文件名，raw CDN 不会命中旧缓存
        var epoch = Date.parse(sig);
        var qrFile = 'relogin/' + p.id + '-qr' + (isNaN(epoch) ? '' : '-' + epoch) + '.png';
        var qrName = qrFile.replace(/^relogin\//, '');
        var rawUrl = RAW_BASE + qrFile + '?v=' + encodeURIComponent(sig);
        var pagesUrl = './' + qrFile + '?v=' + encodeURIComponent(sig);
        var apiUrl = SESSION_API + qrName + '?ref=main';
        if (reloginState.qrObjectUrl) { try { URL.revokeObjectURL(reloginState.qrObjectUrl); } catch (e) {} reloginState.qrObjectUrl = null; }
        loadQrImage(img, [rawUrl, apiUrl, pagesUrl]);
      }
    }
    updateCountdown();
  }

  // 二维码图片加载：用 fetch 拿二进制再转 blob/data URL（<img> 直连 raw 在部分网络/浏览器里会一直挂起）。
  // 依次尝试：raw.githubusercontent（新文件名，缓存安全）→ GitHub Contents API（拿 base64）→ 当前站点同目录（Pages）。
  function loadQrImage(img, urls) {
    var idx = 0;
    function markLoading() {
      var box = document.getElementById('qr-box');
      if (box) { box.classList.add('loading'); box.innerHTML = '<span>二维码加载中…<br>稍等片刻会自动重试</span>'; }
    }
    function tryNext() {
      if (idx >= urls.length) { markLoading(); return; }
      if (!img.isConnected) return;
      var url = urls[idx++];
      var opts = { cache: 'no-store' };
      try { if (window.AbortSignal && AbortSignal.timeout) opts.signal = AbortSignal.timeout(12000); } catch (e) {}
      fetch(url, opts).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        if (url === urls[1]) {
          // GitHub Contents API：JSON 里是 base64
          return r.json().then(function (j) {
            var bin = atob(String(j && j.content || '').replace(/\s+/g, ''));
            var bytes = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
            return new Blob([bytes], { type: 'image/png' });
          });
        }
        return r.blob();
      }).then(function (blob) {
        if (!img.isConnected) return;
        if (reloginState.qrObjectUrl) { try { URL.revokeObjectURL(reloginState.qrObjectUrl); } catch (e) {} }
        reloginState.qrObjectUrl = URL.createObjectURL(blob);
        img.src = reloginState.qrObjectUrl;
        var box = document.getElementById('qr-box');
        if (box) box.classList.remove('loading');
      }).catch(function () { if (img.isConnected) tryNext(); });
    }
    tryNext();
  }

  function updateCountdown() {
    var el = document.querySelector('#relogin-body [data-countdown]');
    if (!el) return;
    var exp = Date.parse(el.getAttribute('data-expires') || '');
    if (isNaN(exp)) { el.textContent = ''; return; }
    var left = Math.max(0, Math.floor((exp - Date.now()) / 1000));
    var m = Math.floor(left / 60);
    var sec = left % 60;
    el.textContent = left > 0 ? '等待扫码中 · 本次重登窗口剩余 ' + m + ' 分 ' + pad(sec) + ' 秒' : '本次重登窗口即将结束…';
  }

  // 会话 JSON 走 GitHub Contents API + ETag 条件请求：内容没变时返回 304 且不消耗匿名 API 配额（每小时 60 次），
  // 变了才返回 200 立即拿到新内容；raw.githubusercontent 的 CDN 会有几分钟缓存，只作为兜底。
  var SESSION_API = 'https://api.github.com/repos/' + STATUS_OWNER + '/' + STATUS_REPO + '/contents/relogin/';
  function decodeBase64Utf8(b64) {
    var bin = atob(String(b64 || '').replace(/\s+/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    if (window.TextDecoder) return new TextDecoder('utf-8').decode(bytes);
    return decodeURIComponent(escape(bin));
  }
  function fetchReloginSession(id) {
    var name = id + '-session.json';
    var headers = { Accept: 'application/vnd.github+json' };
    var etag = reloginState.etag[id];
    if (etag) headers['If-None-Match'] = etag;
    return fetch(SESSION_API + name + '?ref=main', { cache: 'no-store', headers: headers }).then(function (res) {
      var rem = res.headers.get('x-ratelimit-remaining');
      if (rem !== null && rem !== '') reloginState.remaining = Math.max(0, parseInt(rem, 10) || 0);
      if (res.status === 304) return { notModified: true };
      if (res.status === 404) return { missing: true };
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var et = res.headers.get('etag');
      if (et) reloginState.etag[id] = et;
      return res.json().then(function (j) {
        return { data: JSON.parse(decodeBase64Utf8(j && j.content)) };
      });
    }).catch(function () {
      return fetch(RAW_BASE + 'relogin/' + name + '?t=' + Date.now(), { cache: 'no-store' }).then(function (r) {
        if (r.status === 404) return { missing: true };
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json().then(function (j) { return { data: j }; });
      });
    });
  }

  function pollRelogin(manual) {
    var id = reloginState.project;
    if (!id || reloginState.loading) return;
    reloginState.loading = true;
    reloginState.lastPollAt = Date.now();
    if (manual) renderRelogin();
    fetchReloginSession(id).then(function (res) {
      if (reloginState.project !== id) return;
      reloginState.fetchFailed = false;
      if (res && res.notModified) {
        // 内容没变：保持当前会话
      } else if (res && res.missing) {
        reloginState.session = null;
      } else if (res && res.data && typeof res.data === 'object') {
        var prev = reloginState.session;
        reloginState.session = res.data;
        var wasSuccess = prev && prev.status === 'success' && prev.finishedAt === res.data.finishedAt;
        if (res.data.project && res.data.project !== id) reloginState.session = prev;
        if (res.data.status === 'success' && !wasSuccess && !reloginState.refreshedAfterSuccess) {
          reloginState.refreshedAfterSuccess = true;
          setTimeout(refresh, 2500);
        }
      }
    }).catch(function () {
      if (reloginState.project === id) reloginState.fetchFailed = true;
    }).then(function () {
      if (reloginState.project !== id) return;
      reloginState.loading = false;
      renderRelogin();
    });
  }

  // GitHub 匿名 API 每小时只有 60 次配额（条件请求 304 也计入），所以按剩余配额自适应降频：
  // 等待扫码时 12–40 秒查一次；刚去点 Run workflow 后的 90 秒内 6 秒查一次；其余空闲时间不自动查，靠「刷新状态」按钮。
  function reloginPollDelay() {
    var now = Date.now();
    if (isSessionActive(reloginState.session)) {
      if (reloginState.remaining > 25) return 12000;
      if (reloginState.remaining > 10) return 20000;
      if (reloginState.remaining > 0) return 40000;
      return 60000;
    }
    if (reloginState.probeUntil && now < reloginState.probeUntil) return 6000;
    return 0;
  }

  function reloginTick() {
    if (!reloginState.project) return;
    var delay = reloginPollDelay();
    if (delay > 0 && Date.now() - reloginState.lastPollAt >= delay) pollRelogin(false);
  }

  function stopReloginTimers() {
    if (reloginState.timer) { clearInterval(reloginState.timer); reloginState.timer = null; }
    if (reloginState.ticker) { clearInterval(reloginState.ticker); reloginState.ticker = null; }
  }

  function openRelogin(id) {
    var p = projectById(id);
    if (!p) return;
    ensureModal();
    reloginState.project = id;
    reloginState.session = null;
    reloginState.lastKey = '';
    reloginState.qrSig = '';
    reloginState.qrFallbackTried = false;
    reloginState.fetchFailed = false;
    reloginState.loading = false;
    reloginState.refreshedAfterSuccess = false;
    reloginState.lastPollAt = 0;
    reloginState.probeUntil = 0;
    var modal = document.getElementById('relogin-modal');
    modal.hidden = false;
    document.body.classList.add('modal-open');
    reloginState.lastKey = '';
    pollRelogin(true);
    stopReloginTimers();
    reloginState.timer = setInterval(reloginTick, RELOGIN_POLL_MS);
    reloginState.ticker = setInterval(updateCountdown, 1000);
  }

  function closeRelogin() {
    stopReloginTimers();
    reloginState.project = null;
    var modal = document.getElementById('relogin-modal');
    if (modal) modal.hidden = true;
    document.body.classList.remove('modal-open');
  }

  /* ------------------------- 桌面端：服务详情弹窗 ------------------------- */
  var detailState = { project: null };

  function ensureDetailModal() {
    var modal = document.getElementById('detail-modal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'detail-modal';
    modal.className = 'modal-backdrop';
    modal.hidden = true;
    modal.innerHTML =
      '<div class="modal detail-modal" role="dialog" aria-modal="true" aria-labelledby="detail-title">' +
        '<div class="modal-head">' +
          '<div><h3 id="detail-title">服务详情</h3><p class="modal-sub" id="detail-sub"></p></div>' +
          '<button type="button" class="modal-close" data-dclose aria-label="关闭">✕</button>' +
        '</div>' +
        '<div class="detail-body" id="detail-body"></div>' +
      '</div>';
    document.body.appendChild(modal);
    modal.addEventListener('click', function (ev) {
      if (ev.target === modal || (ev.target.closest && ev.target.closest('[data-dclose]'))) closeDetail();
    });
    return modal;
  }

  function renderDetailModal() {
    var root = document.getElementById('detail-body');
    if (!root || !detailState.project) return;
    var p = projectById(detailState.project);
    if (!p) { closeDetail(); return; }
    var data = latestById[p.id] || null;
    var m = buildCardModel(p, data);
    var title = document.getElementById('detail-title');
    var sub = document.getElementById('detail-sub');
    if (title) title.textContent = m.displayName + ' · 详情';
    if (sub) sub.textContent = m.sub || '';
    var rows = detailRowsHtml(m.data, m.tiles);
    var runText = m.lastRun
      ? fmtShortTime(m.lastRun.at) + ' · ' + fmtTrigger(m.lastRun.trigger) + (m.lastRun.ok === false ? ' · ' + (m.lastRun.label || '失败') : '')
      : '暂无运行记录';
    rows += '<div class="md-row md-row-run"><span>最近运行</span><b class="md-run-val">' + esc(runText) + '</b></div>';
    var note = m.note || m.headline || '';
    var chips = m.chips.length ? '<div class="md-chips">' + chipsHtml(m.chips) + '</div>' : '';
    root.innerHTML =
      '<div class="detail-hero">' +
        '<div class="detail-status"><span class="pill tone-' + esc(m.tone) + '"><span class="pill-dot"></span>' + esc(m.pillText) + '</span></div>' +
        (note ? '<p class="detail-note" data-tone="' + esc(m.tone) + '">' + esc(note) + '</p>' : '') +
      '</div>' +
      '<div class="md-rows detail-rows">' + rows + '</div>' +
      chips;
  }

  function openDetail(id) {
    if (!projectById(id)) return;
    closeRelogin();
    ensureDetailModal();
    detailState.project = id;
    renderDetailModal();
    var modal = document.getElementById('detail-modal');
    if (modal) modal.hidden = false;
    document.body.classList.add('modal-open');
  }

  function closeDetail() {
    detailState.project = null;
    var modal = document.getElementById('detail-modal');
    if (modal) modal.hidden = true;
    if (!reloginState.project) document.body.classList.remove('modal-open');
  }

  document.addEventListener('click', function (ev) {
    var closest = ev.target && ev.target.closest ? function (sel) { return ev.target.closest(sel); } : function () { return null; };
    var btn = closest('[data-relogin]');
    if (btn) { ev.preventDefault(); openRelogin(btn.getAttribute('data-relogin')); return; }
    var dbtn = closest('[data-detail]');
    if (dbtn) { ev.preventDefault(); openDetail(dbtn.getAttribute('data-detail')); return; }
    if (!isMobileViewport()) return;
    var tabBtn = closest('[data-mtab]');
    if (tabBtn) { setMobilePage(tabBtn.getAttribute('data-mtab')); return; }
    var openBtn = closest('[data-mopen]');
    if (openBtn) { setMobilePage('detail', openBtn.getAttribute('data-mopen')); return; }
    var backBtn = closest('[data-mback]');
    if (backBtn) { setMobilePage(backBtn.getAttribute('data-mback') || 'checkin'); return; }
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      if (reloginState.project) closeRelogin();
      if (detailState.project) closeDetail();
      if (newsState.modalOpen) closeNews();
      if (healthState.modalOpen) closeHealth();
      return;
    }
    // 页签左右方向键切换（仅手机端）
    if ((ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') && isMobileViewport() && ev.target && ev.target.closest) {
      var tab = ev.target.closest('.m-tab');
      if (!tab) return;
      var order = ['checkin', 'weather', 'run', 'news'];
      var active = mobileView === 'detail' ? 'checkin' : mobileView;
      var idx = order.indexOf(active);
      if (idx < 0) return;
      var next = order[(idx + (ev.key === 'ArrowRight' ? 1 : order.length - 1)) % order.length];
      ev.preventDefault();
      setMobilePage(next);
      var nextBtn = document.querySelector('.m-tab[data-mtab="' + next + '"]');
      if (nextBtn) nextBtn.focus();
    }
  });
  // 从 GitHub 页面切回本页时立刻查一次（手机上切标签/切 App 回来都会触发），不用等自动轮询
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && reloginState.project) {
      reloginState.lastKey = '';
      pollRelogin(true);
    }
  });

  /* ------------------------- 今日天气卡片（Open-Meteo，免费免密钥） ------------------------- */
  var WEATHER_DEFAULT = { name: '贵港', latitude: 23.11603, longitude: 109.59472 };
  var WEATHER_CITY_KEY = 'checkin-weather-city-v1';
  var weatherCity = (function () {
    try {
      var raw = window.localStorage.getItem(WEATHER_CITY_KEY);
      if (raw) {
        var obj = JSON.parse(raw);
        if (obj && obj.name && typeof obj.latitude === 'number' && typeof obj.longitude === 'number') return obj;
      }
    } catch (e) {}
    return { name: WEATHER_DEFAULT.name, latitude: WEATHER_DEFAULT.latitude, longitude: WEATHER_DEFAULT.longitude };
  })();

  function weatherInfo(code, isDay) {
    var map = {
      0: ['晴', '☀️'], 1: ['大致晴朗', '🌤️'], 2: ['多云', '⛅'], 3: ['阴', '☁️'],
      45: ['有雾', '🌫️'], 48: ['雾凇', '🌫️'],
      51: ['小毛毛雨', '🌦️'], 53: ['毛毛雨', '🌦️'], 55: ['大毛毛雨', '🌧️'],
      56: ['冻毛毛雨', '🌧️'], 57: ['强冻毛毛雨', '🌧️'],
      61: ['小雨', '🌧️'], 63: ['中雨', '🌧️'], 65: ['大雨', '🌧️'],
      66: ['冻雨', '🌧️'], 67: ['强冻雨', '🌧️'],
      71: ['小雪', '🌨️'], 73: ['中雪', '🌨️'], 75: ['大雪', '❄️'], 77: ['雪粒', '🌨️'],
      80: ['阵雨', '🌦️'], 81: ['中阵雨', '🌧️'], 82: ['强阵雨', '⛈️'],
      85: ['阵雪', '🌨️'], 86: ['强阵雪', '❄️'],
      95: ['雷阵雨', '⛈️'], 96: ['雷阵雨伴冰雹', '⛈️'], 99: ['强雷阵雨伴冰雹', '⛈️']
    };
    var item = map[code] || ['天气未知', '🌡️'];
    var icon = item[1];
    if (isDay === 0 && (code === 0 || code === 1)) icon = code === 0 ? '🌙' : '🌙';
    return { text: item[0], icon: icon };
  }

  function roundTemp(v) {
    var n = Number(v);
    return isFinite(n) ? Math.round(n) : null;
  }

  function setWeatherText(id, text) {
    var el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  function renderWeather(data) {
    var cur = data && data.current;
    var daily = data && data.daily;
    if (!cur || !daily) throw new Error('weather payload invalid');
    var info = weatherInfo(cur.weather_code, cur.is_day);
    var t = roundTemp(cur.temperature_2m);
    var hi = roundTemp(daily.temperature_2m_max && daily.temperature_2m_max[0]);
    var lo = roundTemp(daily.temperature_2m_min && daily.temperature_2m_min[0]);
    var feels = roundTemp(cur.apparent_temperature);
    var tempText = t == null ? '—' : t + '°C';
    var feelsText = feels == null ? '—' : feels + '°C';
    var rangeText = hi == null && lo == null ? '—' : (hi == null ? '—' : hi + '°C') + ' / ' + (lo == null ? '—' : lo + '°C');
    var rain = daily.precipitation_probability_max && daily.precipitation_probability_max[0];
    var rainText = rain == null ? '—' : Math.round(Number(rain)) + '%';
    var humidText = (cur.relative_humidity_2m == null ? '—' : Math.round(Number(cur.relative_humidity_2m)) + '%') + ' / ' + (cur.wind_speed_10m == null ? '—' : Math.round(Number(cur.wind_speed_10m)) + ' km/h');
    var updatedIso = new Date().toISOString();
    setWeatherText('weather-city', weatherCity.name);
    setWeatherText('weather-icon', info.icon);
    setWeatherText('weather-temp', tempText);
    setWeatherText('weather-desc', info.text + ' · 体感 ' + feelsText);
    setWeatherText('weather-range', rangeText);
    setWeatherText('weather-rain', rainText);
    setWeatherText('weather-feels', feelsText);
    setWeatherText('weather-humid', humidText);
    setWeatherText('mw-city', weatherCity.name);
    setWeatherText('mw-icon', info.icon);
    var mwTemp = document.getElementById('mw-temp');
    if (mwTemp) mwTemp.innerHTML = t == null ? '—' : '<b>' + t + '</b><span>°C</span>';
    setWeatherText('mw-weather-text', info.text);
    setWeatherText('mw-feels-line', '体感 ' + feelsText);
    setWeatherText('mw-range', rangeText);
    setWeatherText('mw-rain', rainText);
    setWeatherText('mw-feels', feelsText);
    setWeatherText('mw-humid', humidText);
    var dateLabel = '';
    if (daily.time && daily.time[0]) {
      var d = new Date(daily.time[0] + 'T12:00:00+08:00');
      if (!isNaN(d.getTime())) {
        var mm = daily.time[0].slice(5, 7) - 0;
        var dd = daily.time[0].slice(8, 10) - 0;
        var wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
        setWeatherText('weather-date', mm + '月' + dd + '日 ' + wd);
        dateLabel = mm + ' 月 ' + dd + ' 日 · ' + wd;
      }
    }
    if (!dateLabel) dateLabel = cstDateLabel();
    setWeatherText('weather-updated', '数据来源 Open-Meteo · 更新于 ' + fmtTime(updatedIso, false));
    setWeatherText('mw-date', dateLabel + ' · 更新于 ' + fmtClockShort(updatedIso));
    setWeatherText('mw-updated', '数据来源 Open-Meteo · 更新于 ' + fmtTime(updatedIso, false));
  }

  function resetWeatherLoading() {
    setWeatherText('weather-desc', '正在获取今日天气…');
    setWeatherText('mw-city', weatherCity.name);
    setWeatherText('mw-weather-text', '正在获取今日天气…');
    setWeatherText('mw-feels-line', '');
    setWeatherText('mw-temp', '—');
    setWeatherText('mw-icon', '⛅');
    setWeatherText('mw-range', '—');
    setWeatherText('mw-rain', '—');
    setWeatherText('mw-feels', '—');
    setWeatherText('mw-humid', '—');
    setWeatherText('mw-date', cstDateLabel() + ' · 更新中…');
    setWeatherText('mw-updated', '数据来源 Open-Meteo');
  }

  var weatherLoaded = false;

  function loadWeather(showLoading) {
    var card = document.getElementById('weather-card');
    if (!card) return;
    if (showLoading || !weatherLoaded) resetWeatherLoading();
    var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + encodeURIComponent(weatherCity.latitude) +
      '&longitude=' + encodeURIComponent(weatherCity.longitude) +
      '&timezone=Asia%2FShanghai&forecast_days=1' +
      '&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max';
    var attempt = 0;
    function once() {
      attempt += 1;
      return fetchJsonWithTimeout(url, WEATHER_FETCH_TIMEOUT_MS).then(function (json) {
        if (!json) throw new Error('empty weather');
        weatherLoaded = true;
        setWeatherText('weather-city', weatherCity.name);
        setWeatherText('mw-city', weatherCity.name);
        renderWeather(json);
      }).catch(function (error) {
        if (attempt >= WEATHER_FETCH_ATTEMPTS) throw error;
        return new Promise(function (resolve) { window.setTimeout(resolve, 800); }).then(once);
      });
    }
    once().catch(function () {
      if (weatherLoaded) return;
      setWeatherText('weather-desc', '天气加载失败，稍后自动重试');
      setWeatherText('mw-weather-text', '天气加载失败，稍后自动重试');
      setWeatherText('mw-feels-line', '');
      setWeatherText('mw-date', cstDateLabel() + ' · 加载失败');
    });
  }

  function geocodeCity(name, fetchImpl) {
    var f = fetchImpl || fetch;
    var encoded = encodeURIComponent(name);
    return f('https://geocoding-api.open-meteo.com/v1/search?name=' + encoded + '&count=1&language=zh&format=json')
      .then(function (res) { return res.json(); })
      .then(function (json) {
        var r = json && json.results && json.results[0];
        if (r) return r;
        if (name.slice(-1) !== '市') {
          return f('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(name + '市') + '&count=1&language=zh&format=json')
            .then(function (res) { return res.json(); })
            .then(function (j) { return j && j.results && j.results[0] ? j.results[0] : null; });
        }
        return null;
      });
  }

  function initWeather() {
    var btns = [document.getElementById('weather-city-btn'), document.getElementById('mw-city-btn')].filter(function (b) { return !!b; });
    function setCityBtnsDisabled(disabled) {
      btns.forEach(function (b) { b.disabled = disabled; });
    }
    btns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var input = window.prompt('输入城市名（例如：南宁、北京、上海）', weatherCity.name);
        if (!input) return;
        var name = input.trim();
        if (!name) return;
        setCityBtnsDisabled(true);
        geocodeCity(name)
          .then(function (r) {
            if (!r) { window.alert('没有找到城市「' + name + '」，换个写法试试（例如加“市”）。'); return; }
            weatherCity = { name: r.name || name, latitude: Number(r.latitude), longitude: Number(r.longitude) };
            try { window.localStorage.setItem(WEATHER_CITY_KEY, JSON.stringify(weatherCity)); } catch (e) {}
            setWeatherText('weather-city', weatherCity.name);
            setWeatherText('mw-city', weatherCity.name);
            setWeatherText('weather-desc', '正在获取今日天气…');
            loadWeather(true);
          })
          .catch(function () { window.alert('城市搜索失败，请检查网络后重试。'); })
          .finally(function () { setCityBtnsDisabled(false); });
      });
    });
    setWeatherText('weather-city', weatherCity.name);
    setWeatherText('mw-city', weatherCity.name);
    loadWeather(true);
    setInterval(function () { loadWeather(false); }, 10 * 60 * 1000);
  }


  /* ------------------------- 每日 5 分钟新闻（公开 RSS 汇总） ------------------------- */
  var NEWS_URL = './news/daily.json';
  var NEWS_TIMEOUT_MS = 8000;
  var NEWS_STALE_MS = 10 * 60 * 1000;
  var newsState = { data: null, loading: false, error: false, loadedAt: 0, tab: 'world', modalOpen: false };

  function newsSafeUrl(u) {
    return /^https?:\/\//i.test(String(u || '')) ? String(u) : '';
  }

  function newsMetaText(data) {
    if (!data) return newsState.loading ? '正在读取今日新闻…' : '暂时无法读取今日新闻';
    var ms = Date.parse(data.updatedAt || '');
    var p = cstParts(isNaN(ms) ? Date.now() : ms);
    var wd = ['日', '一', '二', '三', '四', '五', '六'][p.wd];
    var mins = Number(data.readingMinutes) || 5;
    var total = Number(data.totalItems) || ((data.sections || []).reduce(function (n, sec) { return n + ((sec && sec.items && sec.items.length) || 0); }, 0));
    var updated = isNaN(ms) ? '' : ' · 更新于 ' + fmtClockShort(new Date(ms).toISOString());
    return p.m + ' 月 ' + p.d + ' 日 · 周' + wd + ' · 约 ' + mins + ' 分钟 · ' + total + ' 条' + updated;
  }

  function newsSectionItems(id) {
    var list = (newsState.data && newsState.data.sections) || [];
    for (var i = 0; i < list.length; i += 1) {
      if (list[i] && list[i].id === id && list[i].items) return list[i].items;
    }
    return [];
  }

  function newsSkeletonHtml() {
    var out = '';
    for (var i = 0; i < 4; i += 1) {
      out += '<div class="news-skel"><i></i><i></i><i></i><i></i></div>';
    }
    return out;
  }

  function newsListHtml() {
    if (!newsState.data) {
      if (newsState.loading) return newsSkeletonHtml();
      return '<div class="news-empty">暂时没能读取今日新闻<br>请检查网络后再试一次<br><button type="button" class="news-retry" data-news-retry>重新加载</button></div>';
    }
    var items = newsSectionItems(newsState.tab);
    if (!items.length) {
      return '<div class="news-empty">这个板块暂时没有新闻<br><button type="button" class="news-retry" data-news-retry>重新加载</button></div>';
    }
    var html = '';
    for (var i = 0; i < items.length; i += 1) {
      var it = items[i] || {};
      var url = newsSafeUrl(it.url);
      if (!url || !it.title) continue;
      var summary = it.summary ? '<p class="news-summary">' + esc(it.summary) + '</p>' : '';
      html += '<a class="news-item" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer" aria-label="' + esc(it.title + '，来源 ' + (it.source || '公开新闻源') + '，点击在新窗口打开原文') + '">' +
        '<span class="news-item-top"><span class="news-source">' + esc(it.source || '公开新闻源') + '</span><span class="news-time">' + esc(fmtShortTime(it.publishedAt)) + '</span></span>' +
        '<strong class="news-title">' + esc(it.title) + '</strong>' + summary +
        '<span class="news-link">查看原文 ' + svgExternal() + '</span>' +
      '</a>';
    }
    if (!html) return '<div class="news-empty">这个板块暂时没有可展示的新闻<br><button type="button" class="news-retry" data-news-retry>重新加载</button></div>';
    return html;
  }

  function renderNews() {
    var html = newsListHtml();
    var modalList = document.getElementById('news-modal-list');
    var mobileList = document.getElementById('m-news-list');
    if (modalList) modalList.innerHTML = html;
    if (mobileList) mobileList.innerHTML = html;
    var meta = newsMetaText(newsState.data);
    setText('news-modal-meta', meta);
    setText('m-news-date', meta);
    var tabs = document.querySelectorAll('[data-news-tab]');
    for (var i = 0; i < tabs.length; i += 1) {
      var on = tabs[i].getAttribute('data-news-tab') === newsState.tab;
      tabs[i].classList.toggle('active', on);
      tabs[i].setAttribute('aria-selected', on ? 'true' : 'false');
    }
  }

  function loadNews(force) {
    if (newsState.loading) return;
    if (!force && newsState.data && Date.now() - newsState.loadedAt < NEWS_STALE_MS) {
      renderNews();
      return;
    }
    newsState.loading = true;
    newsState.error = false;
    renderNews();
    fetchJsonWithTimeout(NEWS_URL + '?t=' + Date.now(), NEWS_TIMEOUT_MS)
      .then(function (data) {
        if (!data || !data.sections || !data.sections.length) throw new Error('empty news data');
        newsState.data = data;
        newsState.loadedAt = Date.now();
        newsState.error = false;
      })
      .catch(function () {
        newsState.error = true;
      })
      .finally(function () {
        newsState.loading = false;
        renderNews();
      });
  }

  function ensureNewsModal() {
    var modal = document.getElementById('news-modal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'news-modal';
    modal.className = 'modal-backdrop';
    modal.hidden = true;
    modal.innerHTML =
      '<div class="modal news-modal" role="dialog" aria-modal="true" aria-labelledby="news-title">' +
        '<div class="modal-head">' +
          '<div><h3 id="news-title">每日 5 分钟新闻</h3><p class="modal-sub" id="news-modal-meta">正在读取今日新闻…</p></div>' +
          '<button type="button" class="modal-close" data-nclose aria-label="关闭">✕</button>' +
        '</div>' +
        '<div class="news-tabs" role="tablist" aria-label="新闻板块">' +
          '<button type="button" class="news-tab" data-news-tab="world" role="tab" aria-selected="true">世界</button>' +
          '<button type="button" class="news-tab" data-news-tab="domestic" role="tab" aria-selected="false">国内</button>' +
        '</div>' +
        '<div class="news-body" id="news-modal-list" aria-live="polite"></div>' +
        '<p class="news-note">自动汇总自公开 RSS · 点击新闻卡片跳转原文 · 内容以来源网站为准</p>' +
      '</div>';
    document.body.appendChild(modal);
    modal.addEventListener('click', function (ev) {
      if (ev.target === modal || (ev.target.closest && ev.target.closest('[data-nclose]'))) closeNews();
    });
    return modal;
  }

  function openNews() {
    if (!isMobileViewport()) {
      closeRelogin();
      closeDetail();
      ensureNewsModal();
      newsState.modalOpen = true;
      var modal = document.getElementById('news-modal');
      renderNews();
      if (modal) modal.hidden = false;
      document.body.classList.add('modal-open');
      var btn = document.getElementById('news-open');
      if (btn) { btn.classList.add('active'); btn.setAttribute('aria-expanded', 'true'); }
    }
    loadNews(false);
  }

  function closeNews() {
    newsState.modalOpen = false;
    var modal = document.getElementById('news-modal');
    if (modal) modal.hidden = true;
    var btn = document.getElementById('news-open');
    if (btn) { btn.classList.remove('active'); btn.setAttribute('aria-expanded', 'false'); }
    if (!reloginState.project && !detailState.project) document.body.classList.remove('modal-open');
  }

  document.addEventListener('click', function (ev) {
    var closest = ev.target && ev.target.closest ? function (sel) { return ev.target.closest(sel); } : function () { return null; };
    var tab = closest('[data-news-tab]');
    if (tab) {
      ev.preventDefault();
      newsState.tab = tab.getAttribute('data-news-tab') === 'domestic' ? 'domestic' : 'world';
      renderNews();
      return;
    }
    var retry = closest('[data-news-retry]');
    if (retry) { ev.preventDefault(); loadNews(true); return; }
  });

  (function initNews() {
    var btn = document.getElementById('news-open');
    if (btn) btn.addEventListener('click', function (ev) { ev.preventDefault(); openNews(); });
    loadNews(false);
    setInterval(function () { if (newsState.data) loadNews(false); }, 30 * 60 * 1000);
  })();


  /* ------------------------- 定时自检（status/health.json） ------------------------- */
  var HEALTH_URL = './status/health.json';
  var HEALTH_TIMEOUT_MS = 8000;
  var HEALTH_FRESH_MS = 2 * 60 * 1000;
  var HEALTH_TONES = { ok: 'ok', warn: 'warn', error: 'error' };
  var HEALTH_TAGS = { ok: '正常', warn: '提醒', error: '异常' };
  var HEALTH_TITLES = { ok: '定时自检正常', warn: '定时自检有提醒', error: '定时自检发现异常' };
  var healthState = { data: null, loading: false, error: false, loadedAt: 0, modalOpen: false };

  function healthTone(data) {
    return data && HEALTH_TONES[data.overall] ? HEALTH_TONES[data.overall] : 'gray';
  }

  function healthTitle(data) {
    return data && HEALTH_TITLES[data.overall] ? HEALTH_TITLES[data.overall] : '定时自检';
  }

  function renderHealth() {
    var data = healthState.data;
    var tone = healthTone(data);
    var strip = document.getElementById('health-strip');
    if (strip) strip.setAttribute('data-tone', tone);
    setText('health-title', data ? healthTitle(data) : '定时自检');
    var desc = '正在读取最近一次自检结果…';
    if (data) desc = '最近检查 ' + fmtShortTime(data.updatedAt) + ' · ' + (data.summary || '已读取自检结果');
    else if (!healthState.loading) desc = '暂时读不到自检结果（不影响签到显示）';
    setText('health-desc', desc);
    var more = strip ? strip.querySelector('.health-more') : null;
    if (more) more.hidden = !data;
    var m = document.getElementById('m-health-strip');
    if (m) m.setAttribute('data-tone', tone);
    var mText = '正在读取定时自检…';
    if (data) mText = healthTitle(data) + ' · ' + fmtShortTime(data.updatedAt);
    else if (!healthState.loading) mText = '定时自检结果暂不可用';
    setText('m-health-text', mText);
    if (healthState.modalOpen) renderHealthModal();
  }

  function loadHealth(force) {
    if (healthState.loading) return;
    if (!force && healthState.data && Date.now() - healthState.loadedAt < HEALTH_FRESH_MS) {
      renderHealth();
      return;
    }
    healthState.loading = true;
    renderHealth();
    fetchJsonWithTimeout(HEALTH_URL + '?t=' + Date.now(), HEALTH_TIMEOUT_MS)
      .then(function (data) {
        if (!data || !data.overall || !Array.isArray(data.checks)) throw new Error('bad health data');
        healthState.data = data;
        healthState.loadedAt = Date.now();
        healthState.error = false;
      })
      .catch(function () {
        healthState.error = true;
      })
      .finally(function () {
        healthState.loading = false;
        renderHealth();
      });
  }

  function ensureHealthModal() {
    var modal = document.getElementById('health-modal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'health-modal';
    modal.className = 'modal-backdrop';
    modal.hidden = true;
    modal.innerHTML =
      '<div class="modal health-modal" role="dialog" aria-modal="true" aria-labelledby="health-modal-title">' +
        '<div class="modal-head">' +
          '<div><h3 id="health-modal-title">定时自检</h3><p class="modal-sub" id="health-modal-sub">正在读取…</p></div>' +
          '<button type="button" class="modal-close" data-hclose aria-label="关闭">✕</button>' +
        '</div>' +
        '<div class="health-list" id="health-modal-list"></div>' +
        '<p class="health-note">GitHub Actions 定时巡检看板访问、三个签到状态、余额刷新与每日新闻；只读取公开数据，不影响签到任务。</p>' +
      '</div>';
    document.body.appendChild(modal);
    modal.addEventListener('click', function (ev) {
      if (ev.target === modal || (ev.target.closest && ev.target.closest('[data-hclose]'))) closeHealth();
    });
    return modal;
  }

  function renderHealthModal() {
    var sub = document.getElementById('health-modal-sub');
    var list = document.getElementById('health-modal-list');
    if (!list) return;
    var data = healthState.data;
    if (!data) {
      if (sub) sub.textContent = healthState.loading ? '正在读取最近一次自检结果…' : '暂时读不到自检结果';
      list.innerHTML = '<div class="news-empty">暂时读不到自检结果<br>请检查网络后重试<br><button type="button" class="news-retry" data-health-retry>重新加载</button></div>';
      return;
    }
    if (sub) sub.textContent = '最近检查 ' + fmtShortTime(data.updatedAt) + '（北京时间） · ' + (data.summary || '');
    var checks = Array.isArray(data.checks) ? data.checks : [];
    var html = '';
    for (var i = 0; i < checks.length; i += 1) {
      var c = checks[i] || {};
      var tone = HEALTH_TONES[c.status] || 'gray';
      var tag = HEALTH_TAGS[c.status] || '—';
      html += '<div class="health-row" data-tone="' + esc(tone) + '">' +
        '<span class="health-dot" aria-hidden="true"></span>' +
        '<div class="health-row-main"><b>' + esc(c.name || '检查项') + '</b><p>' + esc(c.detail || '') + '</p></div>' +
        '<span class="health-tag">' + esc(tag) + '</span>' +
      '</div>';
    }
    if (!html) html = '<div class="news-empty">本次自检没有返回检查项</div>';
    list.innerHTML = html;
  }

  function openHealth() {
    closeRelogin();
    closeDetail();
    if (newsState.modalOpen) closeNews();
    ensureHealthModal();
    healthState.modalOpen = true;
    renderHealthModal();
    var modal = document.getElementById('health-modal');
    if (modal) modal.hidden = false;
    document.body.classList.add('modal-open');
    loadHealth(false);
  }

  function closeHealth() {
    healthState.modalOpen = false;
    var modal = document.getElementById('health-modal');
    if (modal) modal.hidden = true;
    if (!reloginState.project && !detailState.project && !newsState.modalOpen) document.body.classList.remove('modal-open');
  }

  document.addEventListener('click', function (ev) {
    var closest = ev.target && ev.target.closest ? function (sel) { return ev.target.closest(sel); } : function () { return null; };
    var openBtn = closest('[data-health-open]');
    if (openBtn) { ev.preventDefault(); openHealth(); return; }
    var retryBtn = closest('[data-health-retry]');
    if (retryBtn) { ev.preventDefault(); loadHealth(true); return; }
  });

  (function initHealth() {
    loadHealth(false);
    setInterval(function () { loadHealth(false); }, 60 * 1000);
  })();

  initMotion();
  initSlogans();
  renderHeroDate();
  syncMobilePages();
  refresh();
  setInterval(renderHeroDate, 60000);
  try {
    var qs = new URLSearchParams(window.location.search);
    var auto = qs.get('relogin');
    if (auto && projectById(auto)) setTimeout(function () { openRelogin(auto); }, 400);
  } catch (e) {}
  setInterval(refresh, REFRESH_MS);
  initWeather();
})();