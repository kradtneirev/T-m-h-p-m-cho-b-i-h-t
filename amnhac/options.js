const keyInput   = document.getElementById("apiKey");
const modelInput = document.getElementById("model");
const statusEl   = document.getElementById("status");
const modeEl     = document.getElementById("modeDisplay");
const testEl     = document.getElementById("testResult");
const lastErrEl  = document.getElementById("lastError");

function showStatus(msg, isError = false) {
  statusEl.textContent = msg;
  statusEl.className = "status" + (isError ? " error" : "");
  statusEl.style.display = "inline";
  setTimeout(() => statusEl.style.display = "none", 2500);
}

function updateMode(hasKey) {
  modeEl.textContent = hasKey
    ? "✅ AI bật — dùng Gemini để tách tên bài, lỗi thì tự chuyển sang Regex"
    : "⚠️ Chưa có key — chỉ dùng Regex (vẫn hoạt động tốt với phần lớn title)";
}

function renderLastError(lastAiError) {
  if (!lastAiError) { lastErrEl.textContent = ""; return; }
  const when = new Date(lastAiError.at).toLocaleString("vi-VN");
  lastErrEl.textContent = `Lỗi AI gần nhất (${when}):\n${lastAiError.message}`;
}

chrome.storage.local.get(["geminiKey", "geminiModel", "lastAiError"], ({ geminiKey, geminiModel, lastAiError }) => {
  if (geminiKey) keyInput.value = geminiKey;
  if (geminiModel) modelInput.value = geminiModel;
  updateMode(!!geminiKey);
  renderLastError(lastAiError);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.lastAiError) renderLastError(changes.lastAiError.newValue);
});

document.getElementById("save").addEventListener("click", () => {
  const val = keyInput.value.trim();
  const model = modelInput.value.trim();
  if (!val) { showStatus("Vui lòng nhập API key!", true); return; }

  const data = { geminiKey: val };
  const done = () => {
    showStatus(val.startsWith("AIza") ? "✓ Đã lưu!" : "✓ Đã lưu (key lạ, hãy bấm Kiểm tra AI)");
    updateMode(true);
  };
  if (model) {
    chrome.storage.local.set({ ...data, geminiModel: model }, done);
  } else {
    chrome.storage.local.set(data, () => chrome.storage.local.remove("geminiModel", done));
  }
});

document.getElementById("test").addEventListener("click", async () => {
  const apiKey = keyInput.value.trim();
  if (!apiKey) { showStatus("Vui lòng nhập API key!", true); return; }
  testEl.style.color = "#ccc";
  testEl.textContent = "⏳ Đang gọi Gemini...";
  try {
    const res = await chrome.runtime.sendMessage({ type: "testGemini", apiKey, model: modelInput.value.trim() });
    if (res?.ok) {
      testEl.style.color = "#5dbb8a";
      testEl.textContent = `✅ AI hoạt động (model ${res.result.model}).\nThử: "${res.result.title}" – ${res.result.artist || "không rõ ca sĩ"}`;
    } else {
      testEl.style.color = "#e07070";
      testEl.textContent = `❌ AI lỗi: ${res?.error || "không rõ nguyên nhân"}`;
    }
  } catch (e) {
    testEl.style.color = "#e07070";
    testEl.textContent = `❌ Không gửi được yêu cầu tới extension: ${e.message}`;
  }
});

document.getElementById("clear").addEventListener("click", () => {
  chrome.storage.local.remove(["geminiKey", "lastAiError"], () => {
    keyInput.value = "";
    testEl.textContent = "";
    showStatus("Đã xoá key");
    updateMode(false);
  });
});
// ==========================================
// LOGIC QUẢN LÝ NGOẠI LỆ (LOCAL)
// ==========================================
const exKeywords = document.getElementById("exKeywords");
const exTitle = document.getElementById("exTitle");
const exArtist = document.getElementById("exArtist");
const btnAddEx = document.getElementById("addException");
const exList = document.getElementById("exceptionList");

// Hàm vẽ danh sách
function renderExceptions() {
  chrome.storage.local.get({ dynamicExceptions: [] }, (res) => {
    const list = res.dynamicExceptions;
    exList.innerHTML = "";
    
    if (list.length === 0) {
      exList.innerHTML = "<div style='color:#888;'>Chưa có ngoại lệ nào được thêm.</div>";
      return;
    }

    list.forEach((ex, index) => {
      const item = document.createElement("div");
      item.style.background = "#0f1f3d";
      item.style.padding = "10px";
      item.style.borderRadius = "8px";
      item.style.marginBottom = "8px";
      item.style.display = "flex";
      item.style.justifyContent = "space-between";
      item.style.alignItems = "center";
      
      item.innerHTML = `
        <div>
          <div style="color:#7eb8f7; margin-bottom:4px; font-size: 0.75rem;">🔑 [${ex.keywords.join(", ")}]</div>
          <div style="color:#5dbb8a; font-weight:bold;">🎵 ${ex.title} <span style="color:#ccc; font-weight:normal;">- ${ex.artist || 'Không rõ'}</span></div>
        </div>
        <button data-index="${index}" class="btn-clear" style="padding:6px 10px; font-size:0.8rem;">Xóa</button>
      `;
      exList.appendChild(item);
    });

    // Bắt sự kiện xóa
    exList.querySelectorAll("button").forEach(btn => {
      btn.addEventListener("click", (e) => {
        const idx = e.target.getAttribute("data-index");
        list.splice(idx, 1);
        chrome.storage.local.set({ dynamicExceptions: list }, renderExceptions);
      });
    });
  });
}

// Bắt sự kiện Thêm
btnAddEx.addEventListener("click", () => {
  const kw = exKeywords.value.trim();
  const t = exTitle.value.trim();
  const a = exArtist.value.trim();

  if (!kw || !t) {
    showStatus("Vui lòng nhập từ khóa và tên bài hát!", true);
    return;
  }

  // Tách từ khóa bằng dấu phẩy và làm sạch khoảng trắng
  const keywordsArray = kw.split(",").map(k => k.trim().toLowerCase()).filter(Boolean);

  chrome.storage.local.get({ dynamicExceptions: [] }, (res) => {
    const list = res.dynamicExceptions;
    list.push({ keywords: keywordsArray, title: t, artist: a });
    
    chrome.storage.local.set({ dynamicExceptions: list }, () => {
      exKeywords.value = "";
      exTitle.value = "";
      exArtist.value = "";
      showStatus("✓ Đã thêm ngoại lệ mới!");
      renderExceptions();
    });
  });
});

// Khởi chạy khi mở trang
renderExceptions();