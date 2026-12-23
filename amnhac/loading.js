// Hiện tiêu đề video đang tìm (chỉ đặt textContent, không chèn HTML)
const t = new URLSearchParams(location.search).get("t");
if (t) document.getElementById("title").textContent = t;
