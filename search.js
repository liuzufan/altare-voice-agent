// 联网检索：公开 Bing RSS 源，无需密钥；失败时返回空结果不阻塞对话
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const FILLER =
  /^(请|帮我|麻烦|能不能|可以吗|可以|用一句话|一句话|简单|简要|给我|帮我查|查一下|搜索一下|搜索|搜一下|介绍一下|介绍|告诉我|我想知道|请问|说说|聊聊|讲讲|怎么看|你觉得|你知道|帮我介绍|帮我分析)+/g;
const STOP_WORDS = new Set([
  '介绍', '一下', '是什么', '怎么样', '怎么', '什么', '为什么', '这个', '那个', '关于', '有关',
  '请问', '帮我', '可以', '如何', '比较', '区别', '最新', '今天', '现在', '一下', '一句话',
  '需要', '想要', '应该', '是否', '哪些', '哪个', '有没有', '给我', '聊聊', '说说',
]);

function unescapeXml(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanQuery(raw) {
  let s = String(raw || '').trim().slice(0, 180);
  s = s.replace(/[？?！!。，,、；;：:"“”'‘’()（）\[\]{}·]/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(FILLER, ' ').replace(/^[\s的吧呀呢嘛]+/, '').trim();
  return s || String(raw || '').trim().slice(0, 60);
}

function extractKeywords(cleaned) {
  const latin = cleaned.match(/[A-Za-z][A-Za-z0-9._+-]{1,}|[0-9]{4}/g) || [];
  const cjk = cleaned.match(/[\u4e00-\u9fff]{2,}/g) || [];
  const terms = [];
  latin.forEach((t) => {
    if (!/^\d{4}$/.test(t) || (latin.length === 1 && cjk.length === 0)) terms.push(t);
  });
  cjk.forEach((seg) => {
    if (seg.length <= 6) terms.push(seg);
    else {
      terms.push(seg.slice(-4));
      if (seg.length >= 8) terms.push(seg.slice(0, 4));
    }
  });
  const useful = terms.filter((t) => t && !STOP_WORDS.has(t));
  return useful.slice(0, 3).join(' ') || cleaned.slice(0, 24);
}

async function fetchRss(query, limit) {
  const url = `https://www.bing.com/search?format=rss&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'application/rss+xml, application/xml, text/xml' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) return [];
  const xml = await res.text();
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
    const block = m[1];
    const title = unescapeXml(/<title>([\s\S]*?)<\/title>/.exec(block)?.[1]);
    const link = unescapeXml(/<link>([\s\S]*?)<\/link>/.exec(block)?.[1]);
    const snippet = unescapeXml(/<description>([\s\S]*?)<\/description>/.exec(block)?.[1]);
    return { title, link, snippet: snippet.slice(0, 260) };
  }).filter((r) => r.title && r.link).slice(0, limit);
}

function looksWeak(results, query = '') {
  if (results.length === 0) return true;
  const avg = results.reduce((sum, r) => sum + r.title.length, 0) / results.length;
  if (avg < 10 || results[0].title.length <= 6) return true;
  const tokens = [...String(query).matchAll(/[A-Za-z]{2,}|[\u4e00-\u9fff]{2,4}/g)].map((m) => m[0].toLowerCase());
  if (tokens.length >= 2) {
    const hay = results.slice(0, 2).map((r) => r.title.toLowerCase()).join(' ');
    if (!tokens.some((t) => !STOP_WORDS.has(t) && hay.includes(t))) return true;
  }
  return false;
}

export async function webSearch(query, limit = 5) {
  const cleaned = cleanQuery(query);
  if (!cleaned) return { query: '', results: [] };
  let results = [];
  try {
    results = await fetchRss(cleaned, limit);
  } catch {
    return { query: cleaned, results: [] };
  }
  if (looksWeak(results, cleaned)) {
    const keywords = extractKeywords(cleaned);
    if (keywords && keywords !== cleaned) {
      try {
        const alt = await fetchRss(keywords, limit);
        if (alt.length > results.length || (alt.length && looksWeak(results, cleaned))) {
          const seen = new Set();
          results = [...alt, ...results].filter((r) => {
            if (seen.has(r.link)) return false;
            seen.add(r.link);
            return true;
          }).slice(0, limit);
        }
      } catch {
        /* keep primary results */
      }
    }
  }
  return { query: cleaned, results };
}

export function formatSearchContext(results) {
  if (!results || results.length === 0) return '';
  const lines = results.map((r, i) => `[${i + 1}] ${r.title} — ${r.snippet} (${r.link})`);
  return [
    '以下是刚刚联网检索到的参考资料：优先依据其中与用户问题相关的最新事实作答，用自然口语转述，不要念链接和编号；',
    '如果检索结果明显与用户问题无关，就忽略这些资料，直接用自己的知识回答，不要硬套。',
    lines.join('\n'),
  ].join('\n');
}
