/* 每日自动签到 · 运行看板 —— 纯静态前端：读取 status/trae.json 与 status/doubao.json 并渲染 */
(function () {
  'use strict';

  var PROJECTS = [
    { id: 'trae', name: 'TRAE 每日签到', sub: 'Trae CN 每日签到 · GitHub Actions 定时', mark: 'T', markClass: 'mark-trae', repo: 'https://github.com/livewithoutlife/trae-daily-checkin' },
    { id: 'doubao', name: '豆包每日签到', sub: '豆包「天天领额度」· GitHub Actions 定时', mark: '豆', markClass: 'mark-doubao', repo: 'https://github.com/livewithoutlife/doubao-daily-checkin' }
  ];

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

  function cardShell(p, data) {
    var state = (data && data.today && data.today.state) || (data ? 'unknown' : 'none');
    var meta = STATE_META[state] || STATE_META.unknown;
    var name = (data && data.name) || p.name;
    var sub = (data && data.tagline) || p.sub;
    var repo = (data && data.repo) || p.repo;
    var tone = meta.tone;

    var pillText = meta.pill;
    if (state === 'none' && !data) pillText = '加载失败';
    var headline = (data && data.today && (data.today.headline || data.today.message)) || (data ? '今日状态待更新' : '暂时无法获取状态');
    var message = (data && data.today && data.today.message) || (data ? '' : '状态文件读取失败，稍后会自动重试；请检查网络或仓库 Pages 是否正常。');

    var metrics = (data && Array.isArray(data.metrics) && data.metrics.length) ? data.metrics.slice(0, 3) : [];
    while (metrics.length < 3) metrics.push({ label: '—', value: '—' });

    var metricsHtml = metrics.map(function (mt) {
      var cls = 'metric' + (mt.tone ? ' metric-' + esc(mt.tone) : '');
      return '<div class="' + cls + '">' +
        '<p class="metric-k">' + esc(mt.label) + '</p>' +
        '<p class="metric-v">' + esc(mt.value) + '</p>' +
        (mt.sub ? '<p class="metric-s">' + esc(mt.sub) + '</p>' : '') +
        '</div>';
    }).join('');

    var lastRun = data && data.lastRun;
    var lastRunHtml = lastRun
      ? '<span class="v">' + esc(fmtTime(lastRun.at, true)) + '</span>'
      : '<span class="v">—</span>';

    var chips = '';
    if (data) {
      if (lastRun) {
        var okChip = lastRun.ok === false
          ? '<span class="chip bad">本次结果：' + esc(lastRun.label || '失败') + '</span>'
          : '<span class="chip ok">本次结果：' + esc(lastRun.label || '正常') + '</span>';
        chips += okChip;
        chips += '<span class="chip">' + esc(fmtTrigger(lastRun.trigger)) + '</span>';
      }
      var hasStreakMetric = metrics.some(function (m) { return String(m.label || '').indexOf('连续正常') >= 0; });
      if (typeof data.streakOkDays === 'number' && !hasStreakMetric) {
        chips += '<span class="chip ' + (data.streakOkDays > 0 ? 'ok' : 'warn') + '">连续正常 ' + data.streakOkDays + ' 天</span>';
      }
      if (data.auth) {
        if (data.auth.ok === false) chips += '<span class="chip bad">登录已过期 · 需重新扫码</span>';
        else if (data.auth.ok === true) chips += '<span class="chip ok">登录有效</span>';
      }
      if (typeof data.accounts === 'number' && data.accounts > 0) {
        chips += '<span class="chip">账号数 ' + data.accounts + '</span>';
      }
    }

    var updatedHtml = data && data.updatedAt
      ? '<div class="foot-row"><span class="k">状态更新时间</span><span class="v">' + esc(fmtTime(data.updatedAt, true)) + '（北京时间）</span></div>'
      : '';

    return '<article class="card" data-project="' + esc(p.id) + '" data-tone="' + esc(tone) + '">' +
      '<div class="card-top">' +
        '<div class="brand"><span class="brand-mark ' + esc(p.markClass) + '">' + esc(p.mark) + '</span>' +
          '<div><h2>' + esc(name) + '</h2><p class="brand-sub">' + esc(sub) + '</p></div>' +
        '</div>' +
        '<span class="pill tone-' + esc(tone) + '"><span class="pill-dot"></span>' + esc(pillText) + '</span>' +
      '</div>' +
      '<div class="headline-block">' +
        '<p class="headline tone-text-' + esc(tone) + '">' + esc(headline) + '</p>' +
        (message ? '<p class="headline-msg">' + esc(message) + '</p>' : '') +
      '</div>' +
      '<div class="metrics">' + metricsHtml + '</div>' +
      '<div class="card-foot">' +
        '<div class="foot-row"><span class="k">最近一次运行</span>' + lastRunHtml + '</div>' +
        updatedHtml +
        (chips ? '<div class="foot-badges">' + chips + '</div>' : '') +
        '<a class="repo-link" href="' + esc(repo) + '" target="_blank" rel="noopener noreferrer">查看仓库 / 运行日志 ' + svgExternal() + '</a>' +
      '</div>' +
    '</article>';
  }

  function render(dataById) {
    var root = document.getElementById('cards');
    var html = '';
    var newest = 0;
    var anyOk = false;
    PROJECTS.forEach(function (p) {
      var data = dataById[p.id] || null;
      html += cardShell(p, data);
      if (data && data.updatedAt) {
        anyOk = true;
        var t = Date.parse(data.updatedAt);
        if (!isNaN(t) && t > newest) newest = t;
      }
    });
    root.innerHTML = html;

    var stale = document.getElementById('stale-warn');
    if (!stale) {
      stale = document.createElement('p');
      stale.id = 'stale-warn';
      stale.className = 'stale-warn';
      root.parentNode.insertBefore(stale, root);
    }
    if (anyOk && newest > 0 && Date.now() - newest > STALE_HOURS * 3600 * 1000) {
      var hrs = Math.floor((Date.now() - newest) / 3600000);
      stale.textContent = '提示：状态数据已 ' + hrs + ' 小时未更新，Auto 任务可能暂停或状态同步失败，请到仓库 Actions 页面查看。';
      stale.style.display = '';
    } else {
      stale.style.display = 'none';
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

  refresh();
  setInterval(refresh, REFRESH_MS);
})();