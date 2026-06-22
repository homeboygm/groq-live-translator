const apiKeyInput = document.getElementById('apiKey');
const srcLangSelect = document.getElementById('srcLang');
const tarLangSelect = document.getElementById('tarLang');
const statusEl = document.getElementById('status');

initPopup();

async function initPopup() {
  const { groq_config } = await chrome.storage.local.get("groq_config");
  if (!groq_config) return;

  srcLangSelect.value = groq_config.srcLang || "en";
  tarLangSelect.value = groq_config.tarLang || "中文";

  if (groq_config.apiKey) {
    apiKeyInput.placeholder = `已保存 API Key (${maskKey(groq_config.apiKey)})`;
  }
}

document.getElementById('startBtn').onclick = async () => {
  const { groq_config } = await chrome.storage.local.get("groq_config");
  const enteredKey = sanitizeApiKey(apiKeyInput.value);
  const savedKey = sanitizeApiKey(groq_config?.apiKey || "");
  const apiKey = enteredKey || savedKey;

  if (!isValidGroqApiKey(apiKey)) {
    statusEl.innerText = "请输入纯英文的完整 Groq API Key";
    return;
  }

  const config = {
    apiKey,
    srcLang: srcLangSelect.value,
    tarLang: tarLangSelect.value
  };

  await chrome.storage.local.set({ groq_config: config });

  chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
    const activeTab = tabs[0];
    if (!activeTab?.id) {
      statusEl.innerText = "找不到当前标签页";
      return;
    }

    const response = await chrome.runtime.sendMessage({
      action: "start_capture",
      tabId: activeTab.id
    });

    statusEl.innerText = response?.ok ? "正在实时翻译..." : (response?.error || "启动失败");
  });
};

document.getElementById('stopBtn').onclick = async () => {
  const response = await chrome.runtime.sendMessage({ action: "stop_capture" });
  statusEl.innerText = response?.ok ? "已停止" : (response?.error || "停止失败");
};

function maskKey(apiKey) {
  if (apiKey.length <= 8) return "已保存";
  return `${apiKey.slice(0, 4)}••••${apiKey.slice(-2)}`;
}

function sanitizeApiKey(value) {
  return String(value || "")
    .replace(/\u2026/g, "")
    .replace(/\s+/g, "")
    .trim();
}

function isValidGroqApiKey(value) {
  return /^gsk_[\x21-\x7E]+$/.test(value);
}
