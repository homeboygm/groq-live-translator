let activeStream = null;
let activeTabId = null;
let audioContext = null;
let mediaSource = null;
let processorNode = null;
let pcmChunks = [];
let pcmSampleCount = 0;
let flushIntervalId = null;
let isProcessingChunk = false;
let chunkDurationMs = 3000;
let nextAllowedWhisperAt = 0;
const MIN_CHUNK_DURATION_MS = 3000;
const MAX_CHUNK_DURATION_MS = 6000;

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  console.log("📦 Offscreen 收到指令:", request.action);
  if (request.action === "begin_capture") {
    startCapture(request.streamId, request.tabId).then(() => {
      sendResponse({ ok: true });
    }).catch((error) => {
      sendResponse({ ok: false, error: error.message || "启动失败" });
    });
    return true;
  }

  if (request.action === "stop_capture_offscreen") {
    stopCapture().then(() => {
      sendResponse({ ok: true });
    }).catch((error) => {
      sendResponse({ ok: false, error: error.message || "停止失败" });
    });
    return true;
  }
});

async function startCapture(streamId, tabId) {
  if (!streamId) {
    throw new Error("缺失 streamId");
  }

  await stopCapture();
  activeTabId = tabId || null;

  try {
    activeStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: "tab",
          chromeMediaSourceId: streamId
        }
      },
      video: false
    });

    if (!activeStream) {
      throw new Error("截取失败：stream 为空");
    }

    console.log("✅ [Offscreen] 成功截取音频流！");
    const audio = new Audio();
    audio.srcObject = activeStream;
    await audio.play().catch((e) => {
      console.warn("⚠️ [Offscreen] 音频播放失败（可能为静音策略限制）:", e.message);
    });

    pcmChunks = [];
    pcmSampleCount = 0;
    chunkDurationMs = MIN_CHUNK_DURATION_MS;
    nextAllowedWhisperAt = 0;
    audioContext = new AudioContext({ sampleRate: 16000 });
    mediaSource = audioContext.createMediaStreamSource(activeStream);
    processorNode = audioContext.createScriptProcessor(4096, 1, 1);

    processorNode.onaudioprocess = (event) => {
      const inputData = event.inputBuffer.getChannelData(0);
      pcmChunks.push(new Float32Array(inputData));
      pcmSampleCount += inputData.length;
    };

    mediaSource.connect(processorNode);
    processorNode.connect(audioContext.destination);
    scheduleFlushLoop();
  } catch (e) {
    console.error("❌ [Offscreen] 启动崩溃:", e);
    throw e;
  }
}

async function stopCapture() {
  const streamToStop = activeStream;
  const contextToClose = audioContext;
  const sourceToDisconnect = mediaSource;
  const processorToDisconnect = processorNode;
  const intervalToClear = flushIntervalId;

  activeStream = null;
  activeTabId = null;
  audioContext = null;
  mediaSource = null;
  processorNode = null;
  flushIntervalId = null;
  pcmChunks = [];
  pcmSampleCount = 0;
  chunkDurationMs = MIN_CHUNK_DURATION_MS;
  nextAllowedWhisperAt = 0;

  if (intervalToClear) {
    clearInterval(intervalToClear);
  }

  if (streamToStop) {
    streamToStop.getTracks().forEach((track) => track.stop());
  }

  if (processorToDisconnect) {
    processorToDisconnect.disconnect();
  }

  if (sourceToDisconnect) {
    sourceToDisconnect.disconnect();
  }

  if (contextToClose) {
    await contextToClose.close().catch((e) => {
      console.warn("⚠️ [Offscreen] AudioContext 关闭失败:", e.message);
    });
  }

  await delay(1200);
}

async function flushPcmChunk() {
  if (isProcessingChunk || pcmSampleCount === 0) {
    return;
  }

  if (Date.now() < nextAllowedWhisperAt) {
    return;
  }

  isProcessingChunk = true;
  const mergedSamples = mergePcmChunks(pcmChunks, pcmSampleCount);
  const sampleRate = audioContext?.sampleRate || 16000;
  pcmChunks = [];
  pcmSampleCount = 0;

  try {
    const wavBlob = pcmSamplesToWavBlob(mergedSamples, sampleRate);
    console.log(`💾 [Offscreen] 捕获片段: ${wavBlob.size} bytes`);
    await processAudioInOffscreen(wavBlob);
  } finally {
    isProcessingChunk = false;
  }
}

async function processAudioInOffscreen(wavBlob) {
  const configResponse = await chrome.runtime.sendMessage({ action: "get_groq_config" });
  const groq_config = configResponse?.groq_config;
  const apiKey = sanitizeApiKey(groq_config?.apiKey);

  if (!configResponse?.ok) {
    throw new Error(configResponse?.error || "无法读取 Groq 配置");
  }

  if (!isValidGroqApiKey(apiKey)) {
    throw new Error("Groq API Key 无效或缺失，请在弹出窗口中重新配置");
  }

  try {
    console.log("📡 [Offscreen] 正在请求 Groq Whisper...");
    const formData = new FormData();
    formData.append("file", wavBlob, "audio.wav");
    formData.append("model", "whisper-large-v3");
    formData.append("language", groq_config.srcLang);
    formData.append("response_format", "json");

    const sttRes = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST",
      headers: { "Authorization": `Bearer ${apiKey}` },
      body: formData
    });

    if (!sttRes.ok) {
      const errText = await sttRes.text();
      if (sttRes.status === 429) {
        handleWhisperRateLimit(errText);
      }
      throw new Error(`Whisper API 报错 ${sttRes.status}: ${errText}`);
    }

    relaxWhisperRateLimit();

    const sttData = await sttRes.json();
    const text = sttData.text;
    console.log("📝 [Offscreen] 识别到:", text);

    if (!text || text.trim().length < 2) return;

    console.log("🌍 [Offscreen] 正在请求 Llama 3 翻译...");
    const transRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: "llama-3.3-70b-versatile",
        messages: [
          { role: "system", content: `You are a professional real-time translator. Translate from ${groq_config.srcLang} to ${groq_config.tarLang}. Only return translation.` },
          { role: "user", content: text }
        ],
        temperature: 0.3
      })
    });

    if (!transRes.ok) {
      const errText = await transRes.text();
      throw new Error(`Translation API 报错 ${transRes.status}: ${errText}`);
    }

    const transData = await transRes.json();
    const translation = transData.choices?.[0]?.message?.content?.trim();
    console.log("✅ [Offscreen] 翻译完成:", translation);

    if (activeTabId && translation) {
      const pushResponse = await chrome.runtime.sendMessage({
        action: "push_caption",
        tabId: activeTabId,
        original: text,
        translated: translation
      });

      if (!pushResponse?.ok) {
        throw new Error(pushResponse?.error || "字幕推送失败");
      }
    }
  } catch (e) {
    console.error("❌ [Offscreen] 流程异常:", e.message);
    if (activeTabId) {
      chrome.runtime.sendMessage({
        action: "push_caption",
        tabId: activeTabId,
        original: "⚠️ 处理出错",
        translated: e.message || "未知错误"
      }).catch(() => {});
    }
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function scheduleFlushLoop() {
  if (flushIntervalId) {
    clearInterval(flushIntervalId);
  }

  flushIntervalId = setInterval(() => {
    flushPcmChunk().catch((error) => {
      console.error("❌ [Offscreen] PCM 片段处理失败:", error.message);
    });
  }, chunkDurationMs);
}

function handleWhisperRateLimit(errorText) {
  const retryAfterMs = extractRetryAfterMs(errorText);
  nextAllowedWhisperAt = Date.now() + retryAfterMs;
  chunkDurationMs = Math.min(MAX_CHUNK_DURATION_MS, chunkDurationMs + 1000);
  scheduleFlushLoop();
  console.warn(`⏳ [Offscreen] Whisper 触发限流，${Math.ceil(retryAfterMs / 1000)} 秒后重试，分段调整为 ${chunkDurationMs}ms`);
}

function relaxWhisperRateLimit() {
  nextAllowedWhisperAt = 0;
  if (chunkDurationMs !== MIN_CHUNK_DURATION_MS) {
    chunkDurationMs = MIN_CHUNK_DURATION_MS;
    scheduleFlushLoop();
  }
}

function extractRetryAfterMs(errorText) {
  const secondsMatch = String(errorText || "").match(/try again in\s+(\d+)s/i);
  if (!secondsMatch) {
    return 5000;
  }

  return Number(secondsMatch[1]) * 1000;
}

function mergePcmChunks(chunks, totalLength) {
  const merged = new Float32Array(totalLength);
  let offset = 0;

  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  return merged;
}

function pcmSamplesToWavBlob(samples, sampleRate) {
  const numberOfChannels = 1;
  const format = 1;
  const bitDepth = 16;
  const sampleCount = samples.length;
  const blockAlign = numberOfChannels * bitDepth / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = sampleCount * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, format, true);
  view.setUint16(22, numberOfChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let index = 0; index < sampleCount; index += 1) {
    const sample = samples[index];
    const clamped = Math.max(-1, Math.min(1, sample));
    const int16 = clamped < 0 ? clamped * 0x8000 : clamped * 0x7FFF;
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return new Blob([buffer], { type: "audio/wav" });
}

function writeAscii(view, offset, text) {
  for (let index = 0; index < text.length; index += 1) {
    view.setUint8(offset + index, text.charCodeAt(index));
  }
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
