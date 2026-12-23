// Chạy: node tests/run-tests.js   (không cần cài gì thêm, chỉ cần Node 18+)
// Test logic của extension bằng cách giả lập API chrome, fetch và DOM.
const fs = require("fs"), vm = require("vm"), path = require("path"), assert = require("assert");
const DIR = path.join(__dirname, "..", "amnhac");
const read = f => fs.readFileSync(path.join(DIR, f), "utf8");
let passed = 0;
async function test(name, fn) {
    try { await fn(); passed++; console.log("  ✓", name); }
    catch (e) { console.error("  ✗", name, "\n   ", e.message); process.exitCode = 1; }
}

// ── Nạp background.js với chrome/fetch giả ──
function loadBackground(fetchImpl) {
    const listeners = {};
    const chrome = {
        action: { onClicked: { addListener: f => listeners.click = f }, setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
        runtime: { onMessage: { addListener: f => listeners.msg = f } },
        storage: { local: { set: async () => {}, remove: async () => {}, get: async () => ({}) } },
    };
    const ctx = { chrome, fetch: fetchImpl, console: { log() {}, warn() {}, error() {} }, AbortController, setTimeout, clearTimeout, URL };
    ctx.importScripts = f => vm.runInContext(read(f), ctx);
    vm.createContext(ctx);
    vm.runInContext(read("background.js"), ctx);
    ctx.listeners = listeners;
    return ctx;
}

// ── Nạp content.js trên một trang giả ──
function runContent({ href, links, pending }) {
    return new Promise(resolve => {
        const u = new URL(href);
        const store = { pendingSearch: pending };
        const result = { replaced: null, store, toast: false };
        const anchors = links.map(l => {
            const a = { href: l.href, textContent: l.text };
            // l.artistLinks: [{ href, text }] → link ca sĩ nằm cùng khối với link bài
            const artistAnchors = (l.artistLinks || []).map(x => ({ href: x.href, textContent: x.text }));
            a.parentElement = { textContent: l.text + " " + (l.block || ""), parentElement: null, querySelectorAll: () => [a, ...artistAnchors] };
            return a;
        });
        const done = () => resolve(result);
        const ctx = {
            console: { log() {}, warn() {} }, Date, URL,
            setTimeout: f => f(),
            setInterval: f => { const id = {}; setImmediate(async () => { for (let i = 0; i < 20 && !id.stop; i++) await f(); }); return id; },
            clearInterval: id => { id.stop = true; },
            window: { location: { hostname: u.hostname, pathname: u.pathname, replace: x => { result.replaced = x; done(); } }, scrollY: 0, scrollTo: done, scrollBy: done },
            document: {
                querySelectorAll: sel => sel === "a[href]" ? anchors : [], querySelector: () => null,
                createElement: () => ({ style: {}, addEventListener() {}, remove() {} }),
                body: { appendChild() { result.toast = true; done(); } }
            },
            chrome: { storage: { local: { get: async () => ({ ...store }), set: async o => Object.assign(store, o), remove: async k => { delete store[k]; } } } },
        };
        vm.createContext(ctx);
        vm.runInContext(read("sites.js") + "\n" + read("content.js"), ctx);
        setTimeout(done, 300);
    });
}

(async () => {
    const bg = loadBackground(async () => { throw new Error("no fetch"); });
    const parse = t => { const r = bg.extractByRegex(t); return { title: bg.cleanSongField(r.title), artist: bg.cleanSongField(r.artist) }; };

    console.log("Tách tên bài từ tiêu đề YouTube/Spotify");
    const cases = [
        ["Bryan Adams - Heaven (Official Music Video)", "heaven", "bryan adams"],
        ["Bryan Adams - Heaven - Official Music Video", "heaven", "bryan adams"],
        ["Ed Sheeran - Perfect (Official Music Video)", "perfect", "ed sheeran"],
        ["Justin Bieber ft. Ludacris - Baby (Official Music Video)", "baby", "justin bieber"],
        ["Queen – Bohemian Rhapsody (Official Video Remastered)", "bohemian rhapsody", "queen"],
        ["Imagine Dragons - Believer | Lyrics", "believer", "imagine dragons"],
        ["Adele - Hello [Lyrics]", "hello", "adele"],
        ["Coldplay - Yellow (Official Video)", "yellow", "coldplay"],
        ["Hòa Minzy - Bắc Bling | Official MV", "bắc bling", "hòa minzy"],
        ["Ngọt - Xanh", "xanh", "ngọt"],
        ["Em Của Ngày Hôm Qua - Sơn Tùng M-TP", "em của ngày hôm qua", "sơn tùng m tp"],
    ];
    for (const [raw, title, artist] of cases) {
        await test(raw, () => assert.deepStrictEqual({ ...parse(raw) }, { title, artist }));
    }
    await test("cleanSongField bỏ (Official Music Video) trong kết quả AI", () => {
        assert.strictEqual(bg.cleanSongField("Heaven (Official Music Video)"), "Heaven");
        assert.strictEqual(bg.cleanSongField("Có Ai Thương Em Như Anh"), "Có Ai Thương Em Như Anh");
    });

    console.log("Chấm điểm & cách tìm");
    const S = require(path.join(DIR, "sites.js"));
    await test("các cách tìm: bài + ca sĩ → bài → ca sĩ", () =>
        assert.deepStrictEqual(S.buildSearchQueries("Heaven", "Bryan Adams"), ["Heaven Bryan Adams", "Heaven", "Bryan Adams"]));
    await test("không có ca sĩ thì chỉ tìm tên bài", () => assert.deepStrictEqual(S.buildSearchQueries("Xanh", ""), ["Xanh"]));
    await test("tách ngược (bài = ca sĩ) vẫn khớp", () =>
        assert(S.scoreCandidateBothWays("Heaven", "Bryan Adams", "Bryan Adams", "Heaven") >= S.MIN_MATCH_SCORE));
    await test("bài khác của cùng ca sĩ không khớp", () =>
        assert(S.scoreCandidateBothWays("Summer Of '69", "Bryan Adams", "Heaven", "Bryan Adams") < S.MIN_MATCH_SCORE));
    await test("không chọn liên khúc khi tìm bài lẻ", () => assert(S.scoreCandidate("Liên khúc Xanh", "", "Xanh", "") < S.MIN_MATCH_SCORE));
    await test("nhận đúng host, kể cả tên miền con", () => {
        assert.strictEqual(S.findSiteByHost("tabs.ultimate-guitar.com"), 2);
        assert.strictEqual(S.findSiteByHost("evilhopamchuan.com"), -1);
    });

    console.log("Luồng tìm trên các trang");
    const base = { title: "Heaven", artist: "Bryan Adams", queries: ["Heaven Bryan Adams", "Heaven", "Bryan Adams"], tried: [], ts: Date.now() };
    await test("có bài khớp → mở bài và chuyển sang bước cuộn", async () => {
        const r = await runContent({ href: "https://hopamchuan.com/search?q=x", pending: { ...base, siteIndex: 0, queryIndex: 0, stage: "search" },
            links: [{ href: "https://hopamchuan.com/song/1/a", text: "Summer Of '69", block: "Bryan Adams" }, { href: "https://hopamchuan.com/song/2/heaven", text: "Heaven", block: "Bryan Adams" }] });
        assert.strictEqual(r.replaced, "https://hopamchuan.com/song/2/heaven");
        assert.strictEqual(r.store.pendingSearch.stage, "scroll");
    });
    await test("không khớp → thử cách tìm kế tiếp trên cùng trang", async () => {
        const r = await runContent({ href: "https://hopamchuan.com/search?q=x", pending: { ...base, siteIndex: 0, queryIndex: 0, stage: "search" },
            links: [{ href: "https://hopamchuan.com/song/1/a", text: "Summer Of '69", block: "Bryan Adams" }] });
        assert.strictEqual(r.replaced, "https://hopamchuan.com/search?q=Heaven");
        assert.strictEqual(r.store.pendingSearch.queryIndex, 1);
    });
    await test("tìm theo tên ca sĩ ra danh sách bài → chọn đúng Heaven", async () => {
        const r = await runContent({ href: "https://hopamchuan.com/search?q=Bryan%20Adams", pending: { ...base, siteIndex: 0, queryIndex: 2, stage: "search" },
            links: ["Summer Of '69", "Please Forgive Me", "Heaven", "Everything I Do"].map((t, i) => ({ href: `https://hopamchuan.com/song/${i}/x`, text: t, block: "Bryan Adams" })) });
        assert.strictEqual(r.replaced, "https://hopamchuan.com/song/2/x");
    });
    await test("hết cách tìm trên trang → sang Hợp Âm Việt", async () => {
        const r = await runContent({ href: "https://hopamchuan.com/search?q=x", links: [], pending: { ...base, siteIndex: 0, queryIndex: 2, stage: "search" } });
        assert(r.replaced.startsWith("https://hopamviet.vn/chord/search.html?song=Heaven%20Bryan%20Adams"));
        assert.strictEqual(r.store.pendingSearch.queryIndex, 0);
        assert.strictEqual(JSON.stringify(r.store.pendingSearch.tried), "[0]");
    });
    await test("Hợp Âm Việt hết cách → sang Ultimate Guitar", async () => {
        const r = await runContent({ href: "https://hopamviet.vn/chord/search.html?song=x", links: [], pending: { ...base, siteIndex: 1, queryIndex: 2, tried: [0], stage: "search" } });
        assert(r.replaced.startsWith("https://www.ultimate-guitar.com/search.php"));
    });
    await test("Ultimate Guitar tìm thấy bản chords", async () => {
        const r = await runContent({ href: "https://www.ultimate-guitar.com/search.php?search_type=title&value=x", pending: { ...base, siteIndex: 2, queryIndex: 0, tried: [0, 1], stage: "search" },
            links: [{ href: "https://tabs.ultimate-guitar.com/tab/bryan-adams/heaven-tabs-1", text: "Heaven" }, { href: "https://tabs.ultimate-guitar.com/tab/bryan-adams/heaven-chords-2", text: "Heaven" }] });
        assert.strictEqual(r.replaced, "https://tabs.ultimate-guitar.com/tab/bryan-adams/heaven-chords-2");
    });
    await test("không trang nào có → quay về Hợp Âm Chuẩn và báo", async () => {
        let r = await runContent({ href: "https://www.ultimate-guitar.com/search.php?x", links: [], pending: { ...base, siteIndex: 2, queryIndex: 2, tried: [0, 1], stage: "search" } });
        assert(r.replaced.startsWith("https://hopamchuan.com/search")); assert.strictEqual(r.store.pendingSearch.stage, "done");
        r = await runContent({ href: "https://hopamchuan.com/search?q=x", links: [], pending: { ...r.store.pendingSearch } });
        assert(r.toast); assert(!r.store.pendingSearch);
    });
    await test("lượt tìm cũ (quá 90 giây) bị bỏ qua", async () => {
        const r = await runContent({ href: "https://hopamchuan.com/search?q=x", links: [], pending: { ...base, siteIndex: 0, queryIndex: 0, stage: "search", ts: Date.now() - 999999 } });
        assert(!r.replaced);
    });

    console.log("Gọi Gemini");
    function fakeGemini(script) {
        const calls = [];
        const ctx = loadBackground(async (url, opts) => {
            const body = JSON.parse(opts.body);
            calls.push({ url, key: opts.headers["x-goog-api-key"], thinking: !!body.generationConfig.thinkingConfig });
            const r = script.shift();
            return { ok: r.status === 200, status: r.status, statusText: "", json: async () => r.body };
        });
        return { ctx, calls };
    }
    const ok = t => ({ status: 200, body: { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "...", thought: true }, { text: t }] } }] } });
    await test("model đầu ngừng (404) → tự thử model sau, key gửi qua header", async () => {
        const { ctx, calls } = fakeGemini([{ status: 404, body: { error: { message: "not found" } } }, ok('{"title":"Heaven","artist":"Bryan Adams"}')]);
        const r = await ctx.extractByGemini("Bryan Adams - Heaven (Official Music Video)", "AIzaTEST");
        assert.strictEqual(r.title, "Heaven"); assert.strictEqual(r.model, "gemini-3.6-flash");
        assert(!calls[0].url.includes("key=")); assert.strictEqual(calls[0].key, "AIzaTEST");
    });
    await test("model không nhận mức suy nghĩ minimal → gọi lại không kèm", async () => {
        const { ctx, calls } = fakeGemini([{ status: 400, body: { error: { message: "thinking level not supported" } } }, ok('```json\n{"title":"A","artist":""}\n```')]);
        const r = await ctx.extractByGemini("x", "k", "gemini-3.8-flash");
        assert.strictEqual(r.title, "A"); assert(calls[0].thinking && !calls[1].thinking);
    });
    await test("key sai → báo lỗi rõ, không thử tiếp", async () => {
        const { ctx, calls } = fakeGemini([{ status: 400, body: { error: { message: "API key not valid. Please pass a valid API key." } } }]);
        await assert.rejects(ctx.extractByGemini("x", "bad"), /API key không hợp lệ/); assert.strictEqual(calls.length, 1);
    });
    await test("hết lượt ở mọi model → gộp lỗi 429", async () => {
        const { ctx } = fakeGemini([429, 429, 429].map(status => ({ status, body: { error: { message: "quota" } } })));
        await assert.rejects(ctx.extractByGemini("x", "k"), /429/);
    });

    console.log("Tìm nhanh song song (tải ngầm trang kết quả)");
    await test("Project Hail Mary - Sign Of The Times: Regex vẫn có cách tìm 'chỉ tên bài'", () => {
        const r = parse("Project Hail Mary - Sign Of The Times");
        assert.strictEqual(r.title, "sign of the times");
        const qs = S.buildSearchQueries(r.title, r.artist);
        assert(qs.includes("sign of the times"));
    });
    const HAC_HTML = `<div class="song-item"><a class="song-title" href="/song/10220/sign-of-the-times/?s=1">Sign Of The Times</a>
        - <a href="/artist/3001/harry-styles">Harry Styles</a></div>
        <div class="song-item"><a class="song-title" href="/song/10220/sign-of-the-times/Krxstinang?s=1">Sign Of The Times</a></div>
        <aside><a href="/song/1/em-cua-ngay-hom-qua/">Em Của Ngày Hôm Qua</a></aside>`;
    const HAC_EMPTY = `<h3>Không tìm thấy kết quả bạn mong muốn?</h3><aside><a href="/song/1/em-cua-ngay-hom-qua/">Em Của Ngày Hôm Qua</a></aside>`;
    const UG_HTML = `<div class="js-store" data-content="{&quot;store&quot;:{&quot;page&quot;:{&quot;data&quot;:{&quot;results&quot;:[{&quot;song_name&quot;:&quot;Sign Of The Times&quot;,&quot;tab_url&quot;:&quot;https:\/\/tabs.ultimate-guitar.com\/tab\/harry-styles\/sign-of-the-times-chords-1960339&quot;},{&quot;tab_url&quot;:&quot;https:\/\/tabs.ultimate-guitar.com\/tab\/harry-styles\/sign-of-the-times-tabs-1&quot;}]}}}}"></div>`;

    function loadSearch(fetchImpl) {
        const ctx = { fetch: fetchImpl, AbortController, setTimeout, clearTimeout, URL, console };
        vm.createContext(ctx);
        vm.runInContext(read("sites.js") + "\n" + read("search.js"), ctx);
        return ctx;
    }
    await test("đọc link bài từ HTML Hợp Âm Chuẩn, gộp các bản của cùng 1 bài", () => {
        const ctx = loadSearch();
        const c = ctx.extractCandidatesFromHtml(HAC_HTML, vm.runInContext("CHORD_SITES[0]", ctx), "https://hopamchuan.com/search?q=x");
        assert.strictEqual(c.length, 2);
        assert.strictEqual(c[0].href, "https://hopamchuan.com/song/10220/sign-of-the-times/?s=1");
        assert.strictEqual(JSON.stringify(c[0].artists), '["Harry Styles"]');
    });
    await test("đọc link chords từ dữ liệu JSON của Ultimate Guitar", () => {
        const ctx = loadSearch();
        const c = ctx.extractCandidatesFromHtml(UG_HTML, vm.runInContext("CHORD_SITES[2]", ctx), "https://www.ultimate-guitar.com/search.php");
        assert.strictEqual(c.length, 1);
        assert.strictEqual(c[0].href, "https://tabs.ultimate-guitar.com/tab/harry-styles/sign-of-the-times-chords-1960339");
        assert.strictEqual(c[0].text, "sign of the times");
        assert.strictEqual(JSON.stringify(c[0].artists), '["harry styles"]');
    });
    function routeFetch({ hac = q => /project/i.test(q) || /harry styles/i.test(q) && !/sign/i.test(q) ? HAC_EMPTY : HAC_HTML, hacStatus = 200, ugDelay = 0, ug = () => UG_HTML, ugStatus = 200, hav = () => "<html></html>", gemini, geminiDelay = 0 } = {}) {
        const log = [];
        const fn = async (url, opts = {}) => {
            log.push(url);
            const u = new URL(url);
            const q = u.searchParams.get("q") || u.searchParams.get("song") || u.searchParams.get("value") || "";
            const respond = (status, text) => ({ ok: status === 200, status, statusText: "", text: async () => text, json: async () => JSON.parse(text) });
            if (u.hostname.includes("generativelanguage")) { await new Promise(r => setTimeout(r, geminiDelay)); fn.geminiDoneAt = Date.now(); return respond(200, JSON.stringify(gemini)); }
            if (u.hostname.includes("hopamchuan")) return respond(hacStatus, hac(q));
            if (u.hostname.includes("ultimate-guitar")) { await new Promise(r => setTimeout(r, ugDelay)); return respond(ugStatus, ug(q)); }
            if (u.hostname.includes("hopamviet")) return respond(200, hav(q));
            return respond(200, "<html></html>");
        };
        fn.log = log;
        return fn;
    }
    await test("Hợp Âm Chuẩn có bài → trả về ngay, không đợi trang chậm hơn", async () => {
        const ctx = loadSearch(routeFetch({ ugDelay: 3000 }));
        const qs = S.buildSearchQueries("Sign Of The Times", "Harry Styles");
        const t0 = Date.now();
        const r = await ctx.fastSearch("Sign Of The Times", "Harry Styles", qs);
        assert.strictEqual(r.siteIndex, 0);
        assert.strictEqual(r.href, "https://hopamchuan.com/song/10220/sign-of-the-times/?s=1");
        assert(Date.now() - t0 < 1000, "phải xong trước khi Ultimate Guitar trả lời");
    });
    await test("Hợp Âm Chuẩn không có → lấy bài từ trang sau", async () => {
        const ctx = loadSearch(routeFetch({ hac: () => HAC_EMPTY }));
        const r = await ctx.fastSearch("Sign Of The Times", "Harry Styles", S.buildSearchQueries("Sign Of The Times", "Harry Styles"));
        assert.strictEqual(r.siteIndex, 2);
        assert(/sign-of-the-times-chords/.test(r.href));
    });

    // Chạy cả luồng bấm icon với chrome giả
    async function clickFlow(fetchImpl, info, storageData, session = {}) {
        const store = { ...storageData };
        const opened = [];
        opened.times = [];
        const chrome = {
            action: { onClicked: { addListener: f => chrome._click = f }, setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
            runtime: { onMessage: { addListener() {} }, getURL: p => "chrome-extension://abc/" + p },
            scripting: { executeScript: async () => [{ result: info }] },
            storage: {
                local: { get: async () => ({ ...store }), set: async o => Object.assign(store, o), remove: async k => { [].concat(k).forEach(x => delete store[x]); } },
                session: { get: async () => ({ ...session }), set: async o => Object.assign(session, o) }
            },
            system: { display: { getInfo: async () => [{ bounds: { left: 0, top: 0, width: 1920, height: 1080 } }] } },
            windows: { getAll: async () => [{ id: 1, left: 0, tabs: [] }], update: async () => {}, create: async o => { opened.push(o.url); return { tabs: [{ id: 5 }] }; } },
            tabs: { create: async o => { opened.push(o.url); opened.times.push(Date.now()); return { id: 5 }; }, update: async (id, o) => { opened.push(o.url); opened.times.push(Date.now()); } },
        };
        const ctx = { chrome, fetch: fetchImpl, console: { log() {}, warn() {}, error: console.error }, AbortController, setTimeout, clearTimeout, URL };
        ctx.importScripts = (...fs) => fs.forEach(f => vm.runInContext(read(f), ctx));
        vm.createContext(ctx);
        vm.runInContext(read("background.js"), ctx);
        await chrome._click({ id: 7, url: "https://www.youtube.com/watch?v=x" });
        return { opened, store, last: opened[opened.length - 1] };
    }
    const info = { title: "Project Hail Mary - Sign Of The Times", channel: "Amazon MGM Studios" };
    await test("AI nhận ra bài của Harry Styles → mở thẳng trang bài trên Hợp Âm Chuẩn", async () => {
        const f = routeFetch({ gemini: { candidates: [{ content: { parts: [{ text: '{"title":"Sign of the Times","artist":"Harry Styles","alt_titles":[]}' }] } }] } });
        const { opened, store, last } = await clickFlow(f, info, { geminiKey: "AIzaTEST" });
        assert(opened[0].includes("loading.html"), "phải mở trang Đang tìm ngay");
        assert.strictEqual(last, "https://hopamchuan.com/song/10220/sign-of-the-times/?s=1");
        assert.strictEqual(store.pendingSearch.stage, "scroll");
        const geminiBody = f.log.find(u => u.includes("generativelanguage"));
        assert(geminiBody, "phải gọi AI");
    });
    await test("không có key → Regex + tìm song song vẫn mở thẳng bài", async () => {
        const { last } = await clickFlow(routeFetch(), info, {});
        assert.strictEqual(last, "https://hopamchuan.com/song/10220/sign-of-the-times/?s=1");
    });
    await test("Hợp Âm Chuẩn chặn tải ngầm → quay về cách mở tab dò như cũ", async () => {
        const { last, store } = await clickFlow(routeFetch({ hacStatus: 403, hac: () => "" }), { title: "Ngọt - Xanh", channel: "" }, {});
        assert(last.startsWith("https://hopamchuan.com/search?q="));
        assert.strictEqual(store.pendingSearch.stage, "search");
        assert.strictEqual(store.pendingSearch.siteIndex, 0);
    });
    await test("prompt gửi AI có tên kênh và quy tắc tên phim", () => {
        const p = bg.buildGeminiPrompt("Project Hail Mary - Sign Of The Times", "Amazon MGM Studios");
        assert(p.includes("Amazon MGM Studios")); assert(p.includes("tên phim"));
    });

    console.log("Đúng ca sĩ (Alphaville - Forever Young)");
    // Dựng theo đúng cấu trúc trang kết quả thật của Hợp Âm Chuẩn (xem ngày 23/12/2026):
    // link bài → " - " → link ca sĩ, rồi link người đăng và link các phiên bản (cùng id bài)
    const hacItem = (id, title, artists, uploader) => `<div class="song-item"><div class="song-title-row">
        <a class="song-title" href="https://hopamchuan.com/song/${id}/forever-young/?s=1">${title}</a>
        <span> - ${artists.map(([aid, slug, name]) => `<a href="https://hopamchuan.com/artist/${aid}/${slug}">${name}</a>`).join(" , ")}</span></div>
        <div class="song-preview-lyric">[C]...</div>
        <div><a href="https://hopamchuan.com/profile/v/${uploader}">${uploader}</a>, 2018</div>
        <div><a href="https://hopamchuan.com/song/${id}/forever-young/${uploader}?s=1">${title}</a> <a href="https://hopamchuan.com/profile/v/${uploader}">(${uploader})</a></div></div>`;
    const HAC_FOREVER = [
        hacItem(19920, "Forever Young", [[25946, "blackpink", "BLACKPINK"]], "mittodiep"),
        hacItem(85452, "Forever Young", [[190028, "thien-y-thuan", "Thiện Y Thuần (单依纯)"]], "hoanglanhuong1012"),
        hacItem(16153, "Forever young", [[11454, "one-direction", "One Direction"]], "hoanghamy98"),
        hacItem(77810, "Forever Young", [[67177, "ava-max", "Ava Max"], [4500, "david-guetta", "David Guetta"]], "dungnguyen27041996"),
    ].join("\n");
    const UG_FOREVER = `<div class="js-store" data-content="{&quot;results&quot;:[{&quot;tab_url&quot;:&quot;https:\/\/tabs.ultimate-guitar.com\/tab\/alphaville\/forever-young-chords-17460&quot;},{&quot;tab_url&quot;:&quot;https:\/\/tabs.ultimate-guitar.com\/tab\/one-direction\/forever-young-chords-1&quot;}]}"></div>`;
    const foreverInfo = { title: "Alphaville - Forever Young (Official Video HD)", channel: "Alphaville" };
    const foreverFetch = (extra = {}) => routeFetch({ hac: q => /alphaville/i.test(q) ? HAC_EMPTY : HAC_FOREVER, ug: () => UG_FOREVER, ...extra });
    await test("tách đúng: Forever Young / Alphaville", () => assert.deepStrictEqual({ ...parse(foreverInfo.title) }, { title: "forever young", artist: "alphaville" }));
    await test("BLACKPINK, One Direction… bị loại vì khác ca sĩ", () => {
        assert.strictEqual(S.evaluateCandidate({ text: "Forever Young", artists: ["BLACKPINK"] }, "Forever Young", "Alphaville").status, "mismatch");
        assert.strictEqual(S.evaluateCandidate({ text: "Forever Young", artists: ["Ava Max", "David Guetta"] }, "Forever Young", "Alphaville").status, "mismatch");
        assert.strictEqual(S.evaluateCandidate({ text: "forever young", artists: ["alphaville"] }, "Forever Young", "Alphaville").status, "match");
    });
    await test("ca sĩ viết khác vẫn khớp (Ngọt ↔ Ngọt Band, Sơn Tùng ↔ Sơn Tùng M-TP)", () => {
        assert(S.artistMatches(["Ngọt Band"], "Ngọt")); assert(S.artistMatches(["Sơn Tùng M-TP"], "Sơn Tùng")); assert(!S.artistMatches(["BLACKPINK"], "Alphaville"));
    });
    await test("đúng tên bài sai ca sĩ ở Hợp Âm Chuẩn → mở bản Alphaville ở Ultimate Guitar (có AI)", async () => {
        const f = foreverFetch({ gemini: { candidates: [{ content: { parts: [{ text: '{"title":"Forever Young","artist":"Alphaville","alt_titles":[]}' }] } }] } });
        const { last } = await clickFlow(f, foreverInfo, { geminiKey: "k" });
        assert.strictEqual(last, "https://tabs.ultimate-guitar.com/tab/alphaville/forever-young-chords-17460");
    });
    await test("đọc đúng 4 bài + ca sĩ từ trang kết quả thật của Hợp Âm Chuẩn", () => {
        const ctx = loadSearch();
        const c = ctx.extractCandidatesFromHtml(HAC_FOREVER, vm.runInContext("CHORD_SITES[0]", ctx), "https://hopamchuan.com/search?q=Forever%20Young");
        assert.strictEqual(c.length, 4);
        assert.strictEqual(JSON.stringify(c.map(x => x.artists)), JSON.stringify([["BLACKPINK"], ["Thiện Y Thuần (单依纯)"], ["One Direction"], ["Ava Max", "David Guetta"]]));
    });
    await test("AI cho biết One Direction đã cover → mở bản One Direction trên Hợp Âm Chuẩn", async () => {
        const f = foreverFetch({ gemini: { candidates: [{ content: { parts: [{ text: '{"title":"Forever Young","artist":"Alphaville","alt_titles":[],"covers":["One Direction","Youth Group"]}' }] } }] } });
        const { last, store } = await clickFlow(f, foreverInfo, { geminiKey: "k" });
        assert.strictEqual(last, "https://hopamchuan.com/song/16153/forever-young/?s=1");
        assert.strictEqual(JSON.stringify(store.pendingSearch.covers), '["One Direction","Youth Group"]');
    });
    await test("không có key vẫn mở bản Alphaville", async () => {
        const { last } = await clickFlow(foreverFetch(), foreverInfo, {});
        assert.strictEqual(last, "https://tabs.ultimate-guitar.com/tab/alphaville/forever-young-chords-17460");
    });
    await test("không trang nào có bản Alphaville → mở trang kết quả để tự chọn, không mở nhầm BLACKPINK", async () => {
        const f = foreverFetch({ ug: () => UG_FOREVER.split("alphaville").join("someone-else"),
            hav: () => `<a href="/chord/song/diem-xua/W8IU0FD8.html">Diễm xưa</a>`,
            gemini: { candidates: [{ content: { parts: [{ text: '{"title":"Forever Young","artist":"Alphaville","alt_titles":[]}' }] } }] } });
        const { last, store } = await clickFlow(f, foreverInfo, { geminiKey: "k" });
        assert.strictEqual(last, "https://hopamchuan.com/search?q=Forever%20Young");
        assert.strictEqual(store.pendingSearch.stage, "done");
    });
    await test("trang tab dò (content.js) cũng bỏ bản khác ca sĩ", async () => {
        const r = await runContent({ href: "https://hopamchuan.com/search?q=x", pending: { title: "Forever Young", artist: "Alphaville", queries: ["Forever Young Alphaville", "Forever Young", "Alphaville"], queryIndex: 1, siteIndex: 0, tried: [], stage: "search", ts: Date.now() },
            links: [{ href: "https://hopamchuan.com/song/19920/forever-young/?s=1", text: "Forever Young", artistLinks: [{ href: "https://hopamchuan.com/artist/25946/blackpink", text: "BLACKPINK" }] }] });
        assert.strictEqual(r.replaced, "https://hopamchuan.com/search?q=Alphaville");
    });

    console.log("Tốc độ");
    await test("bấm là mở trang 'Đang tìm…' ngay, trước khi AI trả lời", async () => {
        const f = foreverFetch({ geminiDelay: 400, gemini: { candidates: [{ content: { parts: [{ text: '{"title":"Forever Young","artist":"Alphaville","alt_titles":[]}' }] } }] } });
        const { opened } = await clickFlow(f, foreverInfo, { geminiKey: "k" });
        assert(opened[0].includes("loading.html"));
        assert(opened.times[0] < f.geminiDoneAt - 300, "trang Đang tìm phải hiện trước khi AI xong");
    });
    await test("AI ra cùng bài với Regex → không tìm lại lần 2 (tìm song song với lúc chờ AI)", async () => {
        const f = foreverFetch({ geminiDelay: 200, gemini: { candidates: [{ content: { parts: [{ text: '{"title":"Forever Young","artist":"Alphaville","alt_titles":[]}' }] } }] } });
        const t0 = Date.now();
        await clickFlow(f, foreverInfo, { geminiKey: "k" });
        const hacCalls = f.log.filter(u => u.includes("hopamchuan")).length;
        assert.strictEqual(hacCalls, 3, `chỉ 3 lượt tìm Hợp Âm Chuẩn (thực tế ${hacCalls})`);
        assert(Date.now() - t0 < 400, "tổng thời gian ≈ thời gian AI, không cộng thêm thời gian tải trang");
    });
    await test("bấm lại cùng video → dùng kết quả AI đã nhớ, không gọi AI nữa", async () => {
        const g = { candidates: [{ content: { parts: [{ text: '{"title":"Forever Young","artist":"Alphaville","alt_titles":[]}' }] } }] };
        const session = {};
        await clickFlow(foreverFetch({ gemini: g }), foreverInfo, { geminiKey: "k" }, session);
        const f2 = foreverFetch({ gemini: g });
        await clickFlow(f2, foreverInfo, { geminiKey: "k" }, session);
        assert(!f2.log.some(u => u.includes("generativelanguage")));
    });

    console.log("Ưu tiên Hợp Âm Chuẩn");
    const UG_HEAVEN = `<div class="js-store" data-content="{&quot;r&quot;:[{&quot;tab_url&quot;:&quot;https:\/\/tabs.ultimate-guitar.com\/tab\/bryan-adams\/heaven-chords-1&quot;}]}"></div>`;
    const heavenAi = { candidates: [{ content: { parts: [{ text: '{"title":"Heaven","artist":"Bryan Adams","alt_titles":[]}' }] } }] };
    const heavenInfo = { title: "Bryan Adams - Heaven (Official Music Video)", channel: "" };
    await test("Hợp Âm Chuẩn có bài đúng tên nhưng không ghi ca sĩ → vẫn mở Hợp Âm Chuẩn, không sang Ultimate Guitar", async () => {
        const f = routeFetch({ hac: () => `<div><a href="/song/4525/heaven/">Heaven</a></div>`, ug: () => UG_HEAVEN, gemini: heavenAi });
        const { last } = await clickFlow(f, heavenInfo, { geminiKey: "k" });
        assert.strictEqual(last, "https://hopamchuan.com/song/4525/heaven/");
    });
    await test("ca sĩ viết khác (không dấu, M-TP ↔ MTP, gõ sai 1 chữ) vẫn mở Hợp Âm Chuẩn", async () => {
        const hac = `<div><a href="/song/1/noi-nay-co-anh/">Nơi Này Có Anh</a> - <a href="/artist/9/son-tung-m-tp">Sơn Tùng M-TP</a></div>`;
        const ug = `<div class="js-store" data-content="{&quot;r&quot;:[{&quot;tab_url&quot;:&quot;https:\/\/tabs.ultimate-guitar.com\/tab\/son-tung-mtp\/noi-nay-co-anh-chords-1&quot;}]}"></div>`;
        const ai = { candidates: [{ content: { parts: [{ text: '{"title":"Noi Nay Co Anh","artist":"Son Tung MTP","alt_titles":[]}' }] } }] };
        const { last } = await clickFlow(routeFetch({ hac: () => hac, ug: () => ug, gemini: ai }), { title: "NƠI NÀY CÓ ANH | OFFICIAL MUSIC VIDEO | SƠN TÙNG M-TP", channel: "" }, { geminiKey: "k" });
        assert.strictEqual(last, "https://hopamchuan.com/song/1/noi-nay-co-anh/");
        assert(S.artistMatches(["Alphavile"], "Alphaville"));
    });
    await test("Hợp Âm Chuẩn đúng ca sĩ thì mở luôn dù trang khác điểm cao hơn", async () => {
        const f = routeFetch({ hac: () => `<div><a href="/song/4525/heaven-live/">Heaven (Live)</a> - <a href="/artist/1/bryan-adams">Bryan Adams</a></div>`, ug: () => UG_HEAVEN, gemini: heavenAi });
        const { last } = await clickFlow(f, heavenInfo, { geminiKey: "k" });
        assert.strictEqual(last, "https://hopamchuan.com/song/4525/heaven-live/");
    });
    await test("trang tab dò: Hợp Âm Chuẩn không ghi ca sĩ → chọn luôn", async () => {
        const r = await runContent({ href: "https://hopamchuan.com/search?q=x", pending: { title: "Heaven", artist: "Bryan Adams", queries: ["Heaven Bryan Adams"], queryIndex: 0, siteIndex: 0, tried: [], stage: "search", ts: Date.now() },
            links: [{ href: "https://hopamchuan.com/song/4525/heaven/", text: "Heaven" }] });
        assert.strictEqual(r.replaced, "https://hopamchuan.com/song/4525/heaven/");
    });

    console.log("Spotify");
    // Giả lập trang để chạy getVideoInfo (hàm được chép vào tab Spotify/YouTube)
    function runInfo({ host, title = "", mediaSession = null, bar = null, sidebar = null }) {
        const el = t => t == null ? null : { textContent: t };
        const barEl = bar && { querySelector: sel => sel.includes("info-title") || sel.includes("context-item-link") ? el(bar.song) : el(bar.artist) };
        const document = {
            title,
            querySelector: sel => {
                if (/now-playing-widget|now-playing-bar|footer/.test(sel)) return barEl;
                // data-testid này cũng có ở danh sách bên cạnh → nếu tìm cả trang sẽ lấy nhầm
                if (sel.includes("context-item-info-title")) return el(sidebar);
                return null;
            }
        };
        const ctx = { window: { location: { hostname: host } }, document, navigator: { mediaSession: mediaSession ? { metadata: mediaSession } : {} } };
        vm.createContext(ctx);
        vm.runInContext(read("background.js").match(/function getVideoInfo\(\) \{[\s\S]*?\r?\n\}\r?\n/)[0] + "\nresult = getVideoInfo();", ctx);
        return JSON.parse(JSON.stringify(ctx.result));
    }
    await test("Spotify: đọc bài đang phát từ Media Session", () => {
        const r = runInfo({ host: "open.spotify.com", title: "Heaven • Bryan Adams", mediaSession: { title: "Heaven", artist: "Bryan Adams" }, sidebar: "Chẳng Giống Giáng Sinh" });
        assert.deepStrictEqual(r, { title: "Heaven - Bryan Adams", channel: "", song: "Heaven", artist: "Bryan Adams", source: "spotify" });
    });
    await test("Spotify: không lấy nhầm bài ở danh sách bên cạnh (lỗi Chẳng Giống Giáng Sinh)", () => {
        const r = runInfo({ host: "open.spotify.com", bar: { song: "Forever Young", artist: "Alphaville" }, sidebar: "Chẳng Giống Giáng Sinh" });
        assert.strictEqual(r.song, "Forever Young"); assert.strictEqual(r.artist, "Alphaville");
    });
    await test("Spotify: dự phòng bằng tiêu đề tab 'Bài • Ca sĩ'", () => {
        const r = runInfo({ host: "open.spotify.com", title: "Sign of the Times • Harry Styles", sidebar: "Chẳng Giống Giáng Sinh" });
        assert.strictEqual(r.song, "Sign of the Times"); assert.strictEqual(r.artist, "Harry Styles");
    });
    await test("Spotify: nhiều ca sĩ thì lấy người đầu để tìm", () => {
        const r = runInfo({ host: "open.spotify.com", mediaSession: { title: "Forever Young", artist: "David Guetta, Alphaville, Ava Max" } });
        assert.strictEqual(r.artist, "David Guetta"); assert.strictEqual(r.title, "Forever Young - David Guetta");
    });
    await test("YouTube vẫn lấy tiêu đề video như cũ", () => {
        const r = runInfo({ host: "www.youtube.com", title: "(3) Bryan Adams - Heaven (Official Music Video) - YouTube" });
        assert.strictEqual(r.title, "Bryan Adams - Heaven (Official Music Video)"); assert.strictEqual(r.source, "youtube");
    });
    await test("Spotify: mở thẳng bài đang phát, không cần chờ AI", async () => {
        const f = routeFetch({ hac: q => /heaven/i.test(q) ? `<div><a href="/song/4525/heaven/">Heaven</a> - <a href="/artist/1/bryan-adams">Bryan Adams</a></div>` : HAC_EMPTY,
            geminiDelay: 3000, gemini: heavenAi });
        const t0 = Date.now();
        const { last } = await clickFlow(f, { title: "Heaven - Bryan Adams", channel: "", song: "Heaven", artist: "Bryan Adams", source: "spotify" }, { geminiKey: "k" });
        assert.strictEqual(last, "https://hopamchuan.com/song/4525/heaven/");
        assert(Date.now() - t0 < 1500, "Hợp Âm Chuẩn có bài thì không đợi AI");
    });
    await test("Spotify: đổi bài thì tìm bài mới, không dùng lại kết quả cũ", async () => {
        const session = {};
        const hac = q => /heaven/i.test(q) ? `<div><a href="/song/4525/heaven/">Heaven</a> - <a href="/artist/1/bryan-adams">Bryan Adams</a></div>`
            : /sign/i.test(q) ? HAC_HTML : HAC_EMPTY;
        const a = await clickFlow(routeFetch({ hac }), { title: "Heaven - Bryan Adams", song: "Heaven", artist: "Bryan Adams", source: "spotify" }, {}, session);
        const b = await clickFlow(routeFetch({ hac }), { title: "Sign of the Times - Harry Styles", song: "Sign of the Times", artist: "Harry Styles", source: "spotify" }, {}, session);
        assert.strictEqual(a.last, "https://hopamchuan.com/song/4525/heaven/");
        assert.strictEqual(b.last, "https://hopamchuan.com/song/10220/sign-of-the-times/?s=1");
    });

    console.log(process.exitCode ? "\nCÓ TEST LỖI" : `\nTất cả ${passed} test đều qua`);
})();
