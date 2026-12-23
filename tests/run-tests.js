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
        const anchors = links.map(l => ({ href: l.href, textContent: l.text, parentElement: { textContent: l.text + " " + (l.block || "") } }));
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

    console.log(process.exitCode ? "\nCÓ TEST LỖI" : `\nTất cả ${passed} test đều qua`);
})();
