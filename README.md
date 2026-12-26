# NAMMA AI — Smart Voice Assistant

**Built by Vinay**

NAMMA AI is an Android voice assistant that understands **Kannada, English and
Kanglish** (Kannada + English mixed language). Talk or type, and it replies in
the same language and style — by voice and on screen.

## Features

- Voice conversation: tap the mic, speak, hear the reply. Tap the mic again to
  interrupt the assistant while it is speaking.
- Listening / Thinking / Speaking states with an animated orb and waveform.
- Text chat with bubbles, copy reply, listen again, new chat, clear history.
  Chat history and follow-up context are remembered inside the app.
- Automatic language detection: Kannada script, English, and Kanglish in
  Latin letters (e.g. "Ivattu weather hegide?").
- Female voice and Male voice selection with Play sample, saved preference and
  instant switching. Voices come from the phone's own text-to-speech engine,
  so the exact voices vary by device. NAMMA AI picks genuinely different
  installed voice objects for female and male when the phone provides them;
  if a phone has only one voice for a language, the app says so in Settings.
- Voice commands, handled instantly in the app:
  - "Female voice alli mathadu" — switch to female voice
  - "Male voice ge change madu" — switch to male voice
  - "Kannada dalli mathadu" — Kannada mode
  - "Speak in English" — English mode
  - "Short answer kodi" / "Explain in detail" — answer length
  - "Clear chat", "Stop"
- Settings: Gemini API key, AI model, voice + samples, voice speed, language
  (Auto / Kannada / English), answer length, dark/light theme, clear history,
  privacy note, About.
- Premium dark futuristic UI with a light theme, phone-first, easy for
  beginners. The UI works offline; AI answers and some voice recognition
  need internet.

## AI brain: your own Gemini API key (entered in the app)

NAMMA AI uses Google's Gemini API. **No API key is included in this app or in
this source code.** Each user enters their own key inside the app:

1. Get a free key from Google AI Studio: https://aistudio.google.com
   → **Get API key** → create a key.
2. Install and open NAMMA AI.
3. Tap the gear icon (Settings), paste the key, tap **Save key**, then
   **Test key**.
4. Tap the mic, allow microphone permission, and start talking.

The key is stored only in the app's private storage **on that phone** and is
sent only to Google's Gemini API over HTTPS. It is never logged and never
leaves the phone for any other purpose.

Default model: `gemini-flash-latest` (changeable in Settings). If a model is
not available for a key, the app automatically tries other current models
(`gemini-3.5-flash-lite`, `gemini-4-hydrogen`, `gemini-3.8-flash`,
`gemini-3.1-flash-lite`), then asks Google which models the key can use, and
remembers the model that works. Retired model names saved by older versions
are migrated to the current default automatically on update.

> Public release note: entering a personal key in the app is right for
> personal/family use. For a public Play Store release, move the key to a
> secure backend server and have the app call your backend instead, so no
> user's key is ever inside the APK.

## Privacy

- Listens only when you tap the mic. No background recording.
- Permissions: microphone, internet, network state. Nothing else.
- Chat history stays inside the app; clear it anytime in Settings.

## Build from source

No Gradle and no external dependencies: a native Java Activity hosts the UI
(HTML/CSS/JS in `index.html`, `styles.css`, `app.js`) and provides the native
bridge for speech recognition, text-to-speech, and Gemini HTTPS calls.

Requirements: JDK 17 and Android SDK (platform `android-35`, build-tools 35).

```bash
export JAVA_HOME=/path/to/jdk17
export ANDROID_HOME=/path/to/android-sdk
bash scripts/build-apk.sh
```

Output: `dist/NAMMA-AI-by-Vinay.apk` (package `com.vinay.nammaai`,
min Android 8.0 / API 26, target API 35).

The signing keystore is generated locally by the build script on first run
(`android/namma-ai.keystore`) and is intentionally **not** part of this
repository. For a Play Store release, create your own upload keystore, keep
it private, and use a release signing configuration.

## Project layout

```
index.html / styles.css / app.js     Premium UI + chat/command logic
android/app/src/main/java/...        MainActivity: speech, TTS, Gemini bridge
android/app/src/main/AndroidManifest.xml
android/app/src/main/res/            Theme, adaptive icon
scripts/build-apk.sh                 Manual APK build + sign + verify
```

## Known limits

- Voice quality and female/male difference depend on the voices installed on
  the phone. Installing Google Text-to-speech Kannada + English (India)
  voices gives the best result.
- Speech recognition on many phones needs internet.
- AI answers need internet and a Gemini key with available quota.

---

**NAMMA AI · Built by Vinay**
