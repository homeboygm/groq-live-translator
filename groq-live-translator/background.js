chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "start_capture") {
    handleStartCapture(request.tabId).then(sendResponse);
    return true;
  }

  if (request.action === "stop_capture") {
    handleStopCapture().then(sendResponse);
    return true;
  }

  if (request.action === "get_groq_config") {
    chrome.storage.local.get("groq_config").then(({ groq_config }) => {
      sendResponse({ ok: true, groq_config });
    }).catch((error) => {
      sendResponse({ ok: false, error: error.message || "读取配置失败" });
    });
    return true;
  }

  if (request.action === "push_caption") {
    handlePushCaption(request.tabId, request.original, request.translated).then(sendResponse);
    return true;
  }
});

async function handleStartCapture(tabId) {
  console.log("收到启动指令，准备创建离屏文档...");

  if (!tabId) {
    return { ok: false, error: "缺失目标标签页" };
  }

  try {
    const { groq_config } = await chrome.storage.local.get("groq_config");
    if (!groq_config?.apiKey) {
      return { ok: false, error: "缺失 Groq 配置，请先填写 API Key" };
    }

    await ensureOffscreenDocument();

    let streamId;
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    } catch (e) {
      if (e.message?.includes("active stream")) {
        console.warn("⚠️ 检测到已存在活跃流，尝试停止并重启...");
        const stopResponse = await chrome.runtime.sendMessage({ action: "stop_capture_offscreen" });
        if (!stopResponse?.ok) {
          throw new Error(stopResponse?.error || "旧音频流停止失败");
        }
        streamId = await getMediaStreamIdWithRetry(tabId);
      } else {
        throw e;
      }
    }

    console.log("✅ 获取到 Stream ID:", streamId);

    const beginResponse = await chrome.runtime.sendMessage({
      action: "begin_capture",
      streamId,
      tabId
    });

    if (!beginResponse?.ok) {
      throw new Error(beginResponse?.error || "离屏文档启动捕获失败");
    }

    return { ok: true };
  } catch (e) {
    console.error("❌ 启动捕获失败:", e);
    return { ok: false, error: e.message || "启动捕获失败" };
  }
}

async function handleStopCapture() {
  try {
    await ensureOffscreenDocument();
    const response = await chrome.runtime.sendMessage({ action: "stop_capture_offscreen" });
    if (!response?.ok) {
      throw new Error(response?.error || "停止失败");
    }
    return { ok: true };
  } catch (e) {
    console.error("❌ 停止捕获失败:", e);
    return { ok: false, error: e.message || "停止失败" };
  }
}

async function handlePushCaption(tabId, original, translated) {
  try {
    if (!tabId) {
      throw new Error("缺失目标标签页");
    }

    await chrome.tabs.sendMessage(tabId, {
      action: "update_caption",
      original,
      translated
    });

    return { ok: true };
  } catch (e) {
    console.error("❌ 推送字幕失败:", e);
    return { ok: false, error: e.message || "推送字幕失败" };
  }
}

async function ensureOffscreenDocument() {
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"]
  });

  if (existingContexts.length > 0) {
    return;
  }

  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["USER_MEDIA"],
    justification: "Capture tab audio for real-time translation"
  });
  await delay(500);
}

async function getMediaStreamIdWithRetry(tabId) {
  const retryDelays = [1200, 2000, 3000];

  for (let attempt = 0; attempt < retryDelays.length; attempt += 1) {
    try {
      return await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    } catch (error) {
      const isActiveStreamError = error.message?.includes("active stream");
      if (!isActiveStreamError || attempt === retryDelays.length - 1) {
        throw error;
      }
      await delay(retryDelays[attempt]);
    }
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
