console.log("🚀 OpenClaw Pro Content Script 已加载！");
let captionDiv;
let originalHistory = [];
let translatedHistory = [];
const MAX_CAPTION_LINES = 3;

function createCaptionBar() {
  console.log("🛠️ 正在创建字幕显示条...");
  captionDiv = document.createElement('div');
  captionDiv.id = 'oc-pro-caption-bar';
  captionDiv.innerHTML = `
    <div id="oc-trans-text" style="font-size: 24px; font-weight: 600; margin-bottom: 8px;">准备就绪...</div>
    <div id="oc-orig-text" style="font-size: 14px; opacity: 0.7;">等待音频信号...</div>
  `;
  document.body.appendChild(captionDiv);
}

chrome.runtime.onMessage.addListener((request) => {
  console.log("📩 收到来自后台的消息:", request);
  if (request.action === "update_caption") {
    try {
      if (!captionDiv) createCaptionBar();

      const transEl = document.getElementById('oc-trans-text');
      const origEl = document.getElementById('oc-orig-text');

      if (!transEl || !origEl) {
        console.error("❌ 字幕 DOM 元素未找到，无法更新字幕");
        return;
      }

      translatedHistory = pushCaptionLine(translatedHistory, request.translated);
      originalHistory = pushCaptionLine(originalHistory, request.original);

      transEl.innerText = translatedHistory.join('\n');
      origEl.innerText = originalHistory.join('\n');

      captionDiv.style.animation = 'none';
      captionDiv.offsetHeight;
      captionDiv.style.animation = 'fadeIn 0.3s ease-in';
    } catch (e) {
      console.error("❌ 更新字幕失败:", e);
    }
  }
});

function pushCaptionLine(history, incomingText) {
  const nextText = normalizeCaption(incomingText);
  if (!nextText) {
    return history;
  }

  if (history.length === 0) {
    return [nextText];
  }

  const updatedHistory = [...history];
  const lastText = updatedHistory[updatedHistory.length - 1];

  if (nextText === lastText) {
    return updatedHistory;
  }

  if (nextText.startsWith(lastText)) {
    updatedHistory[updatedHistory.length - 1] = nextText;
    return updatedHistory;
  }

  const overlap = getOverlapSuffix(lastText, nextText);
  if (overlap > 0) {
    updatedHistory[updatedHistory.length - 1] = `${lastText}${nextText.slice(overlap)}`;
    return updatedHistory;
  }

  updatedHistory.push(nextText);
  return updatedHistory.slice(-MAX_CAPTION_LINES);
}

function normalizeCaption(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function getOverlapSuffix(previousText, nextText) {
  const maxOverlap = Math.min(previousText.length, nextText.length);

  for (let size = maxOverlap; size >= 6; size -= 1) {
    if (previousText.slice(-size) === nextText.slice(0, size)) {
      return size;
    }
  }

  return 0;
}
