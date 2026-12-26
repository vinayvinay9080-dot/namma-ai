"use strict";
/* NAMMA AI - Kannada / English / Kanglish voice assistant. Built by Vinay.
   The Gemini API key never lives in this file or in localStorage.
   It is stored by the native Android side, on the phone only. */

const $ = (id) => document.getElementById(id);
const native = window.NammaNative || null;

const DEFAULT_SETTINGS = {
  gender: "female",        // female | male
  lang: "auto",            // auto | kn | en
  length: "short",         // short | detailed
  rate: 1.0,
  theme: "dark",
  speakReplies: true,
  voiceEngine: "natural",  // natural (Gemini TTS) | phone
  callSpeaker: false       // false = earpiece, true = loudspeaker
};

let settings = loadJson("namma_settings", DEFAULT_SETTINGS);
let history = loadJson("namma_history", []);   // [{role:"user"|"model", text}]
let state = "idle";                            // idle | listening | thinking | speaking
let lastInputWasVoice = false;
let voiceInfo = null;
let fallbackNoteShown = false;

// Phone-call mode state.
let callActive = false;
let callMuted = false;
let callStartedAt = 0;
let callTimerId = null;
let relistenTimerId = null;

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return JSON.parse(JSON.stringify(fallback));
    const parsed = JSON.parse(raw);
    if (Array.isArray(fallback)) return Array.isArray(parsed) ? parsed : [];
    return Object.assign({}, fallback, parsed);
  } catch (e) {
    return JSON.parse(JSON.stringify(fallback));
  }
}
function saveSettings() { localStorage.setItem("namma_settings", JSON.stringify(settings)); }
function saveHistory() {
  if (history.length > 120) history = history.slice(-120);
  localStorage.setItem("namma_history", JSON.stringify(history));
}

/* ------------------------------------------------------------ UI state */

function setState(next, statusText) {
  state = next;
  document.body.classList.remove("state-listening", "state-thinking", "state-speaking");
  if (next !== "idle") document.body.classList.add("state-" + next);
  const labels = {
    idle: "Tap the mic and talk",
    listening: "Listening... speak now",
    thinking: "Thinking...",
    speaking: "Speaking... tap mic to interrupt"
  };
  $("statusText").textContent = statusText || labels[next] || labels.idle;
  $("stopSpeakBtn").classList.toggle("hidden", next !== "speaking");
  if (next !== "listening") $("partialText").textContent = "";
  if (callActive) {
    const callLabels = {
      idle: callMuted ? "Muted" : "Connected",
      listening: "Listening... speak now",
      thinking: "Thinking...",
      speaking: "NAMMA AI is speaking"
    };
    $("callStatus").textContent = statusText || callLabels[next] || callLabels.idle;
    if (next !== "listening") $("callPartial").textContent = "";
  }
}

let toastTimer = null;
function toast(message) {
  const t = $("toast");
  t.textContent = message;
  t.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), 2600);
}

function scrollChat() {
  const chat = $("chat");
  requestAnimationFrame(() => { chat.scrollTop = chat.scrollHeight; });
}

/* --------------------------------------------------------------- chat */

const COPY_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';
const SPEAK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>';

function addBubble(role, text, isError) {
  const chat = $("chat");
  const welcome = chat.querySelector(".welcome");
  if (welcome) welcome.remove();
  const row = document.createElement("div");
  row.className = "bubble-row " + role + (isError ? " error" : "");
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  const body = document.createElement("div");
  body.textContent = text;
  bubble.appendChild(body);
  if (role === "model") {
    const actions = document.createElement("div");
    actions.className = "bubble-actions";
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "mini-btn";
    copyBtn.innerHTML = COPY_SVG + "<span>Copy</span>";
    copyBtn.addEventListener("click", () => {
      if (native && native.copyText) native.copyText(text);
      else if (navigator.clipboard) navigator.clipboard.writeText(text);
      toast("Copied");
    });
    const speakBtn = document.createElement("button");
    speakBtn.type = "button";
    speakBtn.className = "mini-btn";
    speakBtn.innerHTML = SPEAK_SVG + "<span>Listen</span>";
    speakBtn.addEventListener("click", () => speakText(text));
    actions.appendChild(copyBtn);
    actions.appendChild(speakBtn);
    bubble.appendChild(actions);
  }
  row.appendChild(bubble);
  chat.appendChild(row);
  scrollChat();
  return row;
}

let typingRow = null;
function showTyping() {
  hideTyping();
  const chat = $("chat");
  const welcome = chat.querySelector(".welcome");
  if (welcome) welcome.remove();
  typingRow = document.createElement("div");
  typingRow.className = "bubble-row model";
  typingRow.innerHTML = '<div class="bubble"><span class="typing"><i></i><i></i><i></i></span></div>';
  chat.appendChild(typingRow);
  scrollChat();
}
function hideTyping() {
  if (typingRow) { typingRow.remove(); typingRow = null; }
}

function renderWelcome() {
  const chat = $("chat");
  chat.innerHTML = "";
  const w = document.createElement("div");
  w.className = "welcome";
  w.innerHTML =
    "<h2>Namaskara! I am NAMMA AI</h2>" +
    "<p>Talk or type in Kannada, English or Kanglish.<br>" +
    "Try: &ldquo;Ivattu weather hegide?&rdquo; or &ldquo;Machine learning andre enu?&rdquo;</p>";
  const row = document.createElement("div");
  row.className = "suggest-row";
  ["Ivattu weather hegide?", "Machine learning andre enu?", "Tell me a Kannada joke", "Explain photosynthesis simply"]
    .forEach((s) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "suggest";
      b.textContent = s;
      b.addEventListener("click", () => { lastInputWasVoice = false; handleUserText(s); });
      row.appendChild(b);
    });
  w.appendChild(row);
  chat.appendChild(w);
}

function renderHistory() {
  if (!history.length) { renderWelcome(); return; }
  $("chat").innerHTML = "";
  history.forEach((m) => addBubble(m.role, m.text, false));
}

/* -------------------------------------------------------------- speech */

const KANGLISH_WORDS = /\b(namaskara|naanu|neenu|nimma|nanna|ivattu|hegide|hegiddira|chennagide|chennagiddini|beku|illa|ide|idu|adu|enu|yaake|yavaga|elli|swalpa|tumbaa|tumaba|sari|houdu|alla|mathadu|mathadthini|heli|helthini|kodi|kodthini|madu|madide|madona|kelasa|oota|aaytu|aaytha|gotilla|gottu|nodi|banni|hogi|barthini|agide|agilla|andre|andare|maga|appa|amma|anna|akka|guru|super|sakkath|chenna)\b/i;

/** Which language code the natural voice should use for this text. */
function detectSpeechLang(text, langSetting) {
  if (langSetting === "kn") return "kn-IN";
  if (langSetting === "en") return "en-IN";
  const t = String(text || "");
  if (/[\u0C80-\u0CFF]/.test(t)) return "kn-IN";      // Kannada script
  if (KANGLISH_WORDS.test(t)) return "kn-IN";          // Kanglish (Latin letters)
  return "en-IN";
}

function speakText(text, genderOverride) {
  if (!native || !native.speak) return;
  const clean = String(text || "")
    .replace(/[*_#`>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return;
  native.speak(clean, genderOverride || settings.gender, settings.rate,
    settings.voiceEngine, detectSpeechLang(clean, settings.lang));
}

function stopSpeaking() {
  if (native && native.stopSpeaking) native.stopSpeaking();
  if (state === "speaking") setState("idle");
}

function startListening() {
  if (!native || !native.startListening) {
    toast("Voice input works inside the NAMMA AI app");
    return;
  }
  stopSpeaking();
  setState("listening");
  native.startListening(settings.lang);
}

$("micBtn").addEventListener("click", () => {
  if (callActive) return;
  if (state === "listening") {
    if (native && native.stopListening) native.stopListening();
    setState("idle");
  } else {
    // Also interrupts the assistant while it is speaking.
    startListening();
  }
});
$("stopSpeakBtn").addEventListener("click", stopSpeaking);

/* ------------------------------------------------------ local commands */

function normalize(text) {
  return String(text || "").toLowerCase().replace(/[?!.,]/g, " ").replace(/\s+/g, " ").trim();
}

function confirmCommand(reply) {
  history.push({ role: "model", text: reply });
  saveHistory();
  addBubble("model", reply, false);
  setState("idle");
  if (settings.speakReplies || callActive) speakText(reply);
  else scheduleCallListen(400);
}

function isCallStartCommand(t) {
  return /\b(call madu|call maadu|call madi|phone call madu|phone call start|start call|call start|call alli mathadu|call alli maathadu)\b/.test(t);
}
function isCallEndCommand(t) {
  return /\b(end call|call end|call cut|cut madu|call nillisu|hang up|call mugisu)\b/.test(t);
}

/** Pure call-loop decision: what to do after an event. Used by callbacks. */
function callNextAction(event, ctx) {
  if (!ctx.active) return "none";
  if (event === "speaking-done" || event === "reply-no-voice") {
    return ctx.muted ? "none" : "listen";
  }
  if (event === "speech-error") {
    if (ctx.code === "permission" || ctx.code === "unavailable") return "end";
    return ctx.muted ? "none" : "relisten";
  }
  if (event === "unmute") return ctx.busy ? "none" : "listen";
  return "none";
}

function formatCallTime(totalSeconds) {
  const m = Math.floor(totalSeconds / 60);
  const sec = totalSeconds % 60;
  return String(m).padStart(2, "0") + ":" + String(sec).padStart(2, "0");
}

/** Returns true when the text was a local command (no API call needed). */
function tryLocalCommand(rawText) {
  const t = normalize(rawText);
  const has = (re) => re.test(t);

  if (isCallEndCommand(t)) {
    if (callActive) { endCall("voice"); return true; }
    confirmCommand("Call start aagilla. Call button press madi.");
    return true;
  }
  if (isCallStartCommand(t)) {
    if (!callActive) startCall();
    return true;
  }

  if (has(/^(stop|stop madu|nillisu|saku|quiet)$/) || has(/\bstop (speaking|talking|madu)\b/)) {
    stopSpeaking();
    confirmCommand("Sari, stopped.");
    return true;
  }
  if (has(/\bfemale voice\b/) && has(/\b(mathadu|change|switch|beku|use|alli|ge|select|set|madri|madu)\b/)
      || has(/^(female voice|hudugi voice)$/)) {
    setGender("female");
    confirmCommand("Sari, female voice alli mathadthini.");
    return true;
  }
  if (has(/\bmale voice\b/) && has(/\b(mathadu|change|switch|beku|use|alli|ge|select|set|madri|madu)\b/)
      || has(/^(male voice|huduga voice)$/)) {
    setGender("male");
    confirmCommand("Sari, male voice ge change madide.");
    return true;
  }
  if (has(/\bkannada (dalli|alli|mode)\b/) || has(/\bspeak in kannada\b/) || has(/\bkannada dalli (mathadu|heli)\b/)) {
    setLang("kn");
    confirmCommand("ಸರಿ, ಇನ್ನು ಮುಂದೆ ಕನ್ನಡದಲ್ಲಿ ಮಾತಾಡುತ್ತೇನೆ.");
    return true;
  }
  if (has(/\benglish (dalli|alli|mode)\b/) || has(/\bspeak in english\b/)) {
    setLang("en");
    confirmCommand("Okay, I will speak in English now.");
    return true;
  }
  if (has(/\bshort answer\b/) || has(/\bshort agi\b/) || has(/\bswalpa short\b/)) {
    setLength("short");
    confirmCommand("Sari, short answer kodthini.");
    return true;
  }
  if (has(/\bexplain in detail\b/) || has(/\bdetail agi\b/) || has(/\bvistara\b/) || has(/\bdetailed answer\b/)) {
    setLength("detailed");
    confirmCommand("Okay, I will explain in detail from now.");
    return true;
  }
  if (has(/\bclear (chat|history)\b/) || has(/\bchat clear\b/) || has(/\bella delete\b/)) {
    history = [];
    saveHistory();
    renderWelcome();
    confirmCommand("Chat clear madide. Hosa chat start madona.");
    return true;
  }
  return false;
}

/* -------------------------------------------------------------- Gemini */

function systemInstruction() {
  let langRule;
  if (settings.lang === "kn") {
    langRule = "The user selected Kannada mode. Reply in Kannada script (ಕನ್ನಡ), simple and natural.";
  } else if (settings.lang === "en") {
    langRule = "The user selected English mode. Reply in simple Indian English.";
  } else {
    langRule = "Detect the user's language automatically and reply in the same language and style: " +
      "if the user writes in Kannada script, reply in Kannada script; " +
      "if the user writes Kanglish (Kannada mixed with English in Latin letters, e.g. 'Ivattu weather hegide?'), reply in Kanglish using Latin letters only; " +
      "if the user writes English, reply in simple Indian English. " +
      "If the user asks to explain in a specific language, follow that request.";
  }
  const lengthRule = settings.length === "detailed"
    ? "Give detailed, well-structured explanations with examples when helpful."
    : "Keep replies short, friendly and natural (about 2-5 sentences) unless the user asks for detail. " +
      "For study questions, give the clear answer first, then a tiny explanation.";
  return "You are NAMMA AI, a friendly, intelligent personal voice assistant built by Vinay. " +
    "You understand Kannada, English and Kanglish (Kannada + English mixed). " +
    langRule + " " + lengthRule + " " +
    "Explain complicated topics simply, like a good teacher. Help with education, coding, technology, " +
    "science, maths, history, geography and everyday problems. Understand follow-up questions from the conversation. " +
    "If a question is incomplete, use the context instead of asking again. " +
    "If you do not know something, or it needs live information you cannot check (like today's exact weather or news), say so honestly and give the best helpful guidance. Never make up facts. " +
    "Avoid long introductions. Do not use markdown tables or heavy formatting, because replies are read aloud by text-to-speech. " +
    "Use plain sentences, and short numbered points only when they truly help.";
}

function buildPayload() {
  const turns = history.slice(-12).map((m) => ({
    role: m.role === "model" ? "model" : "user",
    parts: [{ text: m.text }]
  }));
  return JSON.stringify({
    systemInstruction: { parts: [{ text: systemInstruction() }] },
    contents: turns,
    generationConfig: {
      temperature: 0.7,
      maxOutputTokens: settings.length === "detailed" ? 2048 : 1024
    }
  });
}

const DEFAULT_MODEL = "gemini-flash-latest";
const RETIRED_MODELS = ["gemini-2.5-flash", "gemini-2.0-flash", "gemini-1.5-flash"];
function cleanModel(value) {
  let m = String(value || "").trim();
  if (m.startsWith("models/")) m = m.slice("models/".length).trim();
  if (!m || RETIRED_MODELS.includes(m.toLowerCase())) return DEFAULT_MODEL;
  return m;
}
function saveModelFromInput() {
  const model = cleanModel($("modelInput").value);
  $("modelInput").value = model;
  if (native && native.saveModel) native.saveModel(model);
}

function friendlyError(code, body) {
  if (code === 0) {
    return body === "timeout"
      ? "The reply took too long. Please check your internet and ask again."
      : "No internet connection. Connect to the internet and try again.";
  }
  if (code === 400 || code === 401 || code === 403) {
    return "Your Gemini API key was not accepted. Open Settings, check the key, and tap Test key.";
  }
  if (code === 404) {
    return "That AI model is not available for this key. NAMMA AI automatically tries current models, " +
      "so please update the app and ask again. If it still fails, create a new key in Google AI Studio.";
  }
  if (code === 429) {
    return "Free quota is used up for now. Please wait a little and try again.";
  }
  if (code >= 500) {
    return "Google's AI service is busy right now. Please try again in a moment.";
  }
  return "Something went wrong (code " + code + "). Please try again.";
}

function extractReply(body) {
  try {
    const data = JSON.parse(body);
    const cand = data.candidates && data.candidates[0];
    if (!cand) return "";
    if (cand.finishReason === "SAFETY") {
      return "Sorry, I cannot answer that one. Please ask in a different way.";
    }
    const parts = (cand.content && cand.content.parts) || [];
    return parts.map((p) => p.text || "").join("").trim();
  } catch (e) {
    return "";
  }
}

function handleUserText(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return;
  history.push({ role: "user", text: text });
  saveHistory();
  addBubble("user", text, false);

  if (tryLocalCommand(text)) return;

  if (!native || !native.hasApiKey || !native.hasApiKey()) {
    const msg = "First add your free Gemini API key in Settings (gear icon, top right). " +
      "Get it from Google AI Studio: aistudio.google.com, then Get API key. " +
      "Paste it in NAMMA AI Settings and tap Save key. Your key stays only on this phone.";
    addBubble("model", msg, true);
    updateSetupBanner();
    setState("idle");
    if (callActive) speakText("First add your Gemini API key in Settings. Call end madi, key add madi, matte call madi.");
    return;
  }

  setState("thinking");
  showTyping();
  native.askGemini(buildPayload());
}

/* ------------------------------------------------------------ composer */

const input = $("textInput");
function autoGrow() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 110) + "px";
}
input.addEventListener("input", autoGrow);
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendFromInput();
  }
});
function sendFromInput() {
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  autoGrow();
  lastInputWasVoice = false;
  handleUserText(text);
}
$("sendBtn").addEventListener("click", sendFromInput);

$("newChatBtn").addEventListener("click", () => {
  history = [];
  saveHistory();
  renderWelcome();
  setState("idle");
  toast("New chat started");
});

/* ------------------------------------------------------------ settings */

function setGender(gender) {
  settings.gender = gender;
  saveSettings();
  $("femaleCard").classList.toggle("selected", gender === "female");
  $("maleCard").classList.toggle("selected", gender === "male");
  $("voiceQuickBtn").textContent = gender === "female" ? "Female voice" : "Male voice";
}
function setLang(lang) {
  settings.lang = lang;
  saveSettings();
  document.querySelectorAll("#langSeg button").forEach((b) =>
    b.classList.toggle("active", b.dataset.lang === lang));
}
function setLength(len) {
  settings.length = len;
  saveSettings();
  document.querySelectorAll("#lenSeg button").forEach((b) =>
    b.classList.toggle("active", b.dataset.len === len));
}
function setVoiceEngine(engine) {
  settings.voiceEngine = engine === "phone" ? "phone" : "natural";
  saveSettings();
  document.querySelectorAll("#engineSeg button").forEach((b) =>
    b.classList.toggle("active", b.dataset.engine === settings.voiceEngine));
}
function setTheme(theme) {
  settings.theme = theme;
  saveSettings();
  document.body.classList.toggle("light", theme === "light");
  document.querySelectorAll("#themeSeg button").forEach((b) =>
    b.classList.toggle("active", b.dataset.theme === theme));
}

$("voiceQuickBtn").addEventListener("click", () => {
  const next = settings.gender === "female" ? "male" : "female";
  setGender(next);
  toast(next === "female" ? "Female voice selected" : "Male voice selected");
  if (settings.speakReplies) {
    speakText(next === "female" ? "Female voice select madide." : "Male voice select madide.");
  }
});
$("femaleSelect").addEventListener("click", () => { setGender("female"); toast("Female voice selected"); });
$("maleSelect").addEventListener("click", () => { setGender("male"); toast("Male voice selected"); });
$("femaleSample").addEventListener("click", () => {
  speakText("Namaskara! Naanu NAMMA AI, nimma Karnataka hudugi. Kannada, English, Kanglish, elladallu mathadthini. Heli, enu beku?", "female");
});
$("maleSample").addEventListener("click", () => {
  speakText("Namaskara! Naanu NAMMA AI. Nimma kelasa, nanna kelasa. Kelthiri, helthini.", "male");
});
document.querySelectorAll("#engineSeg button").forEach((b) =>
  b.addEventListener("click", () => {
    setVoiceEngine(b.dataset.engine);
    toast(b.dataset.engine === "natural"
      ? "Natural AI voice selected"
      : "Phone voice selected");
  }));

document.querySelectorAll("#langSeg button").forEach((b) =>
  b.addEventListener("click", () => setLang(b.dataset.lang)));
document.querySelectorAll("#lenSeg button").forEach((b) =>
  b.addEventListener("click", () => setLength(b.dataset.len)));
document.querySelectorAll("#themeSeg button").forEach((b) =>
  b.addEventListener("click", () => setTheme(b.dataset.theme)));

$("rateRange").addEventListener("input", (e) => {
  settings.rate = parseFloat(e.target.value);
  $("rateValue").textContent = settings.rate.toFixed(2) + "x";
  saveSettings();
});
$("speakToggle").addEventListener("change", (e) => {
  settings.speakReplies = e.target.checked;
  saveSettings();
  if (!settings.speakReplies) stopSpeaking();
});

function refreshKeyStatus() {
  const has = !!(native && native.hasApiKey && native.hasApiKey());
  const el = $("keyStatus");
  el.textContent = has ? "API key saved on this phone" : "No API key saved yet";
  el.className = "key-status " + (has ? "ok" : "missing");
  updateSetupBanner();
}
function updateSetupBanner() {
  const has = !!(native && native.hasApiKey && native.hasApiKey());
  $("setupBanner").classList.toggle("hidden", has);
}
function keyMessage(text, ok) {
  const el = $("keyMsg");
  el.textContent = text;
  el.className = "msg " + (ok ? "ok" : "bad");
}

$("saveKeyBtn").addEventListener("click", () => {
  const key = $("apiKeyInput").value.trim();
  if (!key) { keyMessage("Paste your Gemini API key first, then tap Save key.", false); return; }
  if (native && native.saveApiKey) native.saveApiKey(key);
  saveModelFromInput();
  $("apiKeyInput").value = "";
  refreshKeyStatus();
  keyMessage("Key saved on this phone. Now tap Test key to check it.", true);
});
$("removeKeyBtn").addEventListener("click", () => {
  if (native && native.removeApiKey) native.removeApiKey();
  $("apiKeyInput").value = "";
  refreshKeyStatus();
  keyMessage("API key removed from this phone.", true);
});
$("testKeyBtn").addEventListener("click", () => {
  const typed = $("apiKeyInput").value.trim();
  if (typed && native && native.saveApiKey) {
    native.saveApiKey(typed);
    $("apiKeyInput").value = "";
    refreshKeyStatus();
  }
  saveModelFromInput();
  keyMessage("Testing key...", true);
  if (native && native.testKey) native.testKey();
});
$("modelInput").addEventListener("change", () => {
  saveModelFromInput();
});

$("clearChatBtn").addEventListener("click", () => {
  history = [];
  saveHistory();
  renderWelcome();
  $("clearMsg").textContent = "Chat history cleared.";
  $("clearMsg").className = "msg ok";
});

function openSettings() {
  $("settings").classList.remove("hidden");
  refreshKeyStatus();
  if (native && native.getModel) $("modelInput").value = native.getModel();
  if (native && native.getVoiceInfo) updateVoiceNote(native.getVoiceInfo());
}
function closeSettings() { $("settings").classList.add("hidden"); }
$("settingsBtn").addEventListener("click", openSettings);
$("setupBtn").addEventListener("click", openSettings);
$("settingsBack").addEventListener("click", closeSettings);

function updateVoiceNote(json) {
  try {
    voiceInfo = JSON.parse(json);
  } catch (e) { return; }
  const note = $("voiceNote");
  if (!voiceInfo.ttsReady) {
    note.textContent = "Phone text-to-speech is still starting. Open Settings again in a few seconds to see voice details.";
    return;
  }
  const kn = voiceInfo.kn || {};
  const en = voiceInfo.en || {};
  let text = settings.voiceEngine === "natural"
    ? "Natural AI voice uses your Gemini key + internet. Phone-voice fallback on this phone: "
    : "Voices come from this phone's text-to-speech. ";
  if (kn.count > 0 && !kn.sameVoice) {
    text += "Kannada: different female and male voices found on this phone. ";
  } else if (kn.count > 0 && kn.sameVoice) {
    text += "Kannada: this phone has only one Kannada voice, so female and male will sound the same in Kannada. " +
      "You can install more voices in phone Settings > Text-to-speech. ";
  } else {
    text += "Kannada voice is not installed on this phone yet. Install it in phone Settings > " +
      "General management / Accessibility > Text-to-speech, then reopen NAMMA AI. ";
  }
  if (en.count > 0 && !en.sameVoice) {
    text += "English/Kanglish: different female and male voices found.";
  } else if (en.count > 0) {
    text += "English/Kanglish: this phone has one English voice for both selections.";
  }
  note.textContent = text;
}


/* -------------------------------------------------------- call mode */

function scheduleCallListen(delayMs) {
  if (!callActive || callMuted) return;
  clearTimeout(relistenTimerId);
  relistenTimerId = setTimeout(() => {
    if (!callActive || callMuted) return;
    if (state === "speaking" || state === "thinking" || state === "listening") return;
    startListening();
  }, delayMs || 400);
}

function updateCallButtons() {
  $("callMuteBtn").classList.toggle("active", callMuted);
  $("callMuteLabel").textContent = callMuted ? "Unmute" : "Mute";
  $("callSpeakerBtn").classList.toggle("active", !!settings.callSpeaker);
  $("callSpeakerLabel").textContent = settings.callSpeaker ? "Loudspeaker" : "Earpiece";
}

function startCall() {
  if (callActive) return;
  if (!native || !native.startCall) {
    toast("Call mode works inside the NAMMA AI app");
    return;
  }
  if (!native.hasApiKey || !native.hasApiKey()) {
    toast("First add your Gemini API key in Settings");
    openSettings();
    return;
  }
  closeSettings();
  stopSpeaking();
  callActive = true;
  callMuted = false;
  callStartedAt = Date.now();
  let proximity = true;
  try {
    const info = JSON.parse(native.startCall(!!settings.callSpeaker) || "{}");
    proximity = info.proximity !== false;
  } catch (e) { /* older bridge: assume proximity works */ }
  $("callNote").textContent = proximity
    ? "Hold the phone to your ear. Screen will turn off, like a real call. Move it away to see the screen again."
    : "This phone does not support proximity screen-off, so the screen may stay on during the call.";
  $("callScreen").classList.remove("hidden");
  $("callTimer").textContent = "00:00";
  updateCallButtons();
  clearInterval(callTimerId);
  callTimerId = setInterval(() => {
    $("callTimer").textContent =
      formatCallTime(Math.floor((Date.now() - callStartedAt) / 1000));
  }, 500);
  setState("thinking", "Connecting...");
  const greeting = settings.gender === "male"
    ? "Namaskara Vinay, naanu NAMMA AI. Heli, enu beku?"
    : "Namaskara Vinay, naanu NAMMA AI, nimma Karnataka hudugi. Heli, enu beku?";
  history.push({ role: "model", text: greeting });
  saveHistory();
  addBubble("model", greeting, false);
  // Speaking-state callback starts the listen loop when greeting finishes.
  speakText(greeting);
}

function endCall(reason) {
  if (!callActive) return;
  const seconds = Math.floor((Date.now() - callStartedAt) / 1000);
  callActive = false;
  callMuted = false;
  clearInterval(callTimerId);
  clearTimeout(relistenTimerId);
  if (native && native.endCall) native.endCall();
  if (native && native.stopListening) native.stopListening();
  stopSpeaking();
  $("callScreen").classList.add("hidden");
  setState("idle");
  addBubble("model", "Call ended. Duration " + formatCallTime(seconds) + ".", false);
  toast("Call ended");
}

$("callBtn").addEventListener("click", startCall);
$("callEndBtn").addEventListener("click", () => endCall("button"));
$("callMuteBtn").addEventListener("click", () => {
  callMuted = !callMuted;
  updateCallButtons();
  if (callMuted) {
    clearTimeout(relistenTimerId);
    if (native && native.stopListening) native.stopListening();
    if (state === "listening") setState("idle", "Muted");
    else $("callStatus").textContent = "Muted";
  } else {
    $("callStatus").textContent = "Connected";
    const action = callNextAction("unmute", {
      active: callActive,
      busy: state === "speaking" || state === "thinking" || state === "listening"
    });
    if (action === "listen") scheduleCallListen(250);
  }
});
$("callSpeakerBtn").addEventListener("click", () => {
  settings.callSpeaker = !settings.callSpeaker;
  saveSettings();
  updateCallButtons();
  if (native && native.setCallSpeaker) native.setCallSpeaker(!!settings.callSpeaker);
  toast(settings.callSpeaker ? "Loudspeaker on" : "Earpiece on");
});

/* ------------------------------------------------- native callbacks */

window.__namma = {
  onBack: function () {
    if (callActive) { endCall("back"); return true; }
    if (!$("settings").classList.contains("hidden")) { closeSettings(); return true; }
    return false;
  },
  onListeningState: function (isListening) {
    if (isListening) setState("listening");
    else if (state === "listening") setState("thinking", "Thinking...");
  },
  onSpeechPartial: function (text) {
    $("partialText").textContent = text || "";
    if (callActive) $("callPartial").textContent = text || "";
  },
  onSpeechLevel: function (rms) {
    const bars = document.querySelectorAll("#wave span");
    const level = Math.max(0, Math.min(1, (rms + 2) / 12));
    bars.forEach((bar, i) => {
      const wave = 0.45 + 0.55 * Math.abs(Math.sin(i * 1.3));
      bar.style.height = (6 + level * 20 * wave) + "px";
    });
  },
  onSpeechFinal: function (text) {
    lastInputWasVoice = true;
    setState("idle");
    handleUserText(text);
  },
  onSpeechError: function (code, message) {
    if (callActive) {
      const action = callNextAction("speech-error", {
        active: true, muted: callMuted, code: code
      });
      if (action === "end") {
        endCall("error");
        addBubble("model", message, true);
        return;
      }
      // No-speech / recognizer hiccup in a call: brief pause, listen again.
      setState("idle", callMuted ? "Muted" : "I did not hear that. Listening again...");
      if (action === "relisten") scheduleCallListen(900);
      return;
    }
    setState("idle");
    addBubble("model", message, true);
  },
  onSpeakingState: function (isSpeaking) {
    if (isSpeaking) { setState("speaking"); return; }
    if (state === "speaking" || state === "thinking") setState("idle");
    // Call loop: reply finished -> listen again automatically.
    const action = callNextAction("speaking-done", {
      active: callActive, muted: callMuted
    });
    if (action === "listen") scheduleCallListen(350);
  },
  onVoiceFallback: function (message) {
    if (fallbackNoteShown) return;
    fallbackNoteShown = true;
    const bar = $("voiceStatusBar");
    bar.textContent = message;
    bar.classList.remove("hidden");
    setTimeout(() => bar.classList.add("hidden"), 6000);
  },
  onTtsError: function (message) {
    toast(message);
  },
  onTtsReady: function (json) {
    updateVoiceNote(json);
  },
  onTestResult: function (ok, message) {
    keyMessage(message, ok);
    refreshKeyStatus();
  },
  onGeminiResult: function (ok, body, code) {
    hideTyping();
    if (!ok) {
      const msg = friendlyError(code, body);
      addBubble("model", msg, true);
      setState("idle");
      if (code === 400 || code === 401 || code === 403) updateSetupBanner();
      if (callActive) speakText(msg);
      return;
    }
    const reply = extractReply(body);
    if (!reply) {
      const emptyMsg = "I got an empty reply. Please ask once more.";
      addBubble("model", emptyMsg, true);
      setState("idle");
      if (callActive) speakText(emptyMsg);
      return;
    }
    history.push({ role: "model", text: reply });
    saveHistory();
    addBubble("model", reply, false);
    setState("idle");
    if (callActive || settings.speakReplies) {
      speakText(reply);
    } else {
      scheduleCallListen(400);
    }
  }
};

/* ---------------------------------------------------------------- init */

setGender(settings.gender);
setVoiceEngine(settings.voiceEngine);
setLang(settings.lang);
setLength(settings.length);
setTheme(settings.theme);
$("rateRange").value = settings.rate;
$("rateValue").textContent = Number(settings.rate).toFixed(2) + "x";
$("speakToggle").checked = !!settings.speakReplies;
if (native && native.getModel) $("modelInput").value = native.getModel();
renderHistory();
refreshKeyStatus();
setState("idle");
if (native && native.getVoiceInfo) updateVoiceNote(native.getVoiceInfo());
