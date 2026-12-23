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

            const { best, tentative } = pickCandidates(links.map(toCandidate), pendingSearch.title, pendingSearch.artist, { strictArtist: pendingSearch.strictArtist !== false, covers: pendingSearch.covers || [] });
            if (tentative && !pendingSearch.tentative) {
                // Đúng tên bài nhưng trang không ghi ca sĩ: nhớ lại, thử trang khác trước
                pendingSearch.tentative = { href: tentative.href, siteIndex };
            }
            // Hợp Âm Chuẩn: đúng tên bài mà không ghi ca sĩ, hoặc bản cover của chính bài đó → chọn luôn
            const pick = best || (preferredAccepts(site, tentative) ? tentative : null);
            if (pick) {
                console.log(`[Tìm Hợp Âm] ${site.name}: chọn "${pick.text}" (điểm ${pick.score.toFixed(0)})`);
                await savePending({ stage: "scroll", tentative: null });
                window.location.replace(pick.href);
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
        showToast(`Không tìm thấy ${songLabel()} trên ${names}. Đây là kết quả tìm tên bài để bạn tự chọn.`);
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
        // Hết trang mà có bài đúng tên (trang không ghi ca sĩ) → mở bài đó
        if (pendingSearch.tentative) {
            await savePending({ siteIndex: pendingSearch.tentative.siteIndex, tried, stage: "scroll" });
            window.location.replace(pendingSearch.tentative.href);
            return;
        }
        // Hết trang: quay về kết quả tìm kiếm của trang đầu tiên để người dùng tự chọn
        if (siteIndex === 0) {
            await chrome.storage.local.remove("pendingSearch");
            showToast(`Không tìm thấy ${songLabel()}.`);
        } else {
            await savePending({ siteIndex: 0, queryIndex: 0, tried, stage: "done" });
            window.location.replace(CHORD_SITES[0].searchUrl(pendingSearch.title));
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

    function songLabel() {
        return pendingSearch.artist ? `"${pendingSearch.title}" của ${pendingSearch.artist}` : `"${pendingSearch.title}"`;
    }

    // Đọc tên bài + ca sĩ của 1 kết quả trên trang
    function toCandidate(a) {
        const url = new URL(a.href);
        const key = u => site.canonicalKey ? site.canonicalKey(u) : u.href;
        // Khối kết quả: tổ tiên lớn nhất vẫn chỉ chứa đúng 1 bài
        let box = a.parentElement || a;
        for (let el = box; el && el !== document.body; el = el.parentElement) {
            const songs = new Set(Array.from(el.querySelectorAll ? el.querySelectorAll("a[href]") : [])
                .filter(x => site.songLinkPattern.test(x.href)).map(x => { try { return key(new URL(x.href)); } catch (_) { return x.href; } }));
            if (songs.size > 1) break;
            box = el;
        }
        const artists = site.artistLinkPattern && box.querySelectorAll
            ? Array.from(box.querySelectorAll("a[href]")).filter(x => { try { return site.artistLinkPattern.test(new URL(x.href).pathname); } catch (_) { return false; } })
                .map(x => (x.textContent || "").trim()).filter(Boolean)
            : [];
        const fromUrl = site.parseSongUrl ? site.parseSongUrl(url) : { title: "", artist: "" };
        if (fromUrl.artist) artists.push(fromUrl.artist);
        const text = (a.textContent || "").trim() || fromUrl.title;
        return { href: a.href, text, artists, block: (box.textContent || "").slice(0, 400) };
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
