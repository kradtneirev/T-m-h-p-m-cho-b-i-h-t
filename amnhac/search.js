// ========================================================
// TÌM NHANH: tải ngầm trang kết quả của cả 3 trang cùng lúc (không mở tab),
// đọc link bài hát trong HTML, chấm điểm, rồi mở thẳng trang bài hát.
// Cần sites.js nạp trước. Service worker không có DOMParser nên đọc HTML bằng regex.
// ========================================================
const FAST_SEARCH_TIMEOUT_MS = 7000;

function decodeEntities(s) {
    return String(s || "")
        .replace(/&quot;/g, '"').replace(/&#0*39;|&apos;/g, "'")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
        .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
        .replace(/&amp;/g, "&");
}

function stripTags(html) {
    return decodeEntities(String(html || "")
        .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
        .replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ").trim();
}

// Lấy danh sách { href, text, artists, block } các link bài hát trong HTML trang kết quả
function extractCandidatesFromHtml(html, site, baseUrl) {
    const siteIndex = CHORD_SITES.indexOf(site);
    const toUrl = raw => { try { return new URL(decodeEntities(raw).replace(/\\\//g, "/"), baseUrl); } catch (_) { return null; } };
    const isOurs = u => u && findSiteByHost(u.hostname) === siteIndex;

    // Mọi thẻ <a> theo thứ tự xuất hiện
    const anchors = [];
    const aRe = /<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = aRe.exec(html))) {
        const url = toUrl(m[1]);
        if (!isOurs(url)) continue;
        anchors.push({ index: m.index, url, text: stripTags(m[2]) });
    }
    const keyOf = u => site.canonicalKey ? site.canonicalKey(u) : u.href;
    const songAnchors = anchors.filter(x => site.songLinkPattern.test(x.url.href));

    const out = [];
    const byKey = new Map();
    songAnchors.forEach((sa, i) => {
        const key = keyOf(sa.url);
        // Khối kết quả = từ link này tới link của bài KHÁC kế tiếp
        const next = songAnchors.slice(i + 1).find(x => keyOf(x.url) !== key);
        const end = next ? next.index : Math.min(html.length, sa.index + 800);
        const artists = site.artistLinkPattern
            ? anchors.filter(x => x.index > sa.index && x.index < end && site.artistLinkPattern.test(x.url.pathname) && x.text).map(x => x.text)
            : [];
        const fromUrl = site.parseSongUrl ? site.parseSongUrl(sa.url) : { title: "", artist: "" };
        if (fromUrl.artist) artists.push(fromUrl.artist);

        const existing = byKey.get(key);
        if (existing) { // cùng bài, khác người đăng: gộp thông tin, giữ link đầu tiên
            if (!existing.text && sa.text) existing.text = sa.text;
            artists.forEach(a => { if (!existing.artists.includes(a)) existing.artists.push(a); });
            return;
        }
        const item = { href: sa.url.href, text: sa.text || fromUrl.title, artists, block: stripTags(html.slice(sa.index, Math.min(end, sa.index + 400))) };
        byKey.set(key, item);
        out.push(item);
    });

    // Link nằm trong dữ liệu JSON của trang (Ultimate Guitar render kết quả bằng JS)
    const decoded = decodeEntities(html).replace(/\\\//g, "/");
    const jsonRe = /"(https?:\/\/[^"\s]+)"/g;
    while ((m = jsonRe.exec(decoded))) {
        const url = toUrl(m[1]);
        if (!isOurs(url) || !site.songLinkPattern.test(url.href) || byKey.has(keyOf(url))) continue;
        const fromUrl = site.parseSongUrl ? site.parseSongUrl(url) : { title: "", artist: "" };
        const item = { href: url.href, text: fromUrl.title, artists: fromUrl.artist ? [fromUrl.artist] : [], block: "" };
        byKey.set(keyOf(url), item);
        out.push(item);
    }
    return out;
}

async function fetchSearchPage(site, query) {
    const url = site.searchUrl(query);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FAST_SEARCH_TIMEOUT_MS);
    try {
        const res = await fetch(url, { signal: controller.signal, credentials: "include" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return extractCandidatesFromHtml(await res.text(), site, url);
    } finally {
        clearTimeout(timer);
    }
}

// Tải mọi cách tìm của 1 trang → { all: [ứng viên], failed, errors }
async function fetchSite(site, queries) {
    const settled = await Promise.allSettled(queries.map(q => fetchSearchPage(site, q)));
    const all = [];
    let okCount = 0;
    settled.forEach((r, qi) => {
        if (r.status !== "fulfilled") return;
        okCount++;
        r.value.forEach(c => all.push({ ...c, queryIndex: qi, query: queries[qi] }));
    });
    const errors = settled.filter(r => r.status === "rejected").map(r => r.reason?.message || String(r.reason));
    // Tải được nhưng không đọc ra link bài nào → có thể trang đổi giao diện hoặc kết quả hiện bằng JS,
    // nên coi như "chưa kiểm tra được" để background mở tab dò lại bằng content.js
    return { all, failed: okCount === 0 || all.length === 0, errors };
}

// Bắt đầu tải cả 3 trang cùng lúc; trả về mảng Promise (mỗi trang 1 cái)
function fetchAllSites(queries) {
    return CHORD_SITES.map(site => fetchSite(site, queries));
}

// Chọn bài từ kết quả các trang (có thể đang tải dở).
// - Trang ưu tiên cao nhất có bài ĐÚNG tên + ca sĩ → mở luôn, không đợi trang sau.
// - Hợp Âm Chuẩn có bài đúng tên mà không ghi ca sĩ, hoặc là bản cover của chính bài đó → cũng mở luôn.
// - Bài cùng tên nhưng KHÁC ca sĩ thì bỏ (không mở nhầm bản BLACKPINK khi tìm Alphaville).
async function selectFromSites(sitePromises, title, artist, opts = {}) {
    const report = [];
    let fallback = null;
    const rank = { unknown: 3, cover: 2, weak: 1 };
    for (let i = 0; i < sitePromises.length; i++) {
        const r = await sitePromises[i];
        report.push({ siteIndex: i, failed: r.failed, errors: r.errors });
        const { best, tentative } = pickCandidates(r.all, title, artist, opts);
        if (best) return { siteIndex: i, ...best, report };
        if (preferredAccepts(CHORD_SITES[i], tentative)) return { siteIndex: i, ...tentative, report };
        if (tentative && (!fallback || rank[tentative.status] > rank[fallback.status])) fallback = { siteIndex: i, ...tentative };
    }
    if (fallback) return { ...fallback, report };
    return { siteIndex: -1, report };
}

async function fastSearch(title, artist, queries, opts = {}) {
    return selectFromSites(fetchAllSites(queries), title, artist, opts);
}

if (typeof module !== "undefined") {
    module.exports = { decodeEntities, stripTags, extractCandidatesFromHtml, fetchAllSites, selectFromSites, fastSearch };
}
