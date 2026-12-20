/* 每日自动签到 · 运行看板 —— 纯静态前端：读取 status/trae.json 与 status/doubao.json 并渲染 */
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
        '<div class="card-actions">' +
          '<button type="button" class="relogin-btn" data-relogin="' + esc(p.id) + '">' +
            '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M13.5 2.5v3h-3"/></svg>' +
            '重新登录（云端扫码）' +
          '</button>' +
          '<a class="repo-link" href="' + esc(repo) + '" target="_blank" rel="noopener noreferrer">查看仓库 / 运行日志 ' + svgExternal() + '</a>' +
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

  function render(dataById) {
    var root = document.getElementById('cards');
    var html = '';
    var newest = 0;
    var anyOk = false;
    var firstRender = !hasRenderedCards;
    PROJECTS.forEach(function (p, index) {
      var data = dataById[p.id] || null;
      var cardHtml = cardShell(p, data);
      if (firstRender) {
        html += '<div class="card-motion reveal" style="--reveal-delay:' + (180 + index * 110) + 'ms">' + cardHtml + '</div>';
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
    if (btn) { ev.preventDefault(); openRelogin(btn.getAttribute('data-relogin')); }
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && reloginState.project) closeRelogin();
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
  refresh();
  try {
    var qs = new URLSearchParams(window.location.search);
    var auto = qs.get('relogin');
    if (auto && projectById(auto)) setTimeout(function () { openRelogin(auto); }, 400);
  } catch (e) {}
  setInterval(refresh, REFRESH_MS);
  initWeather();
})();