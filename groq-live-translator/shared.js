function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
