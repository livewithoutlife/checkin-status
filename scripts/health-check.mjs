#!/usr/bin/env node
/**
 * 定时自检：检查看板可访问性、三个签到公开状态、余额刷新新鲜度、每日新闻与新闻工作流。
 * 只读公开接口 / 公开状态文件，不会签到、不会改写任何登录凭据或签到状态；仅生成 status/health.json。
 * 无论检查结果正常或异常都以 0 退出并写出报告，由看板展示异常项。
 */
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_FILE = process.env.HEALTH_OUT_FILE || path.join(ROOT, 'status', 'health.json');
const SITE = 'https://livewithoutlife.github.io/checkin-status/';
const RAW = 'https://raw.githubusercontent.com/livewithoutlife/checkin-status/main/';
const API_REPO = 'https://api.github.com/repos/livewithoutlife/checkin-status';
const UA = 'Mozilla/5.0 (compatible; CheckinStatusHealthBot/1.0; +https://github.com/livewithoutlife/checkin-status)';

const OK_STATES = new Set(['success', 'already', 'skipped']);
const PENDING_STATES = new Set(['pending']);
const FAIL_STATE_LABELS = {
  error: '运行异常',
  auth_expired: '登录已过期',
  no_task: '无签到任务',
  rate_limited: '接口限流',
  disabled: '活动未开放',
  none: '暂无数据',
  unknown: '未知状态'
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function pad(n) { return n < 10 ? '0' + n : '' + n; }

function beijingParts(ms = Date.now()) {
  const d = new Date(ms + 8 * 3600 * 1000);
  return {
    y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(),
    h: d.getUTCHours(), min: d.getUTCMinutes()
  };
}

function beijingDate(ms = Date.now()) {
  const p = beijingParts(ms);
  return p.y + '-' + pad(p.m) + '-' + pad(p.d);
}

function fmtBeijing(ms) {
  if (!isFinite(ms)) return '—';
  const p = beijingParts(ms);
  const now = beijingParts();
  const hm = pad(p.h) + ':' + pad(p.min);
  if (p.y === now.y && p.m === now.m && p.d === now.d) return hm;
  return p.m + '/' + p.d + ' ' + hm;
}

async function request(url, { attempts = 3, timeout = 12000, retryDelay = 1200, headers = {} } = {}) {
  let lastErr;
  for (let i = 1; i <= attempts; i += 1) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': UA,
          'Cache-Control': 'no-cache',
          'Pragma': 'no-cache',
          ...headers
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeout)
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res;
    } catch (err) {
      lastErr = err;
      if (i < attempts) await sleep(retryDelay * i);
    }
  }
  throw lastErr;
}

async function fetchJson(url, opts) {
  const res = await request(url, opts);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('返回内容不是有效 JSON');
  }
}

async function checkSite() {
  const targets = [
    { name: '看板页面', url: SITE, must: 'CHECKIN' },
    { name: '脚本文件', url: SITE + 'assets/app.js', must: 'checkin' },
    { name: '样式文件', url: SITE + 'assets/style.css', must: '--bg' }
  ];
  for (const target of targets) {
    try {
      const res = await request(target.url + '?t=' + Date.now(), { attempts: 4, timeout: 12000, retryDelay: 1500 });
      const text = await res.text();
      if (!text || !text.includes(target.must)) throw new Error('内容不完整');
    } catch (err) {
      return {
        id: 'site',
        name: '看板访问',
        status: 'error',
        detail: `${target.name}暂时无法访问（${err && err.message ? err.message : '网络错误'}）`
      };
    }
  }
  return { id: 'site', name: '看板访问', status: 'ok', detail: '页面、脚本与样式均可正常访问' };
}

async function checkService(id, name) {
  const data = await fetchJson(`${RAW}status/${id}.json?t=${Date.now()}`, { attempts: 3, timeout: 10000, retryDelay: 1200 });
  const now = Date.now();
  const today = beijingDate(now);
  const bj = beijingParts(now);
  const beforeMorning = bj.h * 60 + bj.min < 9 * 60;

  const todayObj = data && data.today ? data.today : {};
  const state = String(todayObj.state || 'unknown');
  const date = String(todayObj.date || '');
  const errors = [];
  const notes = [];
  let status = 'ok';

  const setWarn = (msg) => { if (status === 'ok') status = 'warn'; notes.push(msg); };
  const setError = (msg) => { status = 'error'; errors.push(msg); };

  if (OK_STATES.has(state)) {
    // 正常
  } else if (PENDING_STATES.has(state)) {
    setWarn('今日签到待执行');
  } else {
    setError('今日状态：' + (FAIL_STATE_LABELS[state] || state));
  }

  if (date !== today) {
    if (beforeMorning && status !== 'error') {
      setWarn(`今日状态尚未更新（当前为 ${date || '未知日期'}，09:00 前属正常）`);
    } else {
      setError(`状态日期为 ${date || '未知'}，不是今天`);
    }
  }

  const updatedMs = Date.parse(data && data.updatedAt ? data.updatedAt : '');
  if (!isFinite(updatedMs)) {
    setError('缺少状态更新时间');
  } else {
    const ageH = (now - updatedMs) / 3600000;
    if (ageH > 30) setError(`状态已 ${Math.round(ageH)} 小时未更新`);
    else if (ageH > 18) setWarn(`状态已 ${Math.round(ageH)} 小时未更新`);
  }

  const bal = (data && data.balance) || {};
  const balMs = Date.parse(bal.updatedAt || '');
  if (id === 'trae' || id === 'workbuddy') {
    if (!isFinite(balMs)) {
      setWarn('余额尚未刷新');
    } else {
      const balAge = (now - balMs) / 3600000;
      if (balAge > 24) setError(`余额已 ${Math.round(balAge)} 小时未更新`);
      else if (balAge > 6) setWarn(`余额已 ${Math.round(balAge)} 小时未更新`);
    }
    if (bal.available == null) setWarn('余额数据暂未返回');
  }

  const parts = [];
  if (errors.length) parts.push(...errors);
  else parts.push(OK_STATES.has(state) ? (todayObj.headline || '今日签到正常') : '今日签到待执行');
  if (notes.length) parts.push(...notes);
  if (isFinite(updatedMs)) parts.push('状态更新于 ' + fmtBeijing(updatedMs));
  if ((id === 'trae' || id === 'workbuddy') && isFinite(balMs)) parts.push('余额刷新于 ' + fmtBeijing(balMs));

  return {
    id,
    name,
    status,
    detail: Array.from(new Set(parts)).join(' · ')
  };
}

async function checkNews() {
  const data = await fetchJson(`${RAW}news/daily.json?t=${Date.now()}`, { attempts: 3, timeout: 12000, retryDelay: 1200 });
  const sections = Array.isArray(data && data.sections) ? data.sections : [];
  const findItems = (id) => {
    const sec = sections.find((s) => s && s.id === id);
    return sec && Array.isArray(sec.items) ? sec.items : [];
  };
  const world = findItems('world');
  const domestic = findItems('domestic');
  const errors = [];
  const warns = [];
  let status = 'ok';

  if (world.length < 4) errors.push(`世界板块仅 ${world.length} 条`);
  if (domestic.length < 4) errors.push(`国内板块仅 ${domestic.length} 条`);
  const all = [...world, ...domestic];
  if (all.some((it) => !it || !it.title || !/^https?:\/\//i.test(String(it.url || '')))) {
    warns.push('部分条目缺少标题或原文链接');
  }

  const updatedMs = Date.parse(data && data.updatedAt ? data.updatedAt : '');
  if (!isFinite(updatedMs)) errors.push('缺少新闻更新时间');
  else {
    const ageH = (Date.now() - updatedMs) / 3600000;
    if (ageH > 36) errors.push(`新闻已 ${Math.round(ageH)} 小时未更新`);
    else if (ageH > 28) warns.push(`新闻已 ${Math.round(ageH)} 小时未更新`);
  }

  if (errors.length) status = 'error';
  else if (warns.length) status = 'warn';

  const samples = [];
  if (world[0]) samples.push(world[0]);
  if (domestic[0]) samples.push(domestic[0]);
  let okLinks = 0;
  let badLinks = 0;
  await Promise.all(samples.map(async (it) => {
    try {
      const res = await fetch(it.url, {
        headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml' },
        redirect: 'follow',
        signal: AbortSignal.timeout(10000)
      });
      try { if (res.body) await res.body.cancel(); } catch {}
      if (res.status >= 400) throw new Error('HTTP ' + res.status);
      okLinks += 1;
    } catch {
      badLinks += 1;
    }
  }));
  if (badLinks > 0) {
    if (status === 'ok') status = 'warn';
    warns.push(`抽查 ${samples.length} 条原文链接，${badLinks} 条暂时无法访问`);
  }

  const parts = [];
  if (errors.length) parts.push(...errors);
  else parts.push(`世界 ${world.length} 条 / 国内 ${domestic.length} 条`);
  if (warns.length) parts.push(...warns);
  if (isFinite(updatedMs)) parts.push('更新于 ' + fmtBeijing(updatedMs));
  if (samples.length && okLinks === samples.length) parts.push(`抽查 ${samples.length} 条原文链接正常`);

  return { id: 'news', name: '每日新闻', status, detail: Array.from(new Set(parts)).join(' · ') };
}

async function checkNewsWorkflow() {
  const token = process.env.GITHUB_TOKEN || '';
  if (!token) {
    return { id: 'news-workflow', name: '新闻定时任务', status: 'warn', detail: '未配置读取令牌，跳过运行记录检查' };
  }
  try {
    const data = await fetchJson(`${API_REPO}/actions/workflows/daily-news.yml/runs?per_page=1`, {
      attempts: 2,
      timeout: 10000,
      retryDelay: 1000,
      headers: {
        'Authorization': 'Bearer ' + token,
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      }
    });
    const run = (data && Array.isArray(data.workflow_runs) ? data.workflow_runs[0] : null);
    if (!run) return { id: 'news-workflow', name: '新闻定时任务', status: 'warn', detail: '尚无运行记录' };
    const at = Date.parse(run.updated_at || run.created_at || '');
    const when = isFinite(at) ? fmtBeijing(at) : '时间未知';
    const trigger = run.event === 'schedule' ? '定时' : (run.event === 'workflow_dispatch' ? '手动' : String(run.event || '运行'));
    if (run.conclusion === 'success') {
      return { id: 'news-workflow', name: '新闻定时任务', status: 'ok', detail: `最近一次运行成功（${when} · ${trigger}）` };
    }
    if (['in_progress', 'queued', 'waiting', 'requested'].includes(run.status)) {
      return { id: 'news-workflow', name: '新闻定时任务', status: 'warn', detail: `最近一次运行进行中（${when}）` };
    }
    const labels = { failure: '失败', cancelled: '已取消', timed_out: '超时', skipped: '已跳过', startup_failure: '启动失败' };
    return {
      id: 'news-workflow',
      name: '新闻定时任务',
      status: 'error',
      detail: `最近一次运行${labels[run.conclusion] || run.conclusion || '异常'}（${when}）`
    };
  } catch (err) {
    return {
      id: 'news-workflow',
      name: '新闻定时任务',
      status: 'warn',
      detail: '暂无法读取运行记录（' + (err && err.message ? err.message : '网络错误') + '）'
    };
  }
}

async function runCheck(id, name, fn, failureStatus = 'error') {
  try {
    return await fn();
  } catch (err) {
    return {
      id,
      name,
      status: failureStatus,
      detail: (failureStatus === 'error' ? '检查失败：' : '暂无法检查：') + (err && err.message ? err.message : '网络错误')
    };
  }
}

function buildSummary(counts) {
  if (counts.error === 0 && counts.warn === 0) return `全部 ${counts.ok} 项正常`;
  const parts = [];
  if (counts.error) parts.push(`${counts.error} 项异常`);
  if (counts.warn) parts.push(`${counts.warn} 项提醒`);
  if (counts.ok) parts.push(`${counts.ok} 项正常`);
  return parts.join(' · ');
}

async function main() {
  const checks = await Promise.all([
    runCheck('site', '看板访问', checkSite),
    runCheck('trae', 'TRAE 签到', () => checkService('trae', 'TRAE 签到')),
    runCheck('doubao', '豆包签到', () => checkService('doubao', '豆包签到')),
    runCheck('workbuddy', 'WorkBuddy 签到', () => checkService('workbuddy', 'WorkBuddy 签到')),
    runCheck('news', '每日新闻', checkNews),
    runCheck('news-workflow', '新闻定时任务', checkNewsWorkflow, 'warn')
  ]);

  const counts = { ok: 0, warn: 0, error: 0 };
  for (const c of checks) counts[c.status] = (counts[c.status] || 0) + 1;
  const overall = counts.error > 0 ? 'error' : (counts.warn > 0 ? 'warn' : 'ok');

  const payload = {
    schema: 1,
    updatedAt: new Date().toISOString(),
    date: beijingDate(),
    overall,
    summary: buildSummary(counts),
    counts,
    checks
  };

  await mkdir(path.dirname(OUT_FILE), { recursive: true });
  const tmp = OUT_FILE + '.tmp';
  await writeFile(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  await rename(tmp, OUT_FILE);
  console.log(`[done] ${payload.date} · ${payload.overall.toUpperCase()} · ${payload.summary} → ${OUT_FILE}`);
  for (const c of checks) console.log(` - [${c.status}] ${c.name}: ${c.detail}`);
}

main().catch((err) => {
  console.error('[fatal]', err && err.message ? err.message : err);
  process.exit(1);
});
