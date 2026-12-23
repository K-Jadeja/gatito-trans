# gatito-trans

A Chrome extension that shows live subtitles for whatever is playing in a tab, with an English translation underneath. It was made for watching Twitch streams in other languages.

- Transcribes with Whisper (`whisper-large-v3`) through the [Groq API](https://console.groq.com)
- Detects the spoken language automatically and translates it to English
- Can delay the video by about 6 seconds so the subtitles line up with it
- Shows everything in a floating card you can drag and resize

You need your own Groq API key and your own copy of a small translation script. Setup is below.

## Setup

### 1. Download the code

```bash
git clone https://github.com/K-Jadeja/gatito-trans.git
```

Or use **Code > Download ZIP** on GitHub and extract it.

### 2. Get a Groq API key

Create one at [console.groq.com/keys](https://console.groq.com/keys). It starts with `gsk_`.

### 3. Deploy the translation script

Translation runs on Google Apps Script, under your own Google account.

1. Go to [script.google.com](https://script.google.com) and create a new project.
2. Replace the code in the editor with the contents of [`google-apps-script/Code.gs`](google-apps-script/Code.gs).
3. Click **Deploy > New deployment** and choose the type **Web app**.
4. Set **Execute as** to **Me** and **Who has access** to **Anyone**.
5. Click **Deploy**, approve the permissions, and copy the **Web app URL**. It ends in `/exec`.

Keep this URL private. Anyone who has it can use up your translation quota.

### 4. Create your config file

In the `extension` folder, copy `config.example.js` to a new file named `config.js`, then fill in your values:

```js
const GROQ_API_KEYS = [
  'gsk_your_key_here',
]

const GAS_URL =
  'https://script.google.com/macros/s/your_deployment_id/exec'
```

If you list more than one key, the extension takes turns using them.

The extension won't start without `config.js`. Git ignores the file, so your keys won't be committed.

### 5. Load it in Chrome

You need Chrome 116 or newer.

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select the `extension` folder.

After you change `config.js`, click the reload button on the extension's card.

## Usage

1. Open a tab with a stream or video and click the extension icon.
2. Click **Start**. The first subtitles take a few seconds.
3. Click the icon again to close the card.

| Control | What it does |
|---|---|
| Language badge (`JA`, `KO`, ...) | Click to lock the detected language if it keeps switching. Click again to unlock. |
| Sync button (circular arrows) | On by default. Delays the video to match the subtitles. Turn it off before you click Start to watch without a delay. |
| Bin button | Clears the text |
| Dots at the top | Drag to move the card |
| Top-left corner | Drag to resize the card |

## Troubleshooting

| Problem | Try this |
|---|---|
| Clicking the icon does nothing | Check that `extension/config.js` exists, then reload the extension. It can't run on `chrome://` pages. |
| "No video element found on this page" | Turn off sync, then click Start |
| No subtitles | Check your Groq key. Chunks are skipped when you reach Groq's rate limit. |
| Subtitles but no translation | Check `GAS_URL`, and that the script's access is set to **Anyone**. English audio isn't translated. |

## Privacy

While it's running, the tab's audio is sent to Groq, and the transcribed text is sent to your Google Apps Script.
