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

// Lấy danh sách { href, text, block } các link bài hát trong HTML trang kết quả
function extractCandidatesFromHtml(html, site, baseUrl) {
    const out = [];
    const seen = new Set();
    const add = (rawHref, text, block) => {
        let url;
        try { url = new URL(decodeEntities(rawHref).replace(/\\\//g, "/"), baseUrl); } catch (_) { return; }
        if (findSiteByHost(url.hostname) !== CHORD_SITES.indexOf(site)) return;
        if (!site.songLinkPattern.test(url.href)) return;
        const key = site.canonicalKey ? site.canonicalKey(url) : url.href;
        if (seen.has(key)) return; // cùng bài, khác người đăng → lấy bản đầu tiên
        seen.add(key);
        const fromUrl = site.parseSongUrl ? site.parseSongUrl(url) : { title: "", artist: "" };
        const t = (text || "").trim() || fromUrl.title;
        out.push({ href: url.href, text: t, block: `${t} ${fromUrl.artist || ""} ${block || ""}` });
    };

    // 1) Thẻ <a href="...">Tên bài</a> (Hợp Âm Chuẩn, Hợp Âm Việt)
    const aRe = /<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = aRe.exec(html))) {
        const after = html.slice(m.index, m.index + 600); // phần ngay sau link thường có tên ca sĩ
        add(m[1], stripTags(m[2]), stripTags(after));
    }
    // 2) Link nằm trong dữ liệu JSON của trang (Ultimate Guitar render kết quả bằng JS)
    const decoded = decodeEntities(html).replace(/\\\//g, "/");
    const jsonRe = /"(https?:\/\/[^"\s]+)"/g;
    while ((m = jsonRe.exec(decoded))) add(m[1], "", "");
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

// Kết quả tốt nhất của 1 trang qua mọi cách tìm.
async function searchOneSite(site, queries, title, artist) {
    const settled = await Promise.allSettled(queries.map(q => fetchSearchPage(site, q)));
    let best = null;
    let okCount = 0;
    let linkCount = 0;
    settled.forEach((r, qi) => {
        if (r.status !== "fulfilled") return;
        okCount++;
        linkCount += r.value.length;
        for (const c of r.value) {
            // Ưu tiên nhẹ cách tìm đứng trước (bài + ca sĩ) khi điểm bằng nhau
            const score = scoreCandidateBothWays(c.text, c.block, title, artist) - qi * 0.5;
            if (!best || score > best.score) best = { ...c, score, query: queries[qi] };
        }
    });
    const errors = settled.filter(r => r.status === "rejected").map(r => r.reason?.message || String(r.reason));
    // Tải được nhưng không đọc ra link bài nào → có thể trang đổi giao diện hoặc kết quả hiện bằng JS,
    // nên coi như "chưa kiểm tra được" để background mở tab dò lại bằng content.js
    return { best: best && best.score >= MIN_MATCH_SCORE ? best : null, failed: okCount === 0 || linkCount === 0, errors };
}

// Chạy cả 3 trang song song; trả về kết quả của trang ưu tiên cao nhất có bài khớp.
// Không đợi trang sau nếu trang trước đã có (VD Hợp Âm Chuẩn có thì mở luôn).
async function fastSearch(title, artist, queries) {
    const jobs = CHORD_SITES.map(site => searchOneSite(site, queries, title, artist));
    const report = [];
    for (let i = 0; i < jobs.length; i++) {
        const r = await jobs[i];
        report.push({ siteIndex: i, failed: r.failed, errors: r.errors });
        if (r.best) return { siteIndex: i, ...r.best, report };
    }
    return { siteIndex: -1, report };
}

if (typeof module !== "undefined") {
    module.exports = { decodeEntities, stripTags, extractCandidatesFromHtml, fastSearch };
}
