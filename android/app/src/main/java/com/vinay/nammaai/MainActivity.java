package com.vinay.nammaai;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.NetworkInfo;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * NAMMA AI - Smart Kannada / English / Kanglish voice assistant.
 * Built by Vinay.
 *
 * Native side responsibilities (kept out of JavaScript for safety):
 *  - Gemini HTTPS calls. The API key is entered by the user inside the app,
 *    stored only in this app's private SharedPreferences on the phone,
 *    sent only to Google's Gemini API over HTTPS, and never logged.
 *  - Microphone speech recognition (Android SpeechRecognizer).
 *  - Text-to-speech with genuinely different installed female/male voices
 *    when the phone provides them.
 */
public class MainActivity extends Activity {

    private static final String PREFS = "namma_ai_private";
    private static final String KEY_API = "gemini_api_key";
    private static final String KEY_MODEL = "gemini_model";
    private static final String DEFAULT_MODEL = "gemini-flash-latest";
    private static final String[] FALLBACK_MODELS = {
            "gemini-flash-latest", "gemini-3.5-flash-lite", "gemini-4-hydrogen",
            "gemini-3.8-flash", "gemini-3.1-flash-lite"
    };
    // Retired models from v1.0: a stored value matching one of these is
    // migrated to DEFAULT_MODEL automatically, so updating the app is enough.
    private static final String[] RETIRED_MODELS = {
            "gemini-2.5-flash", "gemini-2.0-flash", "gemini-1.5-flash"
    };
    private static final int REQ_MIC = 2001;

    private WebView webView;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    private SpeechRecognizer recognizer;
    private boolean listening = false;
    private String pendingLangMode = "auto";

    private TextToSpeech tts;
    private boolean ttsReady = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        webView = new WebView(this);
        setContentView(webView);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportZoom(false);
        webView.setWebViewClient(new WebViewClient());
        webView.addJavascriptInterface(new Bridge(), "NammaNative");
        initTts();
        webView.loadUrl("file:///android_asset/index.html");
    }

    @Override
    public void onBackPressed() {
        // Let the web UI close Settings first if it is open.
        webView.evaluateJavascript(
                "(window.__namma && window.__namma.onBack && window.__namma.onBack()) ? 'handled' : 'exit'",
                value -> {
                    if (value == null || !value.contains("handled")) {
                        finish();
                    }
                });
    }

    @Override
    protected void onDestroy() {
        if (recognizer != null) {
            try { recognizer.destroy(); } catch (Exception ignored) { }
            recognizer = null;
        }
        if (tts != null) {
            try { tts.stop(); tts.shutdown(); } catch (Exception ignored) { }
            tts = null;
        }
        io.shutdownNow();
        super.onDestroy();
    }

    // ------------------------------------------------------------------ JS

    private void js(String script) {
        mainHandler.post(() -> {
            if (webView != null) webView.evaluateJavascript(script, null);
        });
    }

    private static String q(String value) {
        return JSONObject.quote(value == null ? "" : value);
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private boolean hasNetwork() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return true;
            NetworkInfo ni = cm.getActiveNetworkInfo();
            return ni != null && ni.isConnected();
        } catch (Exception e) {
            return true;
        }
    }

    // ----------------------------------------------------------------- TTS

    private void initTts() {
        tts = new TextToSpeech(this, status -> {
            ttsReady = (status == TextToSpeech.SUCCESS);
            if (ttsReady) {
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String id) {
                        js("window.__namma && window.__namma.onSpeakingState(true)");
                    }
                    @Override public void onDone(String id) {
                        js("window.__namma && window.__namma.onSpeakingState(false)");
                    }
                    @Override public void onError(String id) {
                        js("window.__namma && window.__namma.onSpeakingState(false)");
                    }
                    @Override public void onStop(String id, boolean interrupted) {
                        js("window.__namma && window.__namma.onSpeakingState(false)");
                    }
                });
            }
            js("window.__namma && window.__namma.onTtsReady(" + q(voiceInfoJson()) + ")");
        });
    }

    /** Installed voices for a language, best locale first. */
    private List<Voice> voicesFor(String lang) {
        List<Voice> out = new ArrayList<>();
        if (!ttsReady || tts == null) return out;
        try {
            Set<Voice> all = tts.getVoices();
            if (all == null) return out;
            for (Voice v : all) {
                if (v == null || v.getLocale() == null) continue;
                if (lang.equals(v.getLocale().getLanguage())) out.add(v);
            }
        } catch (Exception ignored) { }
        Collections.sort(out, new Comparator<Voice>() {
            @Override public int compare(Voice a, Voice b) {
                return score(b) - score(a);
            }
            private int score(Voice v) {
                int s = 0;
                String country = v.getLocale().getCountry();
                if ("IN".equalsIgnoreCase(country)) s += 40;
                String name = v.getName() == null ? "" : v.getName().toLowerCase(Locale.ROOT);
                if (name.contains("local")) s += 10;
                if (v.getQuality() >= Voice.QUALITY_HIGH) s += 5;
                if (v.isNetworkConnectionRequired()) s -= 8;
                return s;
            }
        });
        return out;
    }

    private static boolean nameHintsFemale(String name) {
        String n = name == null ? "" : name.toLowerCase(Locale.ROOT);
        return n.contains("female") || n.contains("woman") || n.contains("girl")
                || n.contains("-f-") || n.contains("_f_") || n.contains("fem");
    }

    private static boolean nameHintsMale(String name) {
        String n = name == null ? "" : name.toLowerCase(Locale.ROOT);
        if (n.contains("female")) return false;
        return n.contains("male") || n.contains("man") || n.contains("boy")
                || n.contains("-m-") || n.contains("_m_");
    }

    /**
     * Pick genuinely different installed voice objects for female and male.
     * Name hints win; otherwise the first two different voices are used.
     * Returns [female, male]; either may be null, and both may be the same
     * object only when the phone has a single voice for that language.
     */
    private Voice[] pickVoices(String lang) {
        List<Voice> candidates = voicesFor(lang);
        if (candidates.isEmpty()) return new Voice[]{null, null};
        Voice female = null;
        Voice male = null;
        for (Voice v : candidates) {
            if (female == null && nameHintsFemale(v.getName())) female = v;
            if (male == null && nameHintsMale(v.getName())) male = v;
        }
        if (female == null) female = candidates.get(0);
        if (male == null) {
            for (Voice v : candidates) {
                if (!v.getName().equals(female.getName())) { male = v; break; }
            }
            if (male == null) male = female;
        }
        if (male.getName().equals(female.getName()) && candidates.size() > 1
                && !nameHintsMale(male.getName()) && !nameHintsFemale(female.getName())) {
            for (Voice v : candidates) {
                if (!v.getName().equals(female.getName())) { male = v; break; }
            }
        }
        return new Voice[]{female, male};
    }

    private String voiceInfoJson() {
        try {
            JSONObject root = new JSONObject();
            root.put("ttsReady", ttsReady);
            for (String lang : new String[]{"kn", "en"}) {
                Voice[] pair = pickVoices(lang);
                JSONObject o = new JSONObject();
                o.put("count", voicesFor(lang).size());
                o.put("female", pair[0] == null ? "" : pair[0].getName());
                o.put("male", pair[1] == null ? "" : pair[1].getName());
                o.put("sameVoice", pair[0] != null && pair[1] != null
                        && pair[0].getName().equals(pair[1].getName()));
                root.put(lang, o);
            }
            return root.toString();
        } catch (Exception e) {
            return "{\"ttsReady\":false}";
        }
    }

    private void speakInternal(String text, String gender, float rate) {
        if (text == null || text.trim().isEmpty()) return;
        if (!ttsReady || tts == null) {
            js("window.__namma && window.__namma.onTtsError("
                    + q("Voice is not ready on this phone yet. Please try again in a few seconds.") + ")");
            return;
        }
        boolean kannadaScript = false;
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c >= '\u0C80' && c <= '\u0CFF') { kannadaScript = true; break; }
        }
        String lang = kannadaScript ? "kn" : "en";
        Voice[] pair = pickVoices(lang);
        Voice chosen = "male".equals(gender) ? pair[1] : pair[0];
        try {
            if (chosen != null) {
                tts.setVoice(chosen);
            } else {
                int r = tts.setLanguage(kannadaScript
                        ? new Locale("kn", "IN") : new Locale("en", "IN"));
                if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
                    tts.setLanguage(new Locale("en", "IN"));
                    if (kannadaScript) {
                        js("window.__namma && window.__namma.onTtsError("
                                + q("Kannada voice is not installed on this phone. "
                                + "Install it in Settings > Text-to-speech, or read the reply on screen.") + ")");
                    }
                }
            }
            tts.setSpeechRate(Math.max(0.5f, Math.min(1.8f, rate)));
            tts.setPitch(1.0f);
            Bundle params = new Bundle();
            params.putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, "namma");
            tts.speak(text, TextToSpeech.QUEUE_FLUSH, params, "namma");
        } catch (Exception e) {
            js("window.__namma && window.__namma.onSpeakingState(false)");
        }
    }

    // ------------------------------------------------------- Speech input

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_MIC) return;
        boolean granted = grantResults.length > 0
                && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        if (granted) {
            startListeningInternal(pendingLangMode);
        } else {
            js("window.__namma && window.__namma.onSpeechError('permission',"
                    + q("Microphone permission is off. Allow microphone for NAMMA AI in phone Settings > Apps > NAMMA AI > Permissions, then tap the mic again.") + ")");
        }
    }

    private void startListeningInternal(String langMode) {
        mainHandler.post(() -> {
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                    != PackageManager.PERMISSION_GRANTED) {
                pendingLangMode = langMode;
                requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
                return;
            }
            if (!SpeechRecognizer.isRecognitionAvailable(this)) {
                js("window.__namma && window.__namma.onSpeechError('unavailable',"
                        + q("Speech recognition is not available on this phone. You can type your question instead.") + ")");
                return;
            }
            if (tts != null) {
                try { tts.stop(); } catch (Exception ignored) { }
            }
            if (recognizer == null) {
                recognizer = SpeechRecognizer.createSpeechRecognizer(this);
                recognizer.setRecognitionListener(new RecognitionListener() {
                    @Override public void onReadyForSpeech(Bundle params) {
                        listening = true;
                        js("window.__namma && window.__namma.onListeningState(true)");
                    }
                    @Override public void onBeginningOfSpeech() { }
                    @Override public void onRmsChanged(float rmsdB) {
                        js("window.__namma && window.__namma.onSpeechLevel(" + rmsdB + ")");
                    }
                    @Override public void onBufferReceived(byte[] buffer) { }
                    @Override public void onEndOfSpeech() {
                        listening = false;
                        js("window.__namma && window.__namma.onListeningState(false)");
                    }
                    @Override public void onError(int error) {
                        listening = false;
                        String code;
                        String message;
                        switch (error) {
                            case SpeechRecognizer.ERROR_NO_MATCH:
                            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                                code = "nomatch";
                                message = "I could not hear that clearly. Please tap the mic and speak again, a little closer to the phone.";
                                break;
                            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                                code = "permission";
                                message = "Microphone permission is off. Allow microphone for NAMMA AI in phone Settings, then tap the mic again.";
                                break;
                            case SpeechRecognizer.ERROR_NETWORK:
                            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
                                code = "network";
                                message = "Voice recognition needs internet on this phone. Check your connection, or type your question.";
                                break;
                            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                                code = "busy";
                                message = "Mic is busy. Please wait a second and tap again.";
                                break;
                            default:
                                code = "error";
                                message = "Voice input stopped. Please tap the mic and try again.";
                                break;
                        }
                        js("window.__namma && window.__namma.onListeningState(false)");
                        js("window.__namma && window.__namma.onSpeechError("
                                + q(code) + "," + q(message) + ")");
                    }
                    @Override public void onResults(Bundle results) {
                        listening = false;
                        ArrayList<String> matches = results.getStringArrayList(
                                SpeechRecognizer.RESULTS_RECOGNITION);
                        String text = (matches != null && !matches.isEmpty()) ? matches.get(0) : "";
                        js("window.__namma && window.__namma.onListeningState(false)");
                        if (text == null || text.trim().isEmpty()) {
                            js("window.__namma && window.__namma.onSpeechError('nomatch',"
                                    + q("I could not hear that clearly. Please tap the mic and speak again.") + ")");
                        } else {
                            js("window.__namma && window.__namma.onSpeechFinal(" + q(text.trim()) + ")");
                        }
                    }
                    @Override public void onPartialResults(Bundle partialResults) {
                        ArrayList<String> matches = partialResults.getStringArrayList(
                                SpeechRecognizer.RESULTS_RECOGNITION);
                        if (matches != null && !matches.isEmpty() && matches.get(0) != null) {
                            js("window.__namma && window.__namma.onSpeechPartial("
                                    + q(matches.get(0)) + ")");
                        }
                    }
                    @Override public void onEvent(int eventType, Bundle params) { }
                });
            }
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                    RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
            intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getPackageName());
            if ("kn".equals(langMode)) {
                intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "kn-IN");
            } else if ("en".equals(langMode)) {
                intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-IN");
            } else {
                // Auto: Kannada primary, English as an additional language.
                intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "kn-IN");
                ArrayList<String> extra = new ArrayList<>();
                extra.add("en-IN");
                intent.putExtra("android.speech.extra.EXTRA_ADDITIONAL_LANGUAGES", extra);
                // Newer recognizers: allow on-device language detection/switching.
                intent.putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_DETECTION, true);
                intent.putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_SWITCH, true);
                ArrayList<String> allowed = new ArrayList<>();
                allowed.add("kn-IN");
                allowed.add("en-IN");
                intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_DETECTION_ALLOWED_LANGUAGES, allowed);
                intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_SWITCH_ALLOWED_LANGUAGES, allowed);
            }
            try {
                recognizer.cancel();
                recognizer.startListening(intent);
                listening = true;
                js("window.__namma && window.__namma.onListeningState(true)");
            } catch (Exception e) {
                listening = false;
                js("window.__namma && window.__namma.onListeningState(false)");
                js("window.__namma && window.__namma.onSpeechError('error',"
                        + q("Voice input could not start. Please tap the mic and try again.") + ")");
            }
        });
    }

    // ------------------------------------------------------------- Gemini

    private static class HttpResult {
        int code;
        String body;
        HttpResult(int code, String body) { this.code = code; this.body = body; }
    }

    private HttpResult http(String method, String url, String apiKey, String jsonBody)
            throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setRequestMethod(method);
        conn.setConnectTimeout(20000);
        conn.setReadTimeout(45000);
        conn.setRequestProperty("x-goog-api-key", apiKey);
        conn.setRequestProperty("Accept", "application/json");
        if (jsonBody != null) {
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            try (OutputStream os = conn.getOutputStream()) {
                os.write(jsonBody.getBytes(StandardCharsets.UTF_8));
            }
        }
        int code = conn.getResponseCode();
        InputStream in = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
        StringBuilder sb = new StringBuilder();
        if (in != null) {
            try (BufferedReader br = new BufferedReader(
                    new InputStreamReader(in, StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }
        }
        conn.disconnect();
        return new HttpResult(code, sb.toString());
    }

    /** Normalise a model name; retired/empty values become the current default. */
    private static String normalizeModel(String model) {
        if (model == null) return DEFAULT_MODEL;
        String m = model.trim();
        if (m.startsWith("models/")) m = m.substring("models/".length()).trim();
        if (m.isEmpty()) return DEFAULT_MODEL;
        for (String retired : RETIRED_MODELS) {
            if (retired.equalsIgnoreCase(m)) return DEFAULT_MODEL;
        }
        return m;
    }

    private String storedModel() {
        String raw = prefs().getString(KEY_MODEL, DEFAULT_MODEL);
        String m = normalizeModel(raw);
        if (!m.equals(raw)) {
            // One-time migration (e.g. v1.0's retired model) - saved silently.
            prefs().edit().putString(KEY_MODEL, m).apply();
        }
        return m;
    }

    private void persistWorkingModel(String model) {
        String m = normalizeModel(model);
        if (!m.equals(prefs().getString(KEY_MODEL, ""))) {
            prefs().edit().putString(KEY_MODEL, m).apply();
        }
    }

    /** Stored model first, then the current fallback list, de-duplicated. */
    private List<String> modelCandidates() {
        List<String> models = new ArrayList<>();
        models.add(storedModel());
        for (String f : FALLBACK_MODELS) {
            if (!models.contains(f)) models.add(f);
        }
        return models;
    }

    /** True when Google's reply means "this model cannot be used with this key". */
    private static boolean isModelProblem(HttpResult r) {
        if (r == null) return false;
        if (r.code == 404) return true;
        if (r.code != 400 && r.code != 403) return false;
        String body = r.body == null ? "" : r.body.toLowerCase(Locale.ROOT);
        if (!body.contains("model")) return false;
        return body.contains("not found") || body.contains("not available")
                || body.contains("not supported") || body.contains("unsupported")
                || body.contains("deprecated") || body.contains("shut down")
                || body.contains("retired") || body.contains("no longer available");
    }

    /**
     * Last resort when every known model fails: ask Google which models this
     * key can actually use (GET /v1beta/models) and pick the best chat model.
     * Returns null on any failure; callers keep their previous error.
     */
    private String discoverBestModel(String apiKey, List<String> alreadyTried) {
        try {
            HttpResult r = http("GET",
                    "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100",
                    apiKey, null);
            if (r.code < 200 || r.code >= 300 || r.body == null) return null;
            JSONArray models = new JSONObject(r.body).optJSONArray("models");
            if (models == null) return null;
            String best = null;
            int bestScore = -1;
            for (int i = 0; i < models.length(); i++) {
                JSONObject entry = models.optJSONObject(i);
                if (entry == null) continue;
                String name = normalizeModel(entry.optString("name", ""));
                if (alreadyTried.contains(name)) continue;
                boolean retired = false;
                for (String old : RETIRED_MODELS) {
                    if (old.equalsIgnoreCase(name)) retired = true;
                }
                if (retired) continue;
                JSONArray methods = entry.optJSONArray("supportedGenerationMethods");
                boolean canGenerate = false;
                if (methods != null) {
                    for (int j = 0; j < methods.length(); j++) {
                        if ("generateContent".equals(methods.optString(j))) canGenerate = true;
                    }
                }
                if (!canGenerate) continue;
                String n = name.toLowerCase(Locale.ROOT);
                if (n.contains("image") || n.contains("tts") || n.contains("live")
                        || n.contains("embedding") || n.contains("embed")
                        || n.contains("preview") || n.contains("experimental")
                        || n.contains("audio") || n.contains("-exp")) {
                    continue;
                }
                int score;
                if (n.contains("flash-latest")) score = 100;
                else if (n.contains("flash-lite")) score = 80;
                else if (n.contains("hydrogen")) score = 70;
                else if (n.contains("flash")) score = 60;
                else if (n.contains("pro")) score = 20;
                else score = 10;
                if (score > bestScore) {
                    bestScore = score;
                    best = name;
                }
            }
            return best;
        } catch (Exception e) {
            return null;
        }
    }

    private void askGeminiInternal(String payloadJson) {
        final String apiKey = prefs().getString(KEY_API, "");
        if (apiKey == null || apiKey.trim().isEmpty()) {
            js("window.__namma && window.__namma.onGeminiResult(false,'',401)");
            return;
        }
        if (!hasNetwork()) {
            js("window.__namma && window.__namma.onGeminiResult(false,'',0)");
            return;
        }
        io.execute(() -> {
            List<String> models = modelCandidates();
            HttpResult last = null;
            boolean allModelProblems = true;
            for (String model : models) {
                try {
                    String url = "https://generativelanguage.googleapis.com/v1beta/models/"
                            + model + ":generateContent";
                    HttpResult r = http("POST", url, apiKey.trim(), payloadJson);
                    last = r;
                    if (r.code >= 200 && r.code < 300) {
                        persistWorkingModel(model);
                        js("window.__namma && window.__namma.onGeminiResult(true,"
                                + q(r.body) + "," + r.code + ")");
                        return;
                    }
                    if (!isModelProblem(r)) { allModelProblems = false; break; }
                } catch (SocketTimeoutException e) {
                    js("window.__namma && window.__namma.onGeminiResult(false,'timeout',0)");
                    return;
                } catch (Exception e) {
                    js("window.__namma && window.__namma.onGeminiResult(false,'network',0)");
                    return;
                }
            }
            // Every known model failed for this key: discover one it can use.
            if (allModelProblems) {
                String discovered = discoverBestModel(apiKey.trim(), models);
                if (discovered != null) {
                    try {
                        String url = "https://generativelanguage.googleapis.com/v1beta/models/"
                                + discovered + ":generateContent";
                        HttpResult r = http("POST", url, apiKey.trim(), payloadJson);
                        if (r.code >= 200 && r.code < 300) {
                            persistWorkingModel(discovered);
                            js("window.__namma && window.__namma.onGeminiResult(true,"
                                    + q(r.body) + "," + r.code + ")");
                            return;
                        }
                        last = r;
                    } catch (SocketTimeoutException e) {
                        js("window.__namma && window.__namma.onGeminiResult(false,'timeout',0)");
                        return;
                    } catch (Exception ignored) {
                        // Keep the previous model error below.
                    }
                }
            }
            if (last != null) {
                js("window.__namma && window.__namma.onGeminiResult(false,"
                        + q(last.body) + "," + last.code + ")");
            } else {
                js("window.__namma && window.__namma.onGeminiResult(false,'network',0)");
            }
        });
    }

    private void testKeyInternal() {
        final String apiKey = prefs().getString(KEY_API, "");
        if (apiKey == null || apiKey.trim().isEmpty()) {
            js("window.__namma && window.__namma.onTestResult(false,"
                    + q("No API key saved yet. Paste your Gemini key and tap Save first.") + ",401)");
            return;
        }
        if (!hasNetwork()) {
            js("window.__namma && window.__namma.onTestResult(false,"
                    + q("No internet connection. Connect to the internet and test again.") + ",0)");
            return;
        }
        io.execute(() -> {
            List<String> models = modelCandidates();
            HttpResult last = null;
            for (String model : models) {
                try {
                    String url = "https://generativelanguage.googleapis.com/v1beta/models/"
                            + model;
                    HttpResult r = http("GET", url, apiKey.trim(), null);
                    last = r;
                    if (r.code >= 200 && r.code < 300) {
                        persistWorkingModel(model);
                        js("window.__namma && window.__namma.onTestResult(true,"
                                + q("Key is working. Using model " + model + ". NAMMA AI is ready.")
                                + "," + r.code + ")");
                        return;
                    }
                    if (!isModelProblem(r)) break;
                } catch (Exception e) {
                    js("window.__namma && window.__namma.onTestResult(false,"
                            + q("Could not reach Google. Check your internet and try again.") + ",0)");
                    return;
                }
            }
            // Known models all failed for this key: discover one it can use.
            if (last != null && isModelProblem(last)) {
                String discovered = discoverBestModel(apiKey.trim(), models);
                if (discovered != null) {
                    try {
                        HttpResult r = http("GET",
                                "https://generativelanguage.googleapis.com/v1beta/models/"
                                        + discovered,
                                apiKey.trim(), null);
                        if (r.code >= 200 && r.code < 300) {
                            persistWorkingModel(discovered);
                            js("window.__namma && window.__namma.onTestResult(true,"
                                    + q("Key is working. Using model " + discovered
                                    + ". NAMMA AI is ready.") + "," + r.code + ")");
                            return;
                        }
                        last = r;
                    } catch (Exception ignored) {
                        // Keep the previous model error below.
                    }
                }
            }
            if (last == null) {
                js("window.__namma && window.__namma.onTestResult(false,"
                        + q("Could not reach Google. Check your internet and try again.") + ",0)");
            } else if (isModelProblem(last)) {
                js("window.__namma && window.__namma.onTestResult(false,"
                        + q("Key reached Google, but no current AI model is available for this key. "
                        + "NAMMA AI auto-tries current models; please update the app, or create a new "
                        + "key in Google AI Studio and test again.") + "," + last.code + ")");
            } else if (last.code == 400 || last.code == 401 || last.code == 403) {
                js("window.__namma && window.__namma.onTestResult(false,"
                        + q("This key was not accepted. Check that you pasted the full Gemini API key, with no extra spaces.") + "," + last.code + ")");
            } else if (last.code == 429) {
                js("window.__namma && window.__namma.onTestResult(false,"
                        + q("Key is valid but the free quota is used up for now. Try again later.") + "," + last.code + ")");
            } else {
                js("window.__namma && window.__namma.onTestResult(false,"
                        + q("Google replied with an error (code " + last.code + "). Please try again.") + "," + last.code + ")");
            }
        });
    }

    // -------------------------------------------------------------- Bridge

    public class Bridge {

        @JavascriptInterface
        public boolean hasApiKey() {
            String k = prefs().getString(KEY_API, "");
            return k != null && !k.trim().isEmpty();
        }

        @JavascriptInterface
        public void saveApiKey(String key) {
            prefs().edit().putString(KEY_API, key == null ? "" : key.trim()).apply();
        }

        @JavascriptInterface
        public void removeApiKey() {
            prefs().edit().remove(KEY_API).apply();
        }

        @JavascriptInterface
        public String getModel() {
            return storedModel();
        }

        @JavascriptInterface
        public void saveModel(String model) {
            prefs().edit().putString(KEY_MODEL, normalizeModel(model)).apply();
        }

        @JavascriptInterface
        public void askGemini(String payloadJson) {
            askGeminiInternal(payloadJson);
        }

        @JavascriptInterface
        public void testKey() {
            testKeyInternal();
        }

        @JavascriptInterface
        public void startListening(String langMode) {
            startListeningInternal(langMode == null ? "auto" : langMode);
        }

        @JavascriptInterface
        public void stopListening() {
            mainHandler.post(() -> {
                if (recognizer != null) {
                    try { recognizer.stopListening(); } catch (Exception ignored) { }
                }
                listening = false;
                js("window.__namma && window.__namma.onListeningState(false)");
            });
        }

        @JavascriptInterface
        public void speak(String text, String gender, double rate) {
            mainHandler.post(() -> speakInternal(text, gender, (float) rate));
        }

        @JavascriptInterface
        public void stopSpeaking() {
            mainHandler.post(() -> {
                if (tts != null) {
                    try { tts.stop(); } catch (Exception ignored) { }
                }
                js("window.__namma && window.__namma.onSpeakingState(false)");
            });
        }

        @JavascriptInterface
        public String getVoiceInfo() {
            return voiceInfoJson();
        }

        @JavascriptInterface
        public void copyText(String text) {
            mainHandler.post(() -> {
                try {
                    ClipboardManager cm = (ClipboardManager)
                            getSystemService(Context.CLIPBOARD_SERVICE);
                    if (cm != null) {
                        cm.setPrimaryClip(ClipData.newPlainText("NAMMA AI", text == null ? "" : text));
                    }
                } catch (Exception ignored) { }
            });
        }
    }
}
