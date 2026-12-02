# TikTok LIVE TTS Desk

## Launch on Windows

1. Extract the ZIP into `D:\_AI` and open the `TikTokLiveTTS` folder.
2. Install [Node.js 22 or 24 LTS](https://nodejs.org/) with npm if needed. Double-click `Start TTS Desk.cmd`. The first launch installs the chat connector and English detector, then opens the local dashboard. Keep the launcher window and dashboard open.
3. Click **Enable audio**. Enter your TikTok username and click **Connect** while you’re live. Before going live, use **Test a chat message** to check permissions and audio.

## Chat and voices

- Regular chat uses the free voice selected in **Chat filters**. Follower verification defaults to on. You can also require a subscription for every message.
- Viewers select another voice with `!voice studio Hello there!`, where `studio` is the voice ID. A subscriber-only voice requires positive subscriber information in the chat event. Missing status is treated as unverified when a restriction is active. Test with a follower and a subscriber on your own LIVE before relying on the gates.
- Add one blocked word or phrase per line and save. The filter rejects the whole message, and checks spelling substitutions, punctuation and spacing, and sound-alikes. Sound-alike and language detection are approximate. Clear English is favored, and some short, mixed-language, or ambiguous messages may be skipped or misclassified. Only the message body is spoken.
- Audio plays through the dashboard’s browser and current output device. **Pause audio** stops playback and clears queued chat. Messages also have per-viewer and global cooldowns to prevent a backlog.

## Add a cloned voice

1. Start your local XTTS-v2 server on the same Windows machine. The desk defaults to port `5002` and the **Coqui TTS server** endpoint (`/api/tts`). If you run `xtts-api-server`, select that server type and run it in its standard audio-return mode. Save the settings if you change them. The server must be able to read the desk’s local reference files.
2. Open **Add a cloned voice**. Choose a clear 10-second clip of one speaker and enter its name and chat ID. Only use clips you have permission to clone. Set **Subscribers only** if desired.
3. Save the voice, then use **Preview**. The app stores a normalized copy of the reference audio and reuses it for synthesis. The first 10 seconds are retained and clips shorter than six seconds are rejected. WAV is the most reliable upload format. Other formats depend on browser decoding.

The built-in voice uses an installed English voice available to the browser. Edge is a good starting point on Windows. The `data` folder holds saved settings and clips. Back up this folder before moving the app to another computer.

## Connection troubleshooting

The desk uses the [unofficial TikTok LIVE Connector](https://github.com/zerodytrash/TikTok-Live-Connector). TikTok can change its data and session behavior. If the connector reports a signing limit and you have an Euler Stream key, launch the desk with `EULER_STREAM_API_KEY` set in your environment. The app needs only your public TikTok handle and does not use TikTok credentials. For preview errors, check that XTTS is running and that the server type and port match.
