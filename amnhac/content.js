// ========================================================
// Chạy trên các trang hợp âm trong CHORD_SITES (sites.js nạp trước file này).
// Trạng thái tìm kiếm được background.js lưu ở chrome.storage.local.pendingSearch:
//   { title, artist, queries: [], queryIndex, siteIndex, tried: [], stage: "search" | "scroll" | "done", ts }
// ========================================================
(async () => {
    const SEARCH_TIMEOUT_MS = 90 * 1000; // Quá 90 giây thì coi như lượt tìm cũ, bỏ qua
    const POLL_MS = 500;
    const MAX_POLLS = 12;                // ~6 giây chờ kết quả trên mỗi lần tìm

    const siteIndex = findSiteByHost(window.location.hostname);
    if (siteIndex < 0) return;
    const site = CHORD_SITES[siteIndex];

    const { pendingSearch } = await chrome.storage.local.get("pendingSearch");
    if (!pendingSearch || Date.now() - pendingSearch.ts > SEARCH_TIMEOUT_MS) return;
    const queries = pendingSearch.queries?.length ? pendingSearch.queries : [pendingSearch.title];
    const queryIndex = pendingSearch.queryIndex || 0;

    const savePending = (patch) => chrome.storage.local.set({ pendingSearch: { ...pendingSearch, ...patch, ts: Date.now() } });

    // ── PHẦN 1: TRANG TÌM KIẾM → chọn bài khớp nhất, không có thì sang trang khác ──
    if (pendingSearch.stage === "search" && pendingSearch.siteIndex === siteIndex && site.isSearchPage(window.location)) {
        let attempts = 0;
        const timer = setInterval(async () => {
            attempts++;
            const links = collectSongLinks(site);
            if (links.length === 0 && attempts < MAX_POLLS) return;
            clearInterval(timer);

            const best = pickBest(links, pendingSearch.title, pendingSearch.artist);
            if (best) {
                console.log(`[Tìm Hợp Âm] ${site.name}: chọn "${best.text}" (điểm ${best.score.toFixed(0)})`);
                await savePending({ stage: "scroll" });
                window.location.replace(best.href);
            } else {
                console.log(`[Tìm Hợp Âm] ${site.name} "${queries[queryIndex]}": không có bài khớp (${links.length} kết quả).`);
                await tryNext();
            }
        }, POLL_MS);
        return;
    }

    // ── PHẦN 2: TRANG BÀI HÁT → cuộn xuống phần hợp âm ──
    if (pendingSearch.stage === "scroll" && site.isSongPage(window.location)) {
        await chrome.storage.local.remove("pendingSearch");
        setTimeout(() => scrollToLyrics(site), 800);
        return;
    }

    // ── PHẦN 3: ĐÃ THỬ HẾT CÁC TRANG → báo cho người dùng ──
    if (pendingSearch.stage === "done" && pendingSearch.siteIndex === siteIndex) {
        await chrome.storage.local.remove("pendingSearch");
        const names = (pendingSearch.tried || []).map(i => CHORD_SITES[i]?.name).filter(Boolean).join(", ");
        showToast(`Không tìm thấy bài khớp với "${pendingSearch.title}" trên ${names}. Đây là kết quả tìm kiếm để bạn tự chọn.`);
    }

    // ────────────────────────────────────────────────────────
    // Thử cách tìm kế tiếp trên trang này; hết cách thì sang trang kế tiếp
    async function tryNext() {
        if (queryIndex + 1 < queries.length) {
            await savePending({ queryIndex: queryIndex + 1, stage: "search" });
            window.location.replace(site.searchUrl(queries[queryIndex + 1]));
            return;
        }
        const tried = [...(pendingSearch.tried || []), siteIndex];
        const next = CHORD_SITES.findIndex((s, i) => !tried.includes(i));
        if (next >= 0) {
            await savePending({ siteIndex: next, queryIndex: 0, tried, stage: "search" });
            window.location.replace(CHORD_SITES[next].searchUrl(queries[0]));
            return;
        }
        // Hết trang: quay về kết quả tìm kiếm của trang đầu tiên để người dùng tự chọn
        if (siteIndex === 0) {
            await chrome.storage.local.remove("pendingSearch");
            showToast(`Không tìm thấy bài khớp với "${pendingSearch.title}".`);
        } else {
            await savePending({ siteIndex: 0, queryIndex: 0, tried, stage: "done" });
            window.location.replace(CHORD_SITES[0].searchUrl(queries[0]));
        }
    }

    function collectSongLinks(s) {
        let anchors = s.resultSelector ? Array.from(document.querySelectorAll(s.resultSelector)) : [];
        if (anchors.length === 0) {
            anchors = Array.from(document.querySelectorAll("a[href]")).filter(a => s.songLinkPattern.test(a.href));
        }
        const seen = new Set();
        return anchors.filter(a => {
            if (!a.href || seen.has(a.href)) return false;
            seen.add(a.href);
            return (a.textContent || "").trim().length > 0;
        });
    }

    function pickBest(links, title, artist) {
        let best = null;
        for (const a of links) {
            const text = (a.textContent || "").trim();
            const block = (a.parentElement || a).textContent || "";
            const score = scoreCandidateBothWays(text, block, title, artist);
            if (!best || score > best.score) best = { href: a.href, text, score };
        }
        return best && best.score >= MIN_MATCH_SCORE ? best : null;
    }

    function scrollToLyrics(s) {
        const el = s.lyricSelectors.map(sel => document.querySelector(sel)).find(Boolean);
        if (el) {
            const top = el.getBoundingClientRect().top + window.scrollY - 50; // chừa chỗ cho thanh menu
            window.scrollTo({ top, behavior: "smooth" });
        } else {
            window.scrollBy({ top: s.scrollFallback, behavior: "smooth" });
        }
    }

    function showToast(msg) {
        const box = document.createElement("div");
        box.textContent = "🎸 " + msg;
        Object.assign(box.style, {
            position: "fixed", top: "16px", right: "16px", zIndex: 2147483647, maxWidth: "380px",
            background: "#16213e", color: "#fff", padding: "12px 16px", borderRadius: "10px",
            boxShadow: "0 6px 24px #0008", font: "14px/1.45 sans-serif", cursor: "pointer"
        });
        box.addEventListener("click", () => box.remove());
        document.body.appendChild(box);
        setTimeout(() => box.remove(), 9000);
    }
})();
