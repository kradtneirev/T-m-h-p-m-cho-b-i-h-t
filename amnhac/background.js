chrome.action.onClicked.addListener(async (tab) => {
    console.log("🔴 BƯỚC 1: Đã click vào tab:", tab.url);

    if (!tab.url || (!tab.url.includes("youtube.com") && !tab.url.includes("spotify.com"))) {
        console.log("❌ Tab không hợp lệ, ngừng chạy.");
        return;
    }

// ── Lấy title thô từ tab ──
    function getRawTitle() {
        if (window.location.hostname.includes("youtube.com")) {
            return document.title
                .replace(/^\(\d+\)\s+/, "")
                .replace(/\s*-\s*youtube$/i, "");
        } else if (window.location.hostname.includes("spotify.com")) {
            // Lấy chính xác tên bài hát và ca sĩ đang phát trên thanh Player của Spotify
            const titleEl = document.querySelector('[data-testid="context-item-info-title"]');
            const artistEl = document.querySelector('[data-testid="context-item-info-subtitles"]');
            
            if (titleEl) {
                let text = titleEl.innerText;
                if (artistEl) {
                    text += " - " + artistEl.innerText; // Ghép lại thành chuẩn "Bài hát - Ca sĩ"
                }
                return text;
            }
            
            // Dự phòng nếu không thấy thanh Player: Lấy từ tiêu đề web
            let t = document.title;
            t = t.replace(/\s*-\s*song(?:\s*and\s*lyrics)?\s*by\s*/i, " - ");
            t = t.replace(/\s*\|\s*spotify$/i, "");
            return t;
        }
        return document.title;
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
    async function extractByGemini(rawTitle, apiKey) {
        console.log("🤖 Đang gọi Gemini API...");
        const prompt = `Từ tiêu đề YouTube/Spotify sau, trích xuất tên bài hát và nghệ sĩ.\nTrả về JSON thuần túy:\n{"title": "tên bài hát", "artist": "tên nghệ sĩ"}\nNếu không rõ nghệ sĩ thì để "artist": "".\n\nInput: "${rawTitle}"\nOutput:`;

        const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: prompt }] }],
                    generationConfig: { maxOutputTokens: 100, temperature: 0 }
                })
            }
        );

        if (!res.ok) throw new Error(`Gemini API error ${res.status}`);
        const data = await res.json();
        const text = (data.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();
        
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (!jsonMatch) throw new Error("Không tìm thấy JSON trong phản hồi của AI");
        
        return JSON.parse(jsonMatch[0]);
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
        const isShow = str => /\b(concert|live|show|playlist|xhtdrlx)\b|^[A-Z0-9]{4,}$/i.test(str);
        const hasArtist = str => /minzy|văn mai hương|uyên linh|hứa kim tuyền|ngọt|đức phúc|erik|tóc tiên/i.test(str.toLowerCase());

        let t = rawTitle.replace(/[｜‖]/g, "|").replace(/[\(\[].*?[\)\]]/g, " ").trim();
        t = t.replace(/\s+(live|show|concert)\s+tại\s+.*$/i, "");
        t = t.replace(/\s+tại\s+(xhtdrlx|xuân\s*hạ\s*thu\s*đông).*$/i, "");
        t = t.replace(/\s+(?:st\.?|sáng\s*tác)\s+.*$/i, "");

        let parts = [];
        if (t.includes("|")) parts = t.split("|").map(p => p.trim()).filter(Boolean);
        else if (/\s+-\s+/.test(t)) parts = t.split(/\s+-\s+/).map(p => p.trim()).filter(Boolean);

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

    // ── LUỒNG CHẠY CHÍNH ──
    try {
        const results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: getRawTitle });
        if (!results?.[0]?.result) { console.log("❌ Không lấy được title từ trang web."); return; }
        
        const rawTitle = results[0].result;
        console.log("📝 BƯỚC 2: Title lấy được:", rawTitle);

        // Kéo API Key VÀ danh sách ngoại lệ Local từ bộ nhớ Chrome
        const { geminiKey, dynamicExceptions = [] } = await chrome.storage.local.get(["geminiKey", "dynamicExceptions"]);

        let title = "";
        let artist = "";

        // ƯU TIÊN 0: QUÉT NGOẠI LỆ TRƯỚC TIÊN
        const exceptionMatch = checkExceptions(rawTitle, dynamicExceptions);
        if (exceptionMatch) {
            console.log("⭐ Trúng ngoại lệ đặc biệt!", exceptionMatch);
            title = exceptionMatch.title;
            artist = exceptionMatch.artist || "";
        }

        // ƯU TIÊN 1: DÙNG AI (Chỉ chạy nếu không trúng ngoại lệ)
        if (!title && geminiKey) {
            try {
                const ai = await extractByGemini(rawTitle, geminiKey);
                console.log("✅ BƯỚC 4: Kết quả Gemini trả về:", ai);
                if (ai.title) {
                    title = ai.title;
                    artist = ai.artist || "";
                }
            } catch (e) {
                console.warn("⚠️ BƯỚC 4 LỖI: Gemini thất bại:", e);
            }
        }

        // ƯU TIÊN 2: DÙNG REGEX (Dự phòng)
        if (!title) {
            console.log("⚙️ Đang chạy dự phòng bằng Regex...");
            const regexResult = extractByRegex(rawTitle);
            title = regexResult.title;
            artist = regexResult.artist || "";
            console.log("⚙️ Kết quả Regex:", regexResult);
        }

        if (!title) {
            console.log("❌ Không có title, hủy mở tab mới.");
            return;
        }

        const q = artist ? `${title} ${artist}` : title;
        const hacUrl = `https://hopamchuan.com/search?q=${encodeURIComponent(q)}&_t=${encodeURIComponent(title)}&_a=${encodeURIComponent(artist || "")}#autoclick`;
        console.log("🚀 BƯỚC 6: Chuẩn bị mở link:", hacUrl);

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
            await chrome.windows.create({
                url: hacUrl, left: screen1.left + 50, top: screen1.top + 50,
                width: screen1.width - 100, height: screen1.height - 100, focused: true
            });
            return;
        }

        const targetWindow = screen1Windows[0];
        const hacTabEntry = targetWindow.tabs?.find(tt => tt.url?.includes("hopamchuan.com"));
        if (hacTabEntry) {
            await chrome.tabs.update(hacTabEntry.id, { url: hacUrl, active: true });
        } else {
            await chrome.tabs.create({ windowId: targetWindow.id, url: hacUrl, active: true });
        }
        await chrome.windows.update(targetWindow.id, { focused: true });

    } catch (err) {
        console.error("🔥 LỖI TỔNG:", err);
    }
});