#!/usr/bin/env node
/**
 * 每日 5 分钟新闻：从公开 RSS 源抓取标题、摘要和原文链接，生成 news/daily.json。
 * 只读公开 RSS，不依赖任何登录凭据；任一源失败会自动降级到其余源/备用源。
 */
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TARGET_PER_SECTION = 6;
const MIN_PER_SECTION = 4;
const SUMMARY_MAX = 96;
const FETCH_TIMEOUT_MS = 20000;
const USER_AGENT = 'Mozilla/5.0 (compatible; CheckinStatusNewsBot/1.0; +https://github.com/livewithoutlife/checkin-status)';

const FEEDS = {
  world: {
    primary: [
      { id: 'chinanews-world', name: '中国新闻网·国际', url: 'https://www.chinanews.com.cn/rss/world.xml' },
      { id: 'un-zh', name: '联合国新闻·中文', url: 'https://news.un.org/feed/subscribe/zh/news/all/rss.xml' }
    ],
    fallback: [
      { id: 'npr-world', name: 'NPR World', url: 'https://feeds.npr.org/1004/rss.xml' }
    ]
  },
  domestic: {
    primary: [
      { id: 'chinanews-china', name: '中国新闻网·国内', url: 'https://www.chinanews.com.cn/rss/china.xml' },
      { id: 'chinanews-society', name: '中国新闻网·社会', url: 'https://www.chinanews.com.cn/rss/society.xml' },
      { id: 'chinanews-finance', name: '中国新闻网·财经', url: 'https://www.chinanews.com.cn/rss/finance.xml' }
    ],
    fallback: [
      { id: 'chinanews-scroll', name: '中国新闻网·滚动', url: 'https://www.chinanews.com.cn/rss/scroll-news.xml' }
    ]
  }
};

function decodeEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try { return String.fromCodePoint(parseInt(hex, 16)); } catch { return ''; }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try { return String.fromCodePoint(parseInt(dec, 10)); } catch { return ''; }
    })
    .replace(/&amp;/g, '&');
}

function cleanText(str) {
  return decodeEntities(
    String(str || '')
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\u0000/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function getTag(block, tag) {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return m ? m[1] : '';
}

function clipText(str, max) {
  const text = String(str || '').trim();
  if (!text) return '';
  if (text.length <= max) return text;
  return text.slice(0, max).replace(/[，。；、：,.;:\s]+$/, '') + '…';
}

function normalizeTitle(str) {
  return cleanText(str).replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();
}

function parseRss(xml, feed) {
  const blocks = String(xml || '').match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) || [];
  const items = [];
  for (const block of blocks) {
    const title = cleanText(getTag(block, 'title'));
    const link = cleanText(getTag(block, 'link'));
    if (!title || !/^https?:\/\//i.test(link)) continue;
    const rawDate = cleanText(getTag(block, 'pubDate') || getTag(block, 'dc:date'));
    const parsed = rawDate ? Date.parse(rawDate) : NaN;
    const summary = clipText(cleanText(getTag(block, 'description') || getTag(block, 'content:encoded')), SUMMARY_MAX);
    items.push({
      title,
      summary,
      source: feed.name,
      sourceId: feed.id,
      publishedAt: Number.isFinite(parsed) ? new Date(parsed).toISOString() : null,
      publishedMs: Number.isFinite(parsed) ? parsed : 0,
      url: link
    });
  }
  items.sort((a, b) => b.publishedMs - a.publishedMs);
  return items;
}

async function fetchFeed(feed) {
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const res = await fetch(feed.url, {
        headers: { 'User-Agent': USER_AGENT, 'Accept': 'application/rss+xml, application/xml, text/xml, */*' },
        redirect: 'follow',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const xml = await res.text();
      const items = parseRss(xml, feed);
      if (!items.length) throw new Error('RSS 中没有可用条目');
      console.log(`[ok] ${feed.name}: ${items.length} items`);
      return items;
    } catch (err) {
      lastErr = err;
      console.warn(`[warn] ${feed.name} 第 ${attempt} 次失败: ${err && err.message ? err.message : err}`);
    }
  }
  console.warn(`[skip] ${feed.name}: ${lastErr && lastErr.message ? lastErr.message : 'fetch failed'}`);
  return [];
}

function pickRoundRobin(lists, seenTitles, seenUrls, limit) {
  const picked = [];
  let round = 0;
  let progressed = true;
  while (picked.length < limit && progressed) {
    progressed = false;
    for (const list of lists) {
      if (picked.length >= limit) break;
      while (list && list.length) {
        const item = list.shift();
        const key = normalizeTitle(item.title);
        if (!key || seenTitles.has(key) || seenUrls.has(item.url)) continue;
        seenTitles.add(key);
        seenUrls.add(item.url);
        picked.push(item);
        progressed = true;
        break;
      }
    }
    round += 1;
    if (round > 30) break;
  }
  return picked;
}

async function buildSection(sectionId) {
  const cfg = FEEDS[sectionId];
  const primaryLists = await Promise.all(cfg.primary.map(fetchFeed));
  const seenTitles = new Set();
  const seenUrls = new Set();
  const picked = pickRoundRobin(primaryLists, seenTitles, seenUrls, TARGET_PER_SECTION);

  if (picked.length < TARGET_PER_SECTION) {
    const fallbackLists = await Promise.all(cfg.fallback.map(fetchFeed));
    picked.push(...pickRoundRobin(fallbackLists, seenTitles, seenUrls, TARGET_PER_SECTION - picked.length));
  }

  picked.sort((a, b) => b.publishedMs - a.publishedMs);
  return picked.map(({ publishedMs, sourceId, ...rest }) => rest);
}

function beijingDate(date = new Date()) {
  return new Date(date.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const outFile = path.join(root, 'news', 'daily.json');

  const [worldItems, domesticItems] = await Promise.all([
    buildSection('world'),
    buildSection('domestic')
  ]);

  if (worldItems.length < MIN_PER_SECTION || domesticItems.length < MIN_PER_SECTION) {
    throw new Error(`新闻数量不足，未覆盖旧文件（世界 ${worldItems.length} 条，国内 ${domesticItems.length} 条）`);
  }

  const sections = [
    { id: 'world', title: '世界', items: worldItems },
    { id: 'domestic', title: '国内', items: domesticItems }
  ];
  const allItems = [...worldItems, ...domesticItems];
  const charCount = allItems.reduce((sum, it) => sum + it.title.length + it.summary.length + 24, 0);
  const readingMinutes = Math.max(1, Math.min(8, Math.round(charCount / 320)));

  const payload = {
    edition: '每日 5 分钟新闻',
    date: beijingDate(),
    updatedAt: new Date().toISOString(),
    readingMinutes,
    totalItems: allItems.length,
    sections
  };

  await mkdir(path.dirname(outFile), { recursive: true });
  const tmp = outFile + '.tmp';
  await writeFile(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  await rename(tmp, outFile);
  console.log(`[done] ${payload.date} · 世界 ${worldItems.length} 条 · 国内 ${domesticItems.length} 条 · 约 ${readingMinutes} 分钟 → ${outFile}`);
}

main().catch((err) => {
  console.error('[error]', err && err.message ? err.message : err);
  process.exit(1);
});
