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
        searchUrl: q => `https://hopamchuan.com/search?q=${encodeURIComponent(q)}`,
        isSearchPage: loc => loc.pathname.startsWith("/search"),
        isSongPage: loc => /\/song\/\d+/.test(loc.pathname),
        // Ưu tiên link có class song-title, nếu không có thì lấy mọi link dạng /song/123
        resultSelector: "a.song-title",
        songLinkPattern: /\/song\/\d+/,
        // /song/10220/sign-of-the-times/<người đăng> → cùng 1 bài
        canonicalKey: u => (u.pathname.match(/\/song\/(\d+)/) || [])[1] || u.href,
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

if (typeof module !== "undefined") {
    module.exports = { CHORD_SITES, findSiteByHost, removeAccents, scoreCandidate, scoreCandidateBothWays, buildSearchQueries, MIN_MATCH_SCORE };
}
