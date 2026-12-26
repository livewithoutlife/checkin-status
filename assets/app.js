/* 每日自动签到 · 运行看板 v3.1 —— 纯静态前端：读取 status/*.json 并渲染（桌面 Bento + 手机原生列表 / 原地展开） */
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

    /* 手机端（v3.1 方案 F）：原生列表行 + 原地展开面板 */
    var isOpen = expandedProject === p.id;
    var mSub = '<em class="m-status tone-' + esc(m.tone) + '">' + esc(m.pillText) + '</em>' +
      (m.shortStats.length ? ' · ' + esc(m.shortStats.join(' · ')) : (m.data ? '' : ' · 稍后自动重试'));
    var mUnit = m.unit ? '<span>' + esc(m.unit) + '</span>' : '';
    var expTiles = m.tiles.map(function (mt) {
      return '<div class="m-exp-stat"><span>' + esc(mt.label || '—') + '</span><b>' + esc(formatMetricValue(mt.value) || '—') + '</b></div>';
    }).join('');
    var expRun = m.lastRun
      ? esc(fmtShortTime(m.lastRun.at)) + ' · ' + esc(fmtTrigger(m.lastRun.trigger)) + ' · ' + esc(m.lastRun.ok === false ? (m.lastRun.label || '失败') : '成功')
      : '暂无运行记录';
    var expNote = m.note || m.headline || '';
    var expChips = m.chips.length ? '<div class="m-exp-chips">' + chipsHtml(m.chips) + '</div>' : '';
    var expChevron = '<svg viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="m5 3 4 4-4 4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    var lockSvg = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="M8 11V8a4 4 0 0 1 8 0v3" stroke="currentColor" stroke-width="1.8"/></svg>';
    var mobileHtml =
      '<div class="m-row">' +
        '<span class="mark ' + esc(p.markClass) + '">' + esc(p.mark) + '</span>' +
        '<div class="m-info">' +
          '<b class="m-name">' + esc(m.displayName) + '</b>' +
          '<span class="m-sub">' + mSub + '</span>' +
        '</div>' +
        '<div class="m-amt"><b>' + esc(m.mainValue) + '</b>' + mUnit + '</div>' +
        '<span class="m-chev" aria-hidden="true">' + expChevron + '</span>' +
      '</div>' +
      '<div class="m-exp" id="m-exp-' + esc(p.id) + '">' +
        (expNote ? '<p class="m-exp-desc">' + esc(expNote) + '</p>' : '') +
        (m.data ? '<div class="m-exp-grid">' + expTiles + '</div>' : '') +
        '<div class="m-exp-run"><span>最近运行</span><b>' + esc(expRun) + '</b></div>' +
        expChips +
        '<div class="m-exp-actions">' +
          '<button type="button" class="btn-primary" data-relogin="' + esc(p.id) + '">' + svgRefresh() + '重新登录</button>' +
          '<a class="m-log-btn" href="' + esc(m.repo) + '" target="_blank" rel="noopener noreferrer">运行日志 ' + svgExternal() + '</a>' +
        '</div>' +
        '<div class="m-exp-tip">' + lockSvg + '重新登录会在云端更新凭据，无需电脑 · 不影响其他签到</div>' +
      '</div>';

    return '<article class="card' + (isOpen ? ' is-open' : '') + '" data-project="' + esc(p.id) + '" data-tone="' + esc(m.tone) + '" data-expanded="' + (isOpen ? 'true' : 'false') + '" tabindex="0" aria-expanded="' + (isOpen ? 'true' : 'false') + '" aria-label="' + esc(m.displayName + '，' + m.pillText + '，点击展开详情') + '">' +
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
          '<a class="btn link repo-link" href="' + esc(m.repo) + '" target="_blank" rel="noopener noreferrer" title="查看仓库 / 运行日志">日志 ' + svgExternal() + '</a>' +
          '<button type="button" class="' + btnCls + '" data-relogin="' + esc(p.id) + '">' + svgRefresh() + '重新登录</button>' +
        '</div>' +
      '</div>' +
      mobileHtml +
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
  var expandedProject = null;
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
    setText('ma-next-time', nextTime);
    setText('ma-eta', etaText);
    var maSteps = document.getElementById('ma-steps');
    if (maSteps) {
      maSteps.innerHTML = rows.map(function (r) {
        var nm = SHORT_NAMES[r.p.id] || r.p.name.replace('每日签到', '');
        return '<span class="ma-step" data-project="' + esc(r.p.id) + '"><i></i><b>' + esc(fmtMinutes(r.t)) + '</b><span>' + esc(nm) + '</span></span>';
      }).join('<em class="ma-line" aria-hidden="true"></em>');
    }
    heroNextTime = nextTime;
    heroNextNames = names.join(' / ');
    return { nextTime: nextTime, names: names };
  }

  function renderOverview(dataById) {
    var total = PROJECTS.length;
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
    var headline;
    if (!loaded) headline = '暂时无法<span>读取签到状态</span>。';
    else if (allComplete) headline = '今天，<span>全部签好了</span>。';
    else if (attention > 0) headline = '有一项，<span>需要你看一眼</span>。';
    else if (pending > 0) headline = '今天的签到，<span>正在路上</span>。';
    else headline = '今天的状态，<span>正在同步</span>。';
    var titleEl = document.getElementById('hero-title');
    if (titleEl) titleEl.innerHTML = headline;

    var liveTone = allComplete ? 'green' : (attention > 0 || !loaded ? 'red' : (pending > 0 ? 'blue' : 'gray'));
    var liveText = allComplete ? 'ALL GOOD' : (attention > 0 || !loaded ? 'NEEDS ATTENTION' : (pending > 0 ? 'IN PROGRESS' : 'SYNCING'));
    var liveEl = document.getElementById('summary-live');
    if (liveEl) liveEl.className = 'live tone-' + liveTone;
    setText('summary-live-text', liveText);
    setText('summary-done', loaded ? done : '—');
    setText('summary-total', total);
    var statusEl = document.getElementById('summary-status');
    if (statusEl) {
      statusEl.textContent = !loaded ? '读取失败' : (allComplete ? '全部已完成' : (attention > 0 ? '有 ' + attention + ' 项需查看' : (pending > 0 ? '等待今日签到' : '同步中')));
      statusEl.className = attention > 0 || !loaded ? 'bad' : (pending > 0 ? 'warn' : '');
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
      var cls = attention > 0 || !loaded ? 'bad' : (pending > 0 || !allComplete ? 'warn' : '');
      hr.className = 'hero-right' + (cls ? ' ' + cls : '');
      hr.innerHTML = '<strong>' + (loaded ? done : '—') + ' / ' + total + '</strong> 项签到已完成<br>下次自动运行 <b>' + esc(nextTime) + '</b>' + (nextNames ? '（' + esc(nextNames) + '）' : '') + ' · 每 60 秒自动刷新';
    }
    var hm = document.getElementById('hero-meta');
    if (hm) {
      var mTone = attention > 0 || !loaded ? 'red' : (pending > 0 || !allComplete ? 'amber' : 'green');
      var mLabel = !loaded ? '暂时无法读取' : (attention > 0 ? (done + ' / ' + total + ' 已完成 · ' + attention + ' 项需查看') : (done + ' / ' + total + ' 已完成'));
      if (allComplete) mLabel = '✓ ' + mLabel;
      hm.innerHTML = '<b class="tone-' + mTone + '">' + esc(mLabel) + '</b><i></i><span>下次 ' + esc(nextTime) + (nextNames ? ' · ' + esc(nextNames) : '') + '</span>';
    }
    var mu = document.getElementById('mobile-updated');
    if (mu) mu.textContent = latestUpdated ? fmtClockShort(new Date(latestUpdated).toISOString()) : '—';
  }

  function render(dataById) {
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
    if (expandedProject) syncExpandedCards();
    if (firstRender) {
      hasRenderedCards = true;
      observeReveals(root);
    }
    renderOverview(dataById);
    window.requestAnimationFrame(updateParallax);

    var stale = document.getElementById('stale-warn');
    if (!stale) {
      stale = document.createElement('p');
      stale.id = 'stale-warn';
      stale.className = 'stale-warn';
      root.parentNode.insertBefore(stale, root);
    }
    if (anyOk && newest > 0 && Date.now() - newest > STALE_HOURS * 3600 * 1000) {
      var hrs = Math.floor((Date.now() - newest) / 3600000);
      stale.textContent = '提示：状态数据已 ' + hrs + ' 小时未更新，自动任务可能暂停或状态同步失败，请到仓库 Actions 页面查看。';
      stale.style.display = '';
    } else {
      stale.style.display = 'none';
    }
  }

  /* ------------------------- 手机端：点一行原地展开详情 ------------------------- */
  function isMobileViewport() {
    return !!(window.matchMedia && window.matchMedia('(max-width: 720px)').matches);
  }

  function syncExpandedCards() {
    var cards = document.querySelectorAll('#cards .card');
    for (var i = 0; i < cards.length; i += 1) {
      var c = cards[i];
      var open = expandedProject === c.getAttribute('data-project');
      c.setAttribute('data-expanded', open ? 'true' : 'false');
      c.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) c.classList.add('is-open');
      else c.classList.remove('is-open');
    }
  }

  function toggleExpand(id) {
    if (!isMobileViewport() || !projectById(id)) return;
    expandedProject = expandedProject === id ? null : id;
    syncExpandedCards();
    if (expandedProject === id) {
      var sel = '#cards .card[data-project="' + id + '"]';
      var card = document.querySelector(sel);
      if (card) {
        window.setTimeout(function () {
          if (card && expandedProject === id && isMobileViewport()) {
            card.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
          }
        }, 160);
      }
    }
  }
  function loadOne(project) {
    var url = './status/' + project.id + '.json?t=' + Date.now();
    return fetch(url, { cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (json) {
      return json && typeof json === 'object' ? json : null;
    }).catch(function () { return null; });
  }

  function refresh() {
    Promise.all(PROJECTS.map(loadOne)).then(function (list) {
      var map = {};
      PROJECTS.forEach(function (p, i) { map[p.id] = list[i]; });
      render(map);
      var el = document.getElementById('fetched-at');
      if (el) el.textContent = fmtTime(new Date().toISOString(), true);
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

  document.addEventListener('click', function (ev) {
    var btn = ev.target.closest ? ev.target.closest('[data-relogin]') : null;
    if (btn) { ev.preventDefault(); openRelogin(btn.getAttribute('data-relogin')); return; }
    if (!isMobileViewport()) return;
    // 方案 F：手机端点一行空白处原地展开 / 收起；展开面板里的按钮和链接保持各自功能
    if (ev.target.closest && ev.target.closest('.m-exp')) return;
    var card = ev.target.closest ? ev.target.closest('#cards .card') : null;
    if (card) toggleExpand(card.getAttribute('data-project'));
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      if (reloginState.project) closeRelogin();
      return;
    }
    if ((ev.key === 'Enter' || ev.key === ' ') && isMobileViewport() && ev.target && ev.target.closest) {
      var card = ev.target.closest('#cards .card');
      if (card && ev.target === card) { ev.preventDefault(); toggleExpand(card.getAttribute('data-project')); }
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
    setWeatherText('weather-city', weatherCity.name);
    setWeatherText('weather-icon', info.icon);
    setWeatherText('weather-temp', (t == null ? '—' : t + '°C'));
    setWeatherText('weather-desc', info.text + ' · 体感 ' + (roundTemp(cur.apparent_temperature) == null ? '—' : roundTemp(cur.apparent_temperature) + '°C'));
    setWeatherText('weather-desc-mobile', info.text);
    setWeatherText('weather-range', hi == null && lo == null ? '—' : (hi == null ? '—' : hi + '°C') + ' / ' + (lo == null ? '—' : lo + '°C'));
    var rain = daily.precipitation_probability_max && daily.precipitation_probability_max[0];
    setWeatherText('weather-rain', rain == null ? '—' : Math.round(Number(rain)) + '%');
    setWeatherText('weather-feels', roundTemp(cur.apparent_temperature) == null ? '—' : roundTemp(cur.apparent_temperature) + '°C');
    setWeatherText('weather-humid', (cur.relative_humidity_2m == null ? '—' : Math.round(Number(cur.relative_humidity_2m)) + '%') + ' / ' + (cur.wind_speed_10m == null ? '—' : Math.round(Number(cur.wind_speed_10m)) + ' km/h'));
    if (daily.time && daily.time[0]) {
      var d = new Date(daily.time[0] + 'T12:00:00+08:00');
      if (!isNaN(d.getTime())) {
        var mm = daily.time[0].slice(5, 7) - 0;
        var dd = daily.time[0].slice(8, 10) - 0;
        var wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
        setWeatherText('weather-date', mm + '月' + dd + '日 ' + wd);
      }
    }
    setWeatherText('weather-updated', '数据来源 Open-Meteo · 更新于 ' + fmtTime(new Date().toISOString(), false));
  }

  function loadWeather() {
    var card = document.getElementById('weather-card');
    if (!card) return;
    setWeatherText('weather-desc-mobile', '');
    var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + encodeURIComponent(weatherCity.latitude) +
      '&longitude=' + encodeURIComponent(weatherCity.longitude) +
      '&timezone=Asia%2FShanghai&forecast_days=1' +
      '&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max';
    fetch(url, { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (json) {
        setWeatherText('weather-city', weatherCity.name);
        renderWeather(json);
      })
      .catch(function () {
        setWeatherText('weather-desc', '天气加载失败，稍后自动重试');
        setWeatherText('weather-desc-mobile', '加载失败');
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
    var btn = document.getElementById('weather-city-btn');
    if (btn) {
      btn.addEventListener('click', function () {
        var input = window.prompt('输入城市名（例如：南宁、北京、上海）', weatherCity.name);
        if (!input) return;
        var name = input.trim();
        if (!name) return;
        btn.disabled = true;
        geocodeCity(name)
          .then(function (r) {
            if (!r) { window.alert('没有找到城市「' + name + '」，换个写法试试（例如加“市”）。'); return; }
            weatherCity = { name: r.name || name, latitude: Number(r.latitude), longitude: Number(r.longitude) };
            try { window.localStorage.setItem(WEATHER_CITY_KEY, JSON.stringify(weatherCity)); } catch (e) {}
            setWeatherText('weather-city', weatherCity.name);
            setWeatherText('weather-desc', '正在获取今日天气…');
            loadWeather();
          })
          .catch(function () { window.alert('城市搜索失败，请检查网络后重试。'); })
          .finally(function () { btn.disabled = false; });
      });
    }
    setWeatherText('weather-city', weatherCity.name);
    loadWeather();
    setInterval(loadWeather, 10 * 60 * 1000);
  }

  initMotion();
  renderHeroDate();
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