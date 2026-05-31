// ========================================================
// PHẦN 1: AUTO-CLICK BÀI HÁT TẠI TRANG TÌM KIẾM
// ========================================================
if (window.location.hostname.includes("hopamchuan.com") && window.location.hash.includes("autoclick")) {
    let attempts = 0;

    function removeAccents(str) {
        return str ? str.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase() : '';
    }

    const urlParams = new URLSearchParams(window.location.search);
    const titleStr = urlParams.get('_t') || urlParams.get('q') || "";
    const artistStr = urlParams.get('_a') || "";
    
    const cleanTitle = removeAccents(titleStr).trim();
    const cleanArtist = removeAccents(artistStr).trim();
    
    const titleWords = cleanTitle.split(/\s+/).filter(Boolean);
    const artistWords = cleanArtist.split(/\s+/).filter(Boolean);

    const clickInterval = setInterval(() => {
        attempts++;

        if (attempts > 30) {
            clearInterval(clickInterval);
            return;
        }

        const songLinks = Array.from(document.querySelectorAll("a.song-title"));
        const fallbackLinks = Array.from(document.querySelectorAll("a")).filter(a => /\/song\/\d+/.test(a.href));
        const listToSearch = songLinks.length > 0 ? songLinks : fallbackLinks;

        if (listToSearch.length > 0) {
            clearInterval(clickInterval);
            
            let bestLink = listToSearch[0].href; 
            let maxScore = -1;

            if (titleWords.length > 0) {
                for (const a of listToSearch) {
                    const songName = removeAccents(a.textContent || a.innerText).trim();
                    const blockText = removeAccents(a.parentElement.textContent || "").trim();
                    
                    let score = 0;
                    const songNameWords = songName.split(/\W+/).filter(Boolean);
                    
                    let titleMatches = 0;
                    for (const w of titleWords) {
                        if (songNameWords.includes(w)) titleMatches++;
                    }
                    const titleMatchRatio = titleWords.length > 0 ? titleMatches / titleWords.length : 0;
                    score += titleMatchRatio * 100;
                    
                    if (songName === cleanTitle) {
                        score += 100;
                    } else if (songName.includes(cleanTitle) || cleanTitle.includes(songName)) {
                        score += 30;
                    }

                    if (titleMatches > 0) {
                        const blockWords = blockText.split(/\W+/).filter(Boolean);
                        let artistMatches = 0;
                        for (const aw of artistWords) {
                            if (blockWords.includes(aw)) artistMatches++;
                        }
                        const artistMatchRatio = artistWords.length > 0 ? artistMatches / artistWords.length : 0;
                        score += artistMatchRatio * 40;
                    }

                    const isMashup = /mashup|lien khuc/.test(songName);
                    const queryIsMashup = /mashup|lien khuc/.test(cleanTitle);
                    if (isMashup && !queryIsMashup) {
                        score -= 200; 
                    }

                    if (score > maxScore) {
                        maxScore = score;
                        bestLink = a.href;
                    }
                }
            }

            if (maxScore >= 40 || titleWords.length === 0) {
                // Gắn thêm lệnh #autoscroll vào đường link để báo hiệu cho màn hình sau
                let finalLink = bestLink;
                if (finalLink.includes('#')) finalLink = finalLink.replace(/#.*/, '#autoscroll');
                else finalLink = finalLink + '#autoscroll';
                
                window.location.replace(finalLink);
            } else {
                console.log(`[Tìm Hợp Âm] Dừng auto-click! Không có bài nào qua được mức an toàn.`);
            }
        }
    }, 500);
}

// ========================================================
// PHẦN 2: AUTO-SCROLL XUỐNG HỢP ÂM TẠI TRANG BÀI HÁT
// ========================================================
if (window.location.hostname.includes("hopamchuan.com") && window.location.pathname.includes("/song/") && window.location.hash.includes("autoscroll")) {
    
    // Đợi 0.8s để trang web render xong toàn bộ layout, thanh công cụ và banner
    setTimeout(() => {
        // Tìm trúng cái khung chứa chữ và hợp âm
        const lyricContent = document.querySelector('.song-lyric') || document.querySelector('#song-lyric-content');
        
        if (lyricContent) {
            // Lấy vị trí của phần hợp âm, trừ đi 50px (để không bị thanh menu dính bên trên che khuất)
            const headerOffset = 50; 
            const elementPosition = lyricContent.getBoundingClientRect().top;
            const offsetPosition = elementPosition + window.scrollY - headerOffset;
            
            // Cuộn mượt mà xuống
            window.scrollTo({
                top: offsetPosition,
                behavior: "smooth"
            });
        } else {
            // Nhỡ web Hợp Âm Chuẩn có đổi giao diện thì dự phòng cuộn cố định xuống 350px
            window.scrollBy({ top: 290, behavior: 'smooth' });
        }
        
        // Xóa mã #autoscroll trên thanh địa chỉ để bạn bấm F5 (tải lại trang) không bị cuộn lại lần nữa
        history.replaceState(null, null, window.location.pathname + window.location.search);
        
    }, 800);
}