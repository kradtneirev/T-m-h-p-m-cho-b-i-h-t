// Danh sách trang hợp âm + hàm chấm điểm dùng chung
importScripts("sites.js", "search.js");

// ── Lấy thông tin bài đang phát từ tab (chạy trong trang YouTube/Spotify) ──
// Trả về { title, channel, song, artist, source }. Với Spotify, song/artist là tên bài + ca sĩ
// chính xác của bài ĐANG PHÁT nên dùng thẳng, không cần đoán từ tiêu đề.
function getVideoInfo() {
    // Hàm này được chrome.scripting chép vào trang, nên hàm phụ phải nằm bên trong
    function text(el) { return el ? (el.textContent || "").replace(/\s+/g, " ").trim() : ""; }

    function spotifyNowPlaying() {
        // 1) Media Session: Spotify tự khai báo bài đang phát (đây cũng là thứ hiện trên phím media của máy)
        const md = navigator.mediaSession && navigator.mediaSession.metadata;
        if (md && md.title) return { song: md.title, artist: md.artist || "" };

        // 2) Thanh "đang phát" ở dưới cùng. Không tìm cả trang, vì data-testid
        //    "context-item-info-title" còn có ở danh sách/playlist bên cạnh → lấy nhầm bài khác
        const bar = document.querySelector('[data-testid="now-playing-widget"]')
            || document.querySelector('[data-testid="now-playing-bar"]')
            || document.querySelector("footer");
        if (bar) {
            const t = text(bar.querySelector('[data-testid="context-item-info-title"], [data-testid="context-item-link"]'));
            const a = text(bar.querySelector('[data-testid="context-item-info-subtitles"], [data-testid="context-item-info-artist"]'));
            if (t) return { song: t, artist: a };
        }

        // 3) Tiêu đề tab khi đang phát có dạng "Tên bài • Ca sĩ"
        const m = document.title.match(/^(.+?)\s+•\s+(.+)$/);
        if (m && !/^spotify/i.test(m[1].trim())) return { song: m[1].trim(), artist: m[2].trim() };
        return null;
    }

    const host = window.location.hostname;
    if (host.includes("spotify.com")) {
        const np = spotifyNowPlaying();
        if (np) {
            const firstArtist = np.artist.split(/\s*,\s*/)[0] || "";
            return { title: firstArtist ? `${np.song} - ${firstArtist}` : np.song, channel: "", song: np.song, artist: firstArtist, source: "spotify" };
        }
        const t = document.title
            .replace(/\s*-\s*song(?:\s*and\s*lyrics)?\s*by\s*/i, " - ")
            .replace(/\s*\|\s*spotify$/i, "");
        return { title: t, channel: "", source: "spotify" };
    }

    let title = document.title;
    let channel = "";
    if (host.includes("youtube.com")) {
        title = title.replace(/^\(\d+\)\s+/, "").replace(/\s*-\s*youtube$/i, "");
        const el = document.querySelector("ytd-watch-metadata #owner #channel-name a, #owner #channel-name a, #upload-info #channel-name a");
        channel = text(el);
    }
    return { title, channel, source: "youtube" };
}

// ── HÀM KIỂM TRA NGOẠI LỆ (LOCAL + HARDCODE) ──
function checkExceptions(rawTitle, dynamicExceptions) {
    const rawLower = rawTitle.toLowerCase();
    
    if (dynamicExceptions && dynamicExceptions.length > 0) {
        for (const ex of dynamicExceptions) {
            const isMatch = ex.keywords.every(kw => rawLower.includes(kw));
            if (isMatch) return { title: ex.title, artist: ex.artist };
        }
    }

    if (rawLower.includes("ngày chưa giông bão") && rawLower.includes("always remember us this way")) {
        return { title: "Mashup Ngày chưa giông bão x Always remember us this way", artist: "" };
    }
    if (rawLower.includes("nhạc ngọt để đời") && rawLower.includes("xanh")) {
        return { title: "Xanh", artist: "Ngọt Band" };
    }
    if (rawLower.includes("có ai thương em như anh") && rawLower.includes("tóc tiên")) {
        return { title: "Có Ai Thương Em Như Anh (#Catena)", artist: "Tóc Tiên" };
    }
    return null;
}

// ── Google Gemini API ──
// Model cũ gemini-2.0-flash đã bị Google tắt (01/06/2026) nên mọi lần gọi đều lỗi 404.
// Giờ thử lần lượt các model còn chạy; người dùng có thể đặt model riêng trong Tùy chọn.
const DEFAULT_GEMINI_MODELS = ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.1-flash-lite"];
const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
const GEMINI_TIMEOUT_MS = 8000;

class GeminiError extends Error {
    constructor(message, { status = 0, fatal = false } = {}) {
        super(message);
        this.name = "GeminiError";
        this.status = status;
        this.fatal = fatal; // true = không nên thử model khác (vd: key sai)
    }
}

function buildGeminiPrompt(rawTitle, channel = "") {
    return `Bạn nhận tiêu đề một video YouTube hoặc bài trên Spotify. Hãy xác định BÀI HÁT thật đang phát để tìm hợp âm.
Quy tắc:
- Bỏ các phần thừa: Official Music Video, MV, Lyrics, Audio, Live, Cover, Karaoke, 4K, tên kênh, hashtag...
- Tiêu đề có thể chứa tên phim, series, game, chương trình hoặc concert (VD: "Project Hail Mary - Sign Of The Times"). Đó KHÔNG phải ca sĩ. Hãy dùng hiểu biết của bạn để đưa ra ca sĩ gốc của bài (VD: Harry Styles).
- Bản cover: "artist" là ca sĩ gốc nếu bạn biết chắc, nếu không thì là người hát trong video.
- Tên kênh có thể là ca sĩ, hãng đĩa hoặc người đăng lại; chỉ dùng khi hợp lý.
- Mashup/liên khúc: giữ nguyên tên mashup.
- "alt_titles": tối đa 2 tên khác hay dùng của bài (tên tiếng Anh/tiếng Việt, tên viết khác). Không có thì để [].
- "covers": tối đa 5 ca sĩ/nhóm nổi tiếng đã hát lại (cover) CHÍNH bài này, cùng giai điệu và lời (VD "Forever Young" của Alphaville: One Direction đã cover). Không ghi ca sĩ của bài KHÁC trùng tên. Không biết chắc thì để [].
Chỉ trả về JSON: {"title": "tên bài", "artist": "ca sĩ gốc hoặc \"\"", "alt_titles": [], "covers": []}

Tiêu đề: ${JSON.stringify(rawTitle)}${channel ? `\nTên kênh: ${JSON.stringify(channel)}` : ""}`;
}

// Gửi 1 request tới 1 model. withThinking=false dùng khi model không nhận thinkingConfig.
async function callGeminiModel(model, rawTitle, apiKey, withThinking = true, channel = "") {
    const generationConfig = {
        // Model Gemini 3.x có "suy nghĩ"; token suy nghĩ tính chung vào maxOutputTokens,
        // nên để giới hạn rộng và giảm mức suy nghĩ xuống thấp nhất cho nhanh.
        maxOutputTokens: 1024,
        responseMimeType: "application/json"
    };
    if (withThinking) generationConfig.thinkingConfig = { thinkingLevel: "minimal" };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
    let res;
    try {
        res = await fetch(`${GEMINI_ENDPOINT}/${encodeURIComponent(model)}:generateContent`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
            body: JSON.stringify({
                contents: [{ role: "user", parts: [{ text: buildGeminiPrompt(rawTitle, channel) }] }],
                generationConfig
            }),
            signal: controller.signal
        });
    } catch (e) {
        if (e.name === "AbortError") throw new GeminiError(`${model}: quá ${GEMINI_TIMEOUT_MS / 1000} giây không phản hồi`);
        throw new GeminiError(`${model}: không kết nối được tới Gemini (${e.message})`);
    } finally {
        clearTimeout(timer);
    }

    let data = null;
    try { data = await res.json(); } catch (_) { /* body không phải JSON */ }

    if (!res.ok) {
        const apiMsg = data?.error?.message || res.statusText || "";
        const s = res.status;
        if (s === 400 && /api key/i.test(apiMsg)) {
            throw new GeminiError("API key không hợp lệ. Hãy kiểm tra lại key trong Tùy chọn.", { status: s, fatal: true });
        }
        if (s === 400 && withThinking && /think/i.test(apiMsg)) {
            // Model không hỗ trợ mức suy nghĩ "minimal" → gọi lại không kèm thinkingConfig
            return callGeminiModel(model, rawTitle, apiKey, false, channel);
        }
        if (s === 401 || s === 403) {
            throw new GeminiError(`Key bị từ chối (${s}): ${apiMsg}. Kiểm tra key hoặc bật Gemini API cho project.`, { status: s, fatal: true });
        }
        if (s === 404) throw new GeminiError(`${model}: model không tồn tại hoặc đã ngừng (404)`, { status: s });
        if (s === 429) throw new GeminiError(`${model}: hết lượt miễn phí / quá giới hạn (429)`, { status: s });
        throw new GeminiError(`${model}: lỗi ${s} ${apiMsg}`.trim(), { status: s });
    }

    const candidate = data?.candidates?.[0];
    if (!candidate) {
        const block = data?.promptFeedback?.blockReason;
        throw new GeminiError(`${model}: không có kết quả${block ? ` (bị chặn: ${block})` : ""}`);
    }
    // Bỏ phần "thought" (nếu có), chỉ lấy câu trả lời
    const text = (candidate.content?.parts || [])
        .filter(p => typeof p.text === "string" && !p.thought)
        .map(p => p.text).join("").trim();
    if (!text) throw new GeminiError(`${model}: trả về rỗng (finishReason: ${candidate.finishReason || "?"})`);

    return parseGeminiJson(text, model);
}

function parseGeminiJson(text, model = "Gemini") {
    let obj;
    try {
        obj = JSON.parse(text);
    } catch (_) {
        const m = text.match(/\{[\s\S]*\}/);
        if (!m) throw new GeminiError(`${model}: phản hồi không có JSON`);
        try { obj = JSON.parse(m[0]); } catch (_) { throw new GeminiError(`${model}: JSON trả về bị lỗi`); }
    }
    if (Array.isArray(obj)) obj = obj[0] || {};
    return {
        title: typeof obj.title === "string" ? obj.title.trim() : "",
        artist: typeof obj.artist === "string" ? obj.artist.trim() : "",
        altTitles: Array.isArray(obj.alt_titles) ? obj.alt_titles.filter(x => typeof x === "string" && x.trim()).slice(0, 2) : [],
        covers: Array.isArray(obj.covers) ? obj.covers.filter(x => typeof x === "string" && x.trim()).map(x => x.trim()).slice(0, 5) : []
    };
}

// Thử từng model cho tới khi có kết quả. Trả về { title, artist, model }.
async function extractByGemini(rawTitle, apiKey, preferredModel, channel = "") {
    const models = [...new Set([preferredModel, ...DEFAULT_GEMINI_MODELS].filter(Boolean))];
    const errors = [];
    for (const model of models) {
        try {
            console.log(`🤖 Đang gọi Gemini (${model})...`);
            const result = await callGeminiModel(model, rawTitle, apiKey, true, channel);
            return { ...result, model };
        } catch (e) {
            errors.push(e.message);
            console.warn("⚠️", e.message);
            if (e.fatal) throw e;
        }
    }
    throw new GeminiError(errors.join(" | "));
}

// ── Báo lỗi AI cho người dùng (badge trên icon + lưu để hiện trong Tùy chọn) ──
async function reportAiError(message) {
    await chrome.storage.local.set({ lastAiError: { message, at: Date.now() } });
    await chrome.action.setBadgeBackgroundColor({ color: "#e94560" });
    await chrome.action.setBadgeText({ text: "AI!" });
    await chrome.action.setTitle({ title: `Lỗi AI: ${message}\n(Đã dùng Regex thay thế. Mở Tùy chọn để xem chi tiết.)` });
}

async function clearAiError() {
    await chrome.storage.local.remove("lastAiError");
    await chrome.action.setBadgeText({ text: "" });
    await chrome.action.setTitle({ title: "Tìm hợp âm bài đang phát" });
}

// Trang Tùy chọn gửi yêu cầu "testGemini" để kiểm tra key
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== "testGemini") return false;
    (async () => {
        try {
            const r = await extractByGemini(msg.sample || "Hòa Minzy - Bắc Bling (Official MV)", msg.apiKey, msg.model);
            await clearAiError();
            sendResponse({ ok: true, result: r });
        } catch (e) {
            sendResponse({ ok: false, error: e.message });
        }
    })();
    return true; // trả lời bất đồng bộ
});

// ── Bỏ phần "rác" hay gặp trong tiêu đề YouTube ──
// VD: "Bryan Adams - Heaven (Official Music Video)" → "Bryan Adams - Heaven"
const TITLE_NOISE = /\b(official\s+(music\s+video|video|audio|mv|lyrics?\s+video|visuali[sz]er)|music\s+video|lyrics?\s+video|lyrics?|visuali[sz]er|m\/v|mv|official|audio|4k|hd|1080p|720p|remaster(ed)?(\s+\d{4})?|video\s+clip)\b/gi;

function stripTitleNoise(str) {
    if (!str) return "";
    return str
        .replace(/[–—]/g, "-")                                   // gạch dài → gạch thường
        .replace(/[\(\[][^\)\]]*[\)\]]/g, " ")             // (Official Video), [Lyrics]...
        .replace(/\s+(ft\.?|feat\.?|featuring)\s+[^-|]*/gi, " ") // "ft. Ludacris" (tới dấu - hoặc |)
        .replace(/\s*-\s*topic\s*$/i, "")                       // kênh "Ca sĩ - Topic"
        .replace(TITLE_NOISE, " ")
        .replace(/\s+-\s+(?=-|\||$)/g, " ")                     // dấu - bị bỏ trống ở cuối
        .replace(/\s*-\s*$/, "")
        .replace(/\s+/g, " ")
        .trim();
}

// Làm sạch tên bài/ca sĩ (cả kết quả AI lẫn Regex)
function cleanSongField(str) {
    return stripTitleNoise(str || "").replace(/^[\s|:"'\u201C\u201D-]+|[\s|:"'\u201C\u201D-]+$/g, "").trim();
}

// ── Regex: Dự phòng ──
function extractByRegex(rawTitle) {
    if (!rawTitle) return { title: "", artist: null, confident: false };

    const hasVietnamese = str => /[àáâãèéêìíòóôõùúýăđơưẠảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i.test(str);

    function clean(str) {
        if (!str) return "";
        return str.replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, " ")
            .toLowerCase()
            .replace(/\b(official|music\s*video|lyrics|audio|mv|4k|hd|1080p|cover|remix|lofi|live|tiktok|mashup|karaoke|prod|ft\.?|feat\.?|acoustic|version|by|st\.?|sáng\s*tác)\b/gi, " ")
            .replace(/[|~:"'\u201C\u201D\u2018\u2019]/g, " ")
            .replace(/-/g, " ").trim().replace(/\s+/g, " ");
    }

    function finalize(t_str, a_str, conf) {
        let finalT = clean(t_str);
        const mashupMatch = finalT.match(/^(.*?)\s+(?:x|\/)\s+(.*)$/i);
        if (mashupMatch) finalT = mashupMatch[1];

        let finalA = clean(a_str);
        if (finalA) {
            const artistMatch = finalA.match(/^(.*?)\s+(?:x|\/|ft\.?|feat\.?|&|,)\s+(.*)$/i);
            if (artistMatch) finalA = artistMatch[1];
        }

        if (!finalA) {
            const txt = rawTitle.toLowerCase();
            if (txt.includes("nhạc ngọt để đời")) finalA = "ngọt";
            else if (txt.includes("hoà minzy") || txt.includes("hòa minzy")) finalA = "hòa minzy";
            else if (txt.includes("văn mai hương")) finalA = "văn mai hương";
            else if (txt.includes("uyên linh")) finalA = "uyên linh";
            else if (txt.includes("hứa kim tuyền")) finalA = "hứa kim tuyền";
            else if (txt.includes("ngọt")) finalA = "ngọt";
            else if (txt.includes("đức phúc")) finalA = "đức phúc";
            else if (txt.includes("erik")) finalA = "erik";
            else if (txt.includes("tóc tiên")) finalA = "tóc tiên";
        }
        return { title: finalT.trim(), artist: finalA ? finalA.trim() : null, confident: conf };
    }

    const wordCount = str => str.trim().split(/\s+/).length;
    // Mã chương trình viết hoa có số (VD: "EP01", "XHTDRLX2"). Trước đây cờ /i làm mọi từ ≥4 chữ
    // như "Heaven", "Xanh" bị coi là tên show → lấy nhầm tên ca sĩ làm tên bài.
    const isShow = str => /\b(concert|live|show|playlist|xhtdrlx)\b/i.test(str) || /^(?=.*\d)[A-Z0-9]{4,}$/.test(str.trim());
    const hasArtist = str => /minzy|văn mai hương|uyên linh|hứa kim tuyền|ngọt|đức phúc|erik|tóc tiên/i.test(str.toLowerCase());

    let t = rawTitle.replace(/[｜‖]/g, "|").replace(/[\(\[].*?[\)\]]/g, " ").trim();
    t = t.replace(/\s+(live|show|concert)\s+tại\s+.*$/i, "");
    t = t.replace(/\s+tại\s+(xhtdrlx|xuân\s*hạ\s*thu\s*đông).*$/i, "");
    t = t.replace(/\s+(?:st\.?|sáng\s*tác)\s+.*$/i, "");

    t = stripTitleNoise(t);

    let parts = [];
    const pipeParts = t.split("|").map(p => p.trim()).filter(Boolean);
    if (pipeParts.length && /\s+-\s+/.test(pipeParts[0])) {
        // "Ca sĩ - Bài | Kênh/Lyrics": phần sau dấu | thường là tên kênh → bỏ
        parts = pipeParts[0].split(/\s+-\s+/).map(p => p.trim()).filter(Boolean);
    } else if (pipeParts.length >= 2) {
        parts = pipeParts;
    }
    if (parts.length === 1) t = parts[0];
    if (pipeParts.length === 1) t = pipeParts[0];

    if (parts.length >= 2) {
        let p0 = parts[0], p1 = parts[parts.length - 1];
        let finalTitle = "", finalArtist = null;

        if (isShow(p0) && !isShow(p1)) { finalTitle = p1; finalArtist = null; }
        else if (isShow(p1) && !isShow(p0)) { finalTitle = p0; finalArtist = null; }
        else if (hasArtist(p1) && !hasArtist(p0)) { finalTitle = p0; finalArtist = p1; }
        else if (hasArtist(p0) && !hasArtist(p1)) { finalTitle = p1; finalArtist = p0; }
        else {
            if (wordCount(p1) <= 3 && wordCount(p0) > 3) { finalTitle = p0; finalArtist = p1; }
            else if (wordCount(p0) <= 3 && wordCount(p1) > 3) { finalTitle = p1; finalArtist = p0; }
            else { finalTitle = p1; finalArtist = p0; }
        }
        return finalize(finalTitle.replace(/xhtdrlx/i, "").trim(), finalArtist, true);
    }

    const dblQuote = t.match(/["\u201C\u201D](.+?)["\u201C\u201D]/);
    if (dblQuote) {
        const beforeQuote = t.substring(0, t.indexOf(dblQuote[0])).replace(/\s*-\s*$/, "").trim();
        return finalize(dblQuote[1], beforeQuote ? beforeQuote : null, true);
    }
    
    const sglAfterSep = t.match(/^(.+?)\s+-\s+['\u2018\u2019](.+?)['\u2018\u2019]/);
    if (sglAfterSep) return finalize(sglAfterSep[2], sglAfterSep[1], true);

    const actionMatch = t.match(/(?:hát|cover|nghe|chơi\s*bài|play(?:ing)?|sing(?:ing)?)\s+(.+)/i);
    if (actionMatch) {
        const STOPS = new Set(["vừa","và","ở","tại","với","để","mà","rồi","nhưng","khi","lúc","trong","trên","cùng","cho","về","theo","thì","đây","này","kia","đó","đang","đã","sẽ","hay","hoặc","vì","nên","sau","trước","suốt","lại","in","at","on","by","with","from","for","the","a","an","of","and","or"]);
        const words = actionMatch[1].split(/\s+/);
        const out = [];
        for (const w of words) {
            if (STOPS.has(w.toLowerCase())) break;
            out.push(w);
            if (out.length >= 6) break;
        }
        if (out.length > 0) return finalize(out.join(" "), null, false);
    }

    const words = t.split(/\s+/);
    const TRASH = new Set(["official","music","video","lyrics","audio","mv","hd","4k","1080p","live","cover","remix","lofi","acoustic","karaoke"]);
    while (words.length && TRASH.has(words[words.length - 1].toLowerCase())) words.pop();
    while (words.length && TRASH.has(words[0].toLowerCase())) words.shift();
    return finalize(words.join(" "), null, false);
}

// ── Mở trang trên màn hình 1, trả về id của tab ──
function isOurTab(url) {
    if (!url) return false;
    if (url.startsWith(chrome.runtime.getURL("loading.html"))) return true;
    try { return findSiteByHost(new URL(url).hostname) >= 0; } catch (_) { return false; }
}

async function openOnScreen1(url) {
    const displays = await chrome.system.display.getInfo();
    displays.sort((a, b) => a.bounds.left - b.bounds.left);
    const screen1 = displays[0].bounds;

    const windows = await chrome.windows.getAll({ populate: true });
    const screen1Windows = windows.filter(w =>
        typeof w.left === "number" &&
        w.left >= screen1.left &&
        w.left < screen1.left + screen1.width
    );

    if (screen1Windows.length === 0) {
        const win = await chrome.windows.create({
            url, left: screen1.left + 50, top: screen1.top + 50,
            width: screen1.width - 100, height: screen1.height - 100, focused: true
        });
        return win?.tabs?.[0]?.id;
    }

    const targetWindow = screen1Windows[0];
    // Dùng lại tab hợp âm (hoặc tab "Đang tìm...") đang mở
    const chordTab = targetWindow.tabs?.find(tt => isOurTab(tt.url));
    let tabId;
    if (chordTab) {
        await chrome.tabs.update(chordTab.id, { url, active: true });
        tabId = chordTab.id;
    } else {
        const created = await chrome.tabs.create({ windowId: targetWindow.id, url, active: true });
        tabId = created?.id;
    }
    await chrome.windows.update(targetWindow.id, { focused: true });
    return tabId;
}

// Chuyển tab "Đang tìm..." sang trang kết quả; tab bị đóng thì mở lại
async function navigateResult(tabId, url) {
    if (tabId != null) {
        try { await chrome.tabs.update(tabId, { url, active: true }); return; } catch (_) { /* tab đã bị đóng */ }
    }
    await openOnScreen1(url);
}

// ── Nhớ kết quả AI theo tiêu đề (bấm lại cùng video thì khỏi gọi AI) ──
const AI_CACHE_KEY = "aiCache";
async function getCachedAi(rawTitle) {
    try {
        const { [AI_CACHE_KEY]: cache = {} } = await chrome.storage.session.get(AI_CACHE_KEY);
        return cache[rawTitle] || null;
    } catch (_) { return null; }
}
async function setCachedAi(rawTitle, value) {
    try {
        const { [AI_CACHE_KEY]: cache = {} } = await chrome.storage.session.get(AI_CACHE_KEY);
        cache[rawTitle] = value;
        const keys = Object.keys(cache);
        if (keys.length > 50) delete cache[keys[0]];
        await chrome.storage.session.set({ [AI_CACHE_KEY]: cache });
    } catch (_) { /* không có storage.session thì thôi */ }
}

function sameSong(a, b) {
    return !!a && !!b && removeAccents(a.title) === removeAccents(b.title) && removeAccents(a.artist || "") === removeAccents(b.artist || "");
}

// Chọn bài từ các trang đã/đang tải. strictArtist = false khi tên ca sĩ chỉ do Regex đoán
// (có thể là tên phim/kênh); covers = ca sĩ đã cover bài này (do AI cho biết).
function selectFor(guess, queries, fetches, strictArtist) {
    return selectFromSites(fetches, guess.title, guess.artist, { strictArtist, covers: guess.covers || [] })
        .catch(e => { console.warn("⚠️ Tìm nhanh lỗi:", e); return { siteIndex: -1, report: [] }; })
        .then(found => ({ guess, queries, found, weakArtist: !strictArtist }));
}

function runSearch(guess, strictArtist = true) {
    const queries = buildSearchQueries(guess.title, guess.artist, guess.altTitles);
    return selectFor(guess, queries, fetchAllSites(queries), strictArtist);
}

// Hỏi AI (có nhớ theo tiêu đề). Lỗi thì báo trên icon và trả về null.
async function getAiGuess(rawTitle, channel, apiKey, model, t0 = Date.now()) {
    const cached = await getCachedAi(rawTitle);
    if (cached) return cached;
    try {
        const ai = await extractByGemini(rawTitle, apiKey, model, channel);
        console.log(`✅ BƯỚC 4: Gemini (${Date.now() - t0} ms):`, ai);
        await clearAiError();
        if (!ai.title) return null;
        const guess = {
            title: cleanSongField(ai.title) || ai.title,
            artist: cleanSongField(ai.artist),
            altTitles: (ai.altTitles || []).map(cleanSongField).filter(Boolean),
            covers: (ai.covers || []).map(cleanSongField).filter(Boolean)
        };
        await setCachedAi(rawTitle, guess);
        return guess;
    } catch (e) {
        console.warn("⚠️ BƯỚC 4 LỖI: Gemini thất bại:", e.message);
        await reportAiError(e.message);
        return null;
    }
}

// ── LUỒNG CHẠY CHÍNH ──
chrome.action.onClicked.addListener(async (tab) => {
    console.log("🔴 BƯỚC 1: Đã click vào tab:", tab.url);

    if (!tab.url || (!tab.url.includes("youtube.com") && !tab.url.includes("spotify.com"))) {
        console.log("❌ Tab không hợp lệ, ngừng chạy.");
        return;
    }

    const t0 = Date.now();
    chrome.action.setBadgeBackgroundColor({ color: "#3b82f6" });
    chrome.action.setBadgeText({ text: "…" });
    let loadingTabId = null;

    try {
        const [results, stored] = await Promise.all([
            // world MAIN: đọc được navigator.mediaSession mà trang Spotify khai báo
            chrome.scripting.executeScript({ target: { tabId: tab.id }, func: getVideoInfo, world: "MAIN" }),
            chrome.storage.local.get(["geminiKey", "geminiModel", "dynamicExceptions"])
        ]);
        const info = results?.[0]?.result;
        if (!info?.title) { console.log("❌ Không lấy được title từ trang web."); return; }

        const rawTitle = info.title;
        const channel = info.channel || "";
        const { geminiKey, geminiModel, dynamicExceptions = [] } = stored;
        console.log("📝 BƯỚC 2: Title lấy được:", rawTitle, channel ? `(kênh: ${channel})` : "");

        // Mở ngay tab "Đang tìm..." để bấm là thấy phản hồi, không phải chờ AI + tải trang
        loadingTabId = await openOnScreen1(chrome.runtime.getURL(`loading.html?t=${encodeURIComponent(rawTitle)}`));

        let search; // { guess, queries, found }

        // ƯU TIÊN 0: NGOẠI LỆ
        const exceptionMatch = checkExceptions(rawTitle, dynamicExceptions);
        if (exceptionMatch) {
            console.log("⭐ Trúng ngoại lệ đặc biệt!", exceptionMatch);
            search = await runSearch({ title: exceptionMatch.title, artist: exceptionMatch.artist || "", altTitles: [] });
        } else {
            // Regex chạy tức thì; bắt đầu tìm luôn theo kết quả Regex trong lúc chờ AI.
            // AI ra cùng bài thì dùng luôn kết quả đó → tiết kiệm thời gian tải trang.
            // Spotify đã cho sẵn tên bài + ca sĩ chính xác; YouTube thì đoán bằng Regex
            const known = !!info.song;
            let regexGuess;
            if (known) {
                regexGuess = { title: cleanSongField(info.song) || info.song, artist: cleanSongField(info.artist) || info.artist || "", altTitles: [] };
                console.log("🎧 Bài đang phát trên Spotify:", regexGuess);
            } else {
                const r = extractByRegex(rawTitle);
                regexGuess = { title: cleanSongField(r.title), artist: cleanSongField(r.artist), altTitles: [] };
                console.log("⚙️ Kết quả Regex:", regexGuess);
            }
            const regexQueries = buildSearchQueries(regexGuess.title, regexGuess.artist);
            const regexFetches = regexGuess.title ? fetchAllSites(regexQueries) : null; // bắt đầu tải ngay

            // AI chạy song song với việc tải trang
            const aiPromise = geminiKey ? getAiGuess(rawTitle, channel, geminiKey, geminiModel, t0) : Promise.resolve(null);

            if (known && regexFetches) {
                // Spotify: chọn ngay theo tên bài + ca sĩ, không chờ AI.
                // Chỉ khi Hợp Âm Chuẩn không có bản đúng ca sĩ mới chờ AI để xét thêm các bản cover.
                search = await selectFor(regexGuess, regexQueries, regexFetches, true);
                if (search.found.siteIndex !== 0 && geminiKey) {
                    const aiGuess = await aiPromise;
                    if (aiGuess?.covers?.length && removeAccents(aiGuess.title) === removeAccents(regexGuess.title)) {
                        search = await selectFor({ ...regexGuess, covers: aiGuess.covers }, regexQueries, regexFetches, true);
                    }
                }
            } else {
                const aiGuess = await aiPromise;
                if (aiGuess && !sameSong(aiGuess, regexGuess)) {
                    search = await runSearch(aiGuess);
                } else if (regexFetches && aiGuess) {
                    // AI ra cùng bài: dùng lại các trang đã tải, chọn theo ca sĩ AI xác nhận + danh sách cover
                    search = await selectFor(aiGuess, regexQueries, regexFetches, true);
                } else if (regexFetches) {
                    search = await selectFor(regexGuess, regexQueries, regexFetches, false);
                }
            }
        }

        if (!search?.guess?.title) {
            console.log("❌ Không có title, hủy.");
            await navigateResult(loadingTabId, CHORD_SITES[0].searchUrl(cleanSongField(rawTitle) || rawTitle));
            return;
        }

        const { guess, queries, found } = search;
        console.log(`⏱️ Tìm xong sau ${Date.now() - t0} ms:`, found);
        const base = { title: guess.title, artist: guess.artist, covers: guess.covers || [], strictArtist: !search.weakArtist, queries, queryIndex: 0, ts: Date.now() };

        let url;
        if (found.siteIndex >= 0) {
            // content.js thấy stage "scroll" sẽ cuộn xuống phần hợp âm
            await chrome.storage.local.set({ pendingSearch: { ...base, siteIndex: found.siteIndex, tried: [], stage: "scroll" } });
            url = found.href;
        } else {
            // Trang tải được mà không có bài → bỏ qua; trang tải lỗi → dò lại bằng cách mở tab như cũ
            const tried = found.report.filter(r => !r.failed).map(r => r.siteIndex);
            const firstFailed = CHORD_SITES.findIndex((_, i) => !tried.includes(i));
            if (firstFailed >= 0) {
                await chrome.storage.local.set({ pendingSearch: { ...base, siteIndex: firstFailed, tried, stage: "search" } });
                url = CHORD_SITES[firstFailed].searchUrl(queries[0]);
            } else {
                // Không trang nào có đúng bài + ca sĩ: mở kết quả tìm tên bài để bạn tự chọn
                await chrome.storage.local.set({ pendingSearch: { ...base, siteIndex: 0, tried, stage: "done" } });
                url = CHORD_SITES[0].searchUrl(guess.title);
            }
        }
        console.log("🚀 BƯỚC 6: Mở link:", url);
        await navigateResult(loadingTabId, url);

    } catch (err) {
        console.error("🔥 LỖI TỔNG:", err);
    } finally {
        // Giữ chữ "AI!" nếu AI vừa lỗi, còn lại thì xoá dấu "…"
        const { lastAiError } = await chrome.storage.local.get("lastAiError");
        if (lastAiError) {
            chrome.action.setBadgeBackgroundColor({ color: "#e94560" });
            chrome.action.setBadgeText({ text: "AI!" });
        } else {
            chrome.action.setBadgeText({ text: "" });
        }
    }
});
