/**
 * DuckDuckGo — поиск в интернете и чтение страниц.
 *
 * search — Instant Answer, иначе HTML GET / lite.
 * fetch_url — HTML → текст с markdown-ссылками `[текст](url)` + хвосты [images] / [video].
 *
 * SCHEMA — описание методов для ИИ (function calling).
 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const MAX_PAGE_TEXT = 20000;
const MAX_RESULTS = 8;
const MAX_IMAGES = 12;
const MAX_VIDEO = 8;
const IMAGES_MARK = '\n\n[images]\n';
const VIDEO_MARK = '\n\n[video]\n';

function pageBlocked(html, text) {
    return /не робот|не являетесь роботом|i['’]m not a robot|recaptcha|h-captcha|g-recaptcha|smartcaptcha|cf-challenge|challenge-platform|checking your browser before|enable javascript and cookies to continue/i
        .test(String(html || '') + '\n' + String(text || ''));
}

function htmlToText(html = '', base = '') {
    let s = String(html)
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<!--[\s\S]*?-->/g, ' ');
    s = s.replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, (all, inner) => {
        const url = absUrl(attr(all, 'href'), base);
        const text = decodeEntities(String(inner).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
        if (!url)
            return text || ' ';
        return '[' + (text || url) + '](' + url + ')';
    });
    return s
        .replace(/<(?:head|noscript|svg|iframe)[\s\S]*?<\/(?:head|noscript|svg|iframe)>/gi, ' ')
        .replace(/<br\s*\/?>|<\/(?:p|div|li|h[1-6]|tr|section|article|nav|footer)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))
        .replace(/[ \t]+/g, ' ')
        .replace(/\s*\n\s*/g, '\n')
        .trim();
}

function decodeEntities(s = '') {
    return String(s)
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))
        .replace(/\s+/g, ' ')
        .trim();
}

function attr(tag, name) {
    return (tag.match(new RegExp('\\b' + name + '="([^"]*)"', 'i')) || [])[1]
        || (tag.match(new RegExp('\\b' + name + "='([^']*)'", 'i')) || [])[1]
        || '';
}

function absUrl(src, base) {
    const s = decodeEntities(String(src || '').trim());
    if (!s || /^(data:|javascript:|blob:)/i.test(s)) return '';
    try {
        const u = new URL(s, base);
        return /^https?:$/i.test(u.protocol) ? u.href : '';
    } catch {
        return '';
    }
}

function skipImage(url, alt) {
    const t = (url + ' ' + alt).toLowerCase();
    return /\.(svg|ico)(\?|$)/i.test(url)
        || /favicon|sprite|icon[-_/]|tracking|pixel|1x1|spacer|blank\.|gravatar/.test(t);
}

function pageImages(html, pageUrl) {
    const out = [];
    const seen = new Set();
    const add = (src, alt, force) => {
        const url = absUrl(src, pageUrl);
        if (!url || seen.has(url) || out.length >= MAX_IMAGES) return;
        if (!force && skipImage(url, alt)) return;
        seen.add(url);
        const label = decodeEntities(alt).replace(/\s+/g, ' ').slice(0, 80);
        out.push({ url, alt: /^(og:image|twitter:image)/i.test(label) ? '' : label });
    };
    let m;
    const metaRe = /<meta\b[^>]*>/gi;
    while ((m = metaRe.exec(html))) {
        const tag = m[0];
        const prop = attr(tag, 'property') || attr(tag, 'name');
        if (/^(og:image|twitter:image)/i.test(prop))
            add(attr(tag, 'content'), '', true);
    }
    const body = String(html)
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<(?:head|nav|footer|noscript)[\s\S]*?<\/(?:head|nav|footer|noscript)>/gi, ' ');
    const imgRe = /<img\b[^>]*>/gi;
    while ((m = imgRe.exec(body))) {
        const tag = m[0];
        const w = +(attr(tag, 'width') || 0);
        const h = +(attr(tag, 'height') || 0);
        if ((w && w < 32) || (h && h < 32)) continue;
        let src = attr(tag, 'src') || attr(tag, 'data-src') || attr(tag, 'data-original');
        if (!src) {
            const set = attr(tag, 'srcset') || attr(tag, 'data-srcset');
            src = set.split(',')[0].trim().split(/\s+/)[0] || '';
        }
        add(src, attr(tag, 'alt'));
    }
    return out;
}

function formatMedia(mark, items) {
    if (!items?.length) return '';
    return mark + items.map(i => (i.alt ? i.alt + ' ' : '') + i.url).join('\n');
}

function skipVideo(url) {
    return /doubleclick|googlesyndication|facebook\.com\/tr|\bpixel\b/i.test(url);
}

function pageVideos(html, pageUrl) {
    const out = [];
    const seen = new Set();
    const add = (src, alt, force) => {
        const url = absUrl(src, pageUrl);
        if (!url || seen.has(url) || out.length >= MAX_VIDEO) return;
        if (!force && (skipVideo(url) || !isVideoUrl(url))) return;
        if (force && skipVideo(url)) return;
        seen.add(url);
        out.push({ url, alt: decodeEntities(alt).replace(/\s+/g, ' ').slice(0, 80) });
    };
    let m;
    const metaRe = /<meta\b[^>]*>/gi;
    while ((m = metaRe.exec(html))) {
        const tag = m[0];
        const prop = attr(tag, 'property') || attr(tag, 'name');
        if (/^(og:video|og:video:url|twitter:player)/i.test(prop))
            add(attr(tag, 'content'), '', true);
    }
    const body = String(html)
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ');
    const mediaRe = /<(?:video|source)\b[^>]*>/gi;
    while ((m = mediaRe.exec(body)))
        add(attr(m[0], 'src') || attr(m[0], 'data-src'), attr(m[0], 'title'));
    const iframeRe = /<iframe\b[^>]*>/gi;
    while ((m = iframeRe.exec(html)))
        add(attr(m[0], 'src'), attr(m[0], 'title'));
    return out;
}

function isVideoUrl(url) {
    return /youtu(?:\.be|be\.com)|vimeo\.com|rutube\.ru/i.test(url)
        || /\.(mp4|webm|ogg)(\?|$)/i.test(url);
}

function unwrapDdgUrl(href) {
    if (!href) return '';
    try {
        const u = new URL(href.replace(/&amp;/g, '&'), 'https://duckduckgo.com');
        const uddg = u.searchParams.get('uddg');
        if (uddg)
            return decodeURIComponent(uddg);
        if (u.hostname.endsWith('duckduckgo.com'))
            return '';
        return u.href;
    } catch {
        return /^https?:\/\//i.test(href) ? href : '';
    }
}

function ddgAnomaly(status, html) {
    if (status === 202)
        return true;
    return /anomaly|captcha|challenge/i.test(html) && !/\bresult__a\b|\bresult-link\b/.test(html);
}

function parseDdgHtml(html = '') {
    const results = [];
    const seen = new Set();
    const aRe = /<a\b[^>]*(?:\bresult__a\b|\bresult-link\b)[^>]*>/gi;
    let m;
    while ((m = aRe.exec(html)) && results.length < MAX_RESULTS) {
        if (/\bresult--ad\b/.test(html.slice(Math.max(0, m.index - 240), m.index)))
            continue;
        const tag = m[0];
        const href = (tag.match(/href="([^"]+)"/i) || [])[1];
        const close = html.indexOf('</a>', m.index);
        const title = decodeEntities(close > m.index ? html.slice(m.index + tag.length, close) : '');
        const sn = html.slice(m.index, m.index + 1800).match(/\bresult__snippet\b[^>]*>([\s\S]*?)<\//i);
        const url = unwrapDdgUrl(href);
        if (!url || !title || seen.has(url)) continue;
        seen.add(url);
        results.push({ title, url, snippet: decodeEntities(sn?.[1] || '') });
    }
    return results;
}

async function searchInstant(query) {
    const ddgUrl = 'https://api.duckduckgo.com/?q=' + encodeURIComponent(query) + '&format=json&no_html=1&skip_disambig=1&t=work-ai';
    const response = await fetch(ddgUrl, {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const data = await response.json();
    const results = [];
    if (data?.AbstractURL && (data.AbstractText || data.Heading)) {
        results.push({
            title: data.Heading || query,
            url: data.AbstractURL,
            snippet: data.AbstractText || '',
        });
    }
    if (Array.isArray(data?.RelatedTopics)) {
        for (const topic of data.RelatedTopics) {
            if (topic.Text && topic.FirstURL)
                results.push({ title: topic.Text, url: topic.FirstURL, snippet: topic.Text });
            else if (topic.Topics)
                for (const sub of topic.Topics)
                    if (sub.Text && sub.FirstURL)
                        results.push({ title: sub.Text, url: sub.FirstURL, snippet: sub.Text });
            if (results.length >= MAX_RESULTS) break;
        }
    }
    const abstract = data?.AbstractText || '';
    if (!abstract && !results.length) return null;
    return { abstract, results: results.slice(0, MAX_RESULTS) };
}

async function fetchDdgPage(url) {
    const response = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'text/html', Referer: 'https://html.duckduckgo.com/' },
        signal: AbortSignal.timeout(10000),
        redirect: 'follow',
    });
    const html = await response.text();
    return { status: response.status, html };
}

function parseBingHtml(html = '') {
    const results = [];
    const seen = new Set();
    const liRe = /<li\b[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
    let m;
    while ((m = liRe.exec(html)) && results.length < MAX_RESULTS) {
        const block = m[1];
        const aMatch = block.match(/<h2[^>]*>[\s\S]*?<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
        if (!aMatch)
            continue;
        let url = decodeEntities(aMatch[1]);
        try {
            const u = new URL(url, 'https://www.bing.com');
            if (!/^https?:$/i.test(u.protocol) || /(^|\.)bing\.com$/i.test(u.hostname))
                continue;
            url = u.href;
        }
        catch {
            continue;
        }
        const title = decodeEntities(aMatch[2]);
        if (!title || seen.has(url))
            continue;
        const sn = block.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
        seen.add(url);
        results.push({ title, url, snippet: decodeEntities(sn?.[1] || '') });
    }
    return results;
}

async function searchBingHtml(query) {
    const url = 'https://www.bing.com/search?q=' + encodeURIComponent(query) + '&setlang=ru&mkt=ru-RU';
    const response = await fetch(url, {
        headers: {
            'User-Agent': UA,
            Accept: 'text/html,application/xhtml+xml',
            'Accept-Language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
        },
        signal: AbortSignal.timeout(10000),
        redirect: 'follow',
    });
    const html = await response.text();
    if (!response.ok || pageBlocked(html, ''))
        throw new Error('Bing HTML HTTP ' + response.status);
    return parseBingHtml(html);
}

async function searchHtml(query) {
    const q = encodeURIComponent(query);
    let page = await fetchDdgPage('https://html.duckduckgo.com/html/?q=' + q);
    if (ddgAnomaly(page.status, page.html) || !parseDdgHtml(page.html).length)
        page = await fetchDdgPage('https://lite.duckduckgo.com/lite/?q=' + q);
    if (!ddgAnomaly(page.status, page.html)) {
        const parsed = parseDdgHtml(page.html);
        if (parsed.length)
            return parsed;
    }
    const ddgErr = ddgAnomaly(page.status, page.html)
        ? ('DuckDuckGo HTML challenge ' + page.status)
        : 'DuckDuckGo empty';
    try {
        const bing = await searchBingHtml(query);
        if (bing.length)
            return bing;
    }
    catch (e) {
        throw new Error(ddgErr + '; fallback: ' + (e?.message || e));
    }
    throw new Error(ddgErr);
}

export default {
    category: "Поиск",
    icon: 'carbon:earth',
    label: 'DuckDuckGo (Веб-поиск)',
    description: 'Поиск информации в интернете и чтение веб-страниц через DuckDuckGo',

    capabilities: ['search'],

    SCHEMA: {
        search: {
            description: 'Поиск информации в интернете. Результат — абстракт или список ссылок; страницы читай fetch_url.',
            params: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: 'Поисковый запрос' },
                },
                required: ['query'],
            },
        },
        fetch_url: {
            description: 'Прочитать веб-страницу по URL: текст со ссылками [текст](url) (до 20000) и хвосты [images] / [video]. Используй после search.',
            params: {
                type: 'object',
                properties: {
                    url: { type: 'string', description: 'Полный http(s) URL страницы' },
                },
                required: ['url'],
            },
        },
    },

    /** Контракт: { query, source, results[], abstract? } */
    async search(params = {}) {
        const query = String(params.query || params.text || '').trim();
        if (!query)
            return { error: 'Пустой поисковый запрос' };

        const out = { source: 'DuckDuckGo', query, results: [] };
        try {
            const instant = await searchInstant(query);
            if (instant?.abstract)
                out.abstract = instant.abstract;
            if (instant?.results?.length)
                out.results = instant.results;
        } catch (e) {
            console.warn('[DuckDuckGo IA]:', e.message);
        }
        let htmlError = '';
        if (!out.abstract && !out.results.length) {
            try {
                out.results = await searchHtml(query);
            } catch (e) {
                htmlError = e.message || 'DuckDuckGo HTML';
                console.warn('[DuckDuckGo HTML]:', htmlError);
            }
        }
        if (!out.abstract && !out.results.length)
            return { error: htmlError || 'Ничего не найдено', query };
        return out;
    },

    async fetch_url(params = {}) {
        const url = String(params.url || '').trim();
        if (!/^https?:\/\//i.test(url))
            return { error: 'Нужен полный http(s) URL' };

        try {
            const response = await fetch(url, {
                headers: {
                    'User-Agent': UA,
                    'Accept': 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
                },
                signal: AbortSignal.timeout(12000),
                redirect: 'follow',
            });
            if (!response.ok)
                return { error: 'HTTP ' + response.status, url };

            const type = String(response.headers.get('content-type') || '');
            const raw = await response.text();
            if (/json/i.test(type))
                return { url, content: raw.slice(0, MAX_PAGE_TEXT), truncated: raw.length > MAX_PAGE_TEXT };

            const pageUrl = response.url || url;
            const title = (raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').trim();
            const text = htmlToText(raw, pageUrl);
            if (pageBlocked(raw, text) || text.replace(/\s+/g, ' ').trim().length < 40)
                return { error: 'страница недоступна', url };
            const images = pageImages(raw, pageUrl);
            const videos = pageVideos(raw, pageUrl);
            return {
                url: pageUrl,
                title,
                images,
                videos,
                content: text.slice(0, MAX_PAGE_TEXT) + formatMedia(IMAGES_MARK, images) + formatMedia(VIDEO_MARK, videos),
                truncated: text.length > MAX_PAGE_TEXT,
            };
        }
        catch (e) {
            return { error: 'fetch_url: ' + e.message, url };
        }
    },
};
