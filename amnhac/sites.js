// ========================================================
// DANH SÁCH TRANG HỢP ÂM (dùng chung cho background.js và content.js)
// Thứ tự = thứ tự thử. Trang đầu không có bài khớp thì chuyển sang trang sau.
// ========================================================
// Đổi "sign-of-the-times" → "sign of the times"
const slugToWords = s => { let t = s || ""; try { t = decodeURIComponent(t); } catch (_) { /* giữ nguyên */ } return t.replace(/[-_+]+/g, " ").trim(); };

const CHORD_SITES = [
    {
        id: "hopamchuan",
        name: "Hợp Âm Chuẩn",
        host: "hopamchuan.com",
        // Trang ưu tiên (giao diện chia cột, vừa 1 màn hình): có bài đúng tên mà trang
        // không ghi ca sĩ thì vẫn mở luôn, chỉ bỏ qua khi ghi rõ là ca sĩ KHÁC.
        preferred: true,
        searchUrl: q => `https://hopamchuan.com/search?q=${encodeURIComponent(q)}`,
        isSearchPage: loc => loc.pathname.startsWith("/search"),
        isSongPage: loc => /\/song\/\d+/.test(loc.pathname),
        // Ưu tiên link có class song-title, nếu không có thì lấy mọi link dạng /song/123
        resultSelector: "a.song-title",
        songLinkPattern: /\/song\/\d+/,
        // /song/10220/sign-of-the-times/<người đăng> → cùng 1 bài
        canonicalKey: u => (u.pathname.match(/\/song\/(\d+)/) || [])[1] || u.href,
        artistLinkPattern: /\/artist\/\d+/,
        parseSongUrl: u => ({ title: slugToWords((u.pathname.match(/\/song\/\d+\/([^/]+)/) || [])[1]), artist: "" }),
        lyricSelectors: [".song-lyric", "#song-lyric-content"],
        scrollFallback: 290
    },
    {
        id: "hopamviet",
        name: "Hợp Âm Việt",
        host: "hopamviet.vn",
        searchUrl: q => `https://hopamviet.vn/chord/search.html?song=${encodeURIComponent(q)}`,
        isSearchPage: loc => loc.pathname.includes("/search"),
        isSongPage: loc => /\/chord\/song\//.test(loc.pathname),
        resultSelector: null,
        songLinkPattern: /\/chord\/song\/[^/]+\/[A-Za-z0-9]+\.html/,
        canonicalKey: u => (u.pathname.match(/\/([A-Za-z0-9]+)\.html$/) || [])[1] || u.href,
        artistLinkPattern: /\/chord\/(singer|artist)\//,
        parseSongUrl: u => ({ title: slugToWords((u.pathname.match(/\/chord\/song\/([^/]+)\//) || [])[1]), artist: "" }),
        lyricSelectors: ["#lyric", ".lyric", "#song-lyric", ".song-lyric", ".chord-lyric", "#chord-lyric"],
        scrollFallback: 300
    },
    {
        id: "ultimate-guitar",
        name: "Ultimate Guitar",
        host: "ultimate-guitar.com",
        searchUrl: q => `https://www.ultimate-guitar.com/search.php?search_type=title&value=${encodeURIComponent(q)}`,
        isSearchPage: loc => loc.pathname.startsWith("/search"),
        isSongPage: loc => /\/tab\//.test(loc.pathname),
        resultSelector: null,
        // Chỉ lấy bản "chords", bỏ qua tab/bass/ukulele...
        songLinkPattern: /\/tab\/[^/]+\/[^/?#]*-chords-\d+/,
        canonicalKey: u => u.pathname,
        artistLinkPattern: /\/artist\/[^/]+$/,
        parseSongUrl: u => {
            const m = u.pathname.match(/\/tab\/([^/]+)\/(.+?)-chords-\d+/) || [];
            return { title: slugToWords(m[2]), artist: slugToWords(m[1]) };
        },
        lyricSelectors: ["pre", "code"],
        scrollFallback: 250
    }
];

function findSiteByHost(hostname) {
    return CHORD_SITES.findIndex(s => hostname === s.host || hostname.endsWith("." + s.host));
}

// Bỏ dấu tiếng Việt, đưa về chữ thường để so khớp
function removeAccents(str) {
    return str ? str.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase() : "";
}

// Chấm điểm một kết quả tìm kiếm so với tên bài + ca sĩ cần tìm.
// songText: chữ trên link; blockText: chữ của cả khối chứa link (thường có tên ca sĩ).
function scoreCandidate(songText, blockText, title, artist) {
    const cleanTitle = removeAccents(title).trim();
    const cleanArtist = removeAccents(artist).trim();
    const titleWords = cleanTitle.split(/\W+/).filter(Boolean);
    const artistWords = cleanArtist.split(/\W+/).filter(Boolean);

    const songName = removeAccents(songText).replace(/\s+/g, " ").trim();
    const songNameWords = songName.split(/\W+/).filter(Boolean);
    if (titleWords.length === 0 || !songName) return 0;

    let score = 0;
    let titleMatches = 0;
    for (const w of titleWords) if (songNameWords.includes(w)) titleMatches++;
    score += (titleMatches / titleWords.length) * 100;

    if (songName === cleanTitle) score += 100;
    else if (songName.includes(cleanTitle) || cleanTitle.includes(songName)) score += 30;

    if (titleMatches > 0 && artistWords.length > 0) {
        const blockWords = removeAccents(blockText).split(/\W+/).filter(Boolean);
        let artistMatches = 0;
        for (const aw of artistWords) if (blockWords.includes(aw)) artistMatches++;
        score += (artistMatches / artistWords.length) * 40;
    }

    const isMashup = /mashup|lien khuc/.test(songName);
    const queryIsMashup = /mashup|lien khuc/.test(cleanTitle);
    if (isMashup && !queryIsMashup) score -= 200;

    return score;
}

const MIN_MATCH_SCORE = 40;

// Các cách tìm, thử lần lượt trên mỗi trang:
// "bài + ca sĩ" → "chỉ tên bài" → "chỉ tên ca sĩ" (trang liệt kê bài của ca sĩ, rồi chọn bài khớp)
// altTitles: tên khác do AI gợi ý (tên tiếng Anh/tiếng Việt...)
function buildSearchQueries(title, artist, altTitles = []) {
    const t = (title || "").trim();
    const a = (artist || "").trim();
    const alts = (altTitles || []).map(x => String(x || "").trim()).filter(Boolean).slice(0, 2);
    const list = a ? [`${t} ${a}`, t, ...alts, a] : [t, ...alts];
    const seen = new Set();
    return list.filter(q => {
        const k = removeAccents(q);
        if (!q || seen.has(k)) return false;
        seen.add(k);
        return true;
    }).slice(0, 5);
}

// Chấm điểm có tính cả trường hợp tách nhầm thứ tự "Ca sĩ - Bài" / "Bài - Ca sĩ"
function scoreCandidateBothWays(songText, blockText, title, artist) {
    const normal = scoreCandidate(songText, blockText, title, artist);
    if (!artist) return normal;
    const swapped = scoreCandidate(songText, blockText, artist, title) - 20;
    return Math.max(normal, swapped);
}

// ── Ca sĩ có khớp không? ──
// candidateArtists: tên ca sĩ đọc được trên trang kết quả (có thể nhiều người: "Ava Max, David Guetta")
// Hai từ coi là giống nếu y hệt, hoặc dài ≥ 5 chữ và chỉ lệch 1 ký tự (gõ sai: "Alphavile")
function wordClose(a, b) {
    if (a === b) return true;
    if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
    let i = 0, j = 0, diff = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) { i++; j++; continue; }
        if (++diff > 1) return false;
        if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
    }
    return diff + (a.length - i) + (b.length - j) <= 1;
}

function artistMatches(candidateArtists, artist) {
    const STOP = ["the", "ft", "feat", "and", "band"];
    const want = removeAccents(artist).split(/[^a-z0-9]+/).filter(w => w.length > 1 && !STOP.includes(w));
    if (want.length === 0) return true;
    const wantCompact = want.join("");
    const names = candidateArtists.flatMap(a => String(a || "").split(/,|&|\/|\bft\.?\b|\bfeat\.?\b|\bx\b/i));
    return names.some(name => {
        const have = removeAccents(name).split(/[^a-z0-9]+/).filter(w => w && !STOP.includes(w));
        if (have.length === 0) return false;
        // Viết liền/viết tách khác nhau: "M-TP" ↔ "MTP", "Alpha ville" ↔ "Alphaville"
        const haveCompact = have.join("");
        if (wantCompact.length >= 4 && (haveCompact === wantCompact || haveCompact.includes(wantCompact) || wantCompact.includes(haveCompact) && haveCompact.length >= 4)) return true;
        const hit = want.filter(w => have.some(h => wordClose(w, h))).length;
        // "Ngọt" ↔ "Ngọt Band", "Sơn Tùng M-TP" ↔ "Sơn Tùng" đều tính là khớp
        return hit / want.length >= 0.5 || (hit > 0 && hit / have.length >= 0.5);
    });
}

// Đánh giá 1 kết quả: { score, status }
//   status "match"    : đúng tên bài và đúng ca sĩ
//   status "none"     : không biết ca sĩ cần tìm → chỉ xét tên bài
//   status "unknown"  : đúng tên bài nhưng trang không ghi ca sĩ
//   status "mismatch" : đúng tên bài nhưng KHÁC ca sĩ (VD Forever Young của BLACKPINK khi tìm Alphaville) → loại
//   status "cover"    : đúng tên bài, ca sĩ là người đã cover chính bài này (AI cho biết qua covers)
//   status "weak"     : như mismatch nhưng tên ca sĩ chỉ do Regex đoán (strictArtist = false) → dự phòng cuối
// candidate: { text, artists: [], block }
function evaluateCandidate(candidate, title, artist, { strictArtist = true, covers = [] } = {}) {
    const judge = (t, a) => {
        const score = scoreCandidate(candidate.text, "", t, "");
        if (!a) return { score, status: "none" };
        if (score < MIN_MATCH_SCORE) return { score, status: "unknown" }; // sai tên bài thì ca sĩ đúng cũng không cứu
        if (candidate.artists && candidate.artists.length) {
            if (artistMatches(candidate.artists, a)) return { score: score + 40, status: "match" };
            if (covers.some(c => artistMatches(candidate.artists, c))) return { score: score + 20, status: "cover" };
            return { score, status: strictArtist ? "mismatch" : "weak" };
        }
        // Trang không có link ca sĩ: xem tên ca sĩ có nằm trong khối kết quả không
        const blockWords = removeAccents(candidate.block || "").split(/[^a-z0-9]+/);
        const want = removeAccents(a).split(/[^a-z0-9]+/).filter(w => w.length > 1);
        const found = want.length && want.every(w => blockWords.includes(w));
        return found ? { score: score + 40, status: "match" } : { score, status: "unknown" };
    };
    const rank = { match: 5, none: 4, unknown: 3, cover: 2, weak: 1, mismatch: 0 };
    const normal = judge(title, artist);
    if (!artist) return normal;
    // Phòng trường hợp tách ngược "Bài - Ca sĩ"
    const swapped = judge(artist, title);
    swapped.score -= 20;
    const ok = x => x.score >= MIN_MATCH_SCORE && x.status !== "mismatch";
    if (ok(normal) && ok(swapped)) return rank[swapped.status] > rank[normal.status] ? swapped : normal;
    if (ok(swapped) && !ok(normal)) return swapped;
    return normal;
}

// Chọn kết quả: ưu tiên đúng ca sĩ; "unknown", "cover" rồi "weak" chỉ là phương án dự phòng
function pickCandidates(candidates, title, artist, opts = {}) {
    let best = null, unknown = null, cover = null, weak = null;
    candidates.forEach(c => {
        const ev = evaluateCandidate(c, title, artist, opts);
        if (ev.score < MIN_MATCH_SCORE || ev.status === "mismatch") return;
        const item = { ...c, ...ev, score: ev.score - (c.queryIndex || 0) * 0.5 };
        const better = cur => !cur || item.score > cur.score;
        if (ev.status === "unknown") { if (better(unknown)) unknown = item; }
        else if (ev.status === "cover") { if (better(cover)) cover = item; }
        else if (ev.status === "weak") { if (better(weak)) weak = item; }
        else if (better(best)) best = item;
    });
    return { best, tentative: unknown || cover || weak };
}

// Trang ưu tiên (Hợp Âm Chuẩn) nhận luôn bản không ghi ca sĩ hoặc bản cover của chính bài đó
function preferredAccepts(site, tentative) {
    return !!(site.preferred && tentative && (tentative.status === "unknown" || tentative.status === "cover"));
}

if (typeof module !== "undefined") {
    module.exports = { CHORD_SITES, findSiteByHost, removeAccents, scoreCandidate, scoreCandidateBothWays, buildSearchQueries, artistMatches, evaluateCandidate, pickCandidates, preferredAccepts, MIN_MATCH_SCORE };
}
