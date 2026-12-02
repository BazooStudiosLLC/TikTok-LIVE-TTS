const el = id => document.getElementById(id);
const token = document.querySelector('meta[name="desk-token"]').content;
const client = crypto.randomUUID();
let view;
let draft = false;
let armed = false;
let audioContext;
let generation;
let playback;
let voiceListKey;
let logKey;
let noticeTimer;

async function api(path, payload = {}, signal) {
  const response = await fetch(`/api/${path}`, {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json', 'X-Desk-Token': token },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error((await response.json()).error);
  return path === 'voice/synthesize' ? response.arrayBuffer() : response.json();
}

function notice(message, error = false) {
  const node = el('notice');
  node.textContent = message;
  node.dataset.error = String(error);
  node.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { node.hidden = true; }, 6500);
}

function node(tag, text, className) {
  const result = document.createElement(tag);
  result.textContent = text;
  if (className) result.className = className;
  return result;
}

function button(text, action) {
  const result = node('button', text, 'button outline');
  result.type = 'button';
  result.addEventListener('click', action);
  return result;
}

function render(next, forceSettings = false) {
  if (!view && !el('username').value) el('username').value = next.settings.username;
  view = next;
  const { settings, connection } = next;
  el('status').dataset.phase = connection.phase;
  el('status').textContent = { offline: 'Offline', live: 'Connected', connecting: 'Connecting' }[connection.phase];
  el('connection-detail').textContent = connection.detail;
  el('connect').textContent = connection.phase === 'offline' ? 'Connect' : 'Disconnect';
  el('username').readOnly = connection.phase !== 'offline';
  el('demo').hidden = next.liveAvailable;
  el('passed').textContent = next.counters.accepted;
  el('skipped').textContent = next.counters.blocked;
  el('queue').textContent = `${next.queue} queued`;
  el('empty').hidden = next.activity.length > 0;
  if (logKey !== next.activity[0]?.id) {
    logKey = next.activity[0]?.id;
    el('log').replaceChildren(...next.activity.map(item => {
      const row = node('li', '');
      row.append(node('strong', `${item.viewer} · ${item.reason}`, 'quiet'), node('p', item.text));
      return row;
    }));
  }
  const key = JSON.stringify(settings.voices);
  if (key !== voiceListKey) {
    voiceListKey = key;
    const oldDefault = el('default-voice').value;
    const freeVoices = settings.voices.filter(voice => !voice.subscriber);
    el('default-voice').replaceChildren(...freeVoices.map(voice => new Option(voice.name, voice.id)));
    el('default-voice').value = draft && freeVoices.some(voice => voice.id === oldDefault) ? oldDefault : settings.defaultVoice;
    el('voice-list').replaceChildren(...settings.voices.map(voice => {
      const row = node('li', '');
      const title = node('div', '', 'voice-title');
      title.append(node('strong', voice.name), node('code', `${voice.id} · ${voice.subscriber ? 'Subscribers only' : 'Free'}`));
      const controls = node('div', '', 'voice-actions');
      controls.append(button('Preview', async () => {
        try {
          await unlockAudio();
          await play('Hello there! This is a preview of your chat voice.', voice.id, true);
        } catch (error) { notice(error.message, true); }
      }));
      if (voice.id !== 'system') {
        const label = node('label', '', 'check');
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.checked = voice.subscriber;
        check.addEventListener('change', async () => {
          try { render(await api('voice/update', { id: voice.id, subscriber: check.checked })); }
          catch (error) { check.checked = voice.subscriber; notice(error.message, true); }
        });
        label.append(check, 'Subscribers only');
        controls.append(label, button('Remove', async () => {
          if (!confirm(`Remove the saved reference clip for ${voice.name}?`)) return;
          try { render(await api('voice/update', { id: voice.id, remove: true })); }
          catch (error) { notice(error.message, true); }
        }));
      }
      row.append(title, controls);
      return row;
    }));
  }
  if (!draft || forceSettings) {
    el('followers').checked = settings.followers;
    el('subscribers').checked = settings.subscribers;
    el('default-voice').value = settings.defaultVoice;
    el('blocked').value = settings.blocked.join('\n');
    el('xtts-port').value = settings.xttsPort;
    el('xtts-mode').value = settings.xttsMode;
  }
}

async function unlockAudio() {
  audioContext ??= new AudioContext();
  await audioContext.resume();
}

function stopPlayback() {
  playback?.abort();
}

async function play(text, voiceId, preview = false) {
  if (playback) {
    if (!preview) return;
    stopPlayback();
  }
  const current = new AbortController();
  playback = current;
  const { signal } = current;
  try {
    if (voiceId === 'system') {
      const voices = speechSynthesis.getVoices().filter(voice => voice.localService && /^en(?:[-_]|$)/i.test(voice.lang));
      const english = voices.find(voice => /^en[-_]us$/i.test(voice.lang)) ?? voices[0];
      if (!english) throw new Error('No local English system voice is available in this browser.');
      await new Promise((resolve, reject) => {
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.voice = english;
        utterance.lang = english.lang;
        utterance.onend = resolve;
        utterance.onerror = () => reject(new Error('System speech could not play.'));
        signal.addEventListener('abort', () => { speechSynthesis.cancel(); resolve(); }, { once: true });
        speechSynthesis.speak(utterance);
      });
    } else {
      const wav = await api('voice/synthesize', { text, voiceId }, signal);
      const decoded = await audioContext.decodeAudioData(wav);
      if (signal.aborted) return;
      await new Promise(resolve => {
        const source = audioContext.createBufferSource();
        source.buffer = decoded;
        source.connect(audioContext.destination);
        source.onended = resolve;
        signal.addEventListener('abort', () => { source.stop(); resolve(); }, { once: true });
        source.start();
      });
    }
  } catch (error) {
    if (!signal.aborted) notice(error.message, true);
  } finally {
    if (playback === current) playback = null;
  }
}

function showArmed(value) {
  armed = value;
  el('audio').textContent = armed ? 'Pause audio' : 'Enable audio';
  el('audio').setAttribute('aria-pressed', String(armed));
}

function submit(id, callback) {
  el(id).addEventListener('submit', async event => {
    event.preventDefault();
    const submitter = event.submitter;
    if (submitter) submitter.disabled = true;
    try { await callback(); }
    catch (error) { notice(error.message, true); }
    finally { if (submitter) submitter.disabled = false; }
  });
}

submit('connection-form', async () => {
  if (view?.connection.phase !== 'offline') {
    stopPlayback();
    render(await api('disconnect'));
    return;
  }
  render(await api('connect', { username: el('username').value }));
});

el('settings').addEventListener('input', () => { draft = true; });
submit('settings', async () => {
  const next = await api('settings', {
    followers: el('followers').checked, subscribers: el('subscribers').checked, defaultVoice: el('default-voice').value,
    blocked: el('blocked').value, xttsPort: el('xtts-port').value, xttsMode: el('xtts-mode').value
  });
  stopPlayback();
  draft = false;
  render(next, true);
  notice('Settings saved.');
});

async function referenceWave(file) {
  if (!file || file.size > 20 * 1024 * 1024) throw new Error('Choose a decodable audio file under 20 MB.');
  const decoder = new OfflineAudioContext(1, 1, 16000);
  const buffer = await decoder.decodeAudioData(await file.arrayBuffer());
  if (buffer.duration < 6) throw new Error('Choose a clip with at least six seconds of audio.');
  const length = Math.min(buffer.length, 160000);
  const bytes = new Uint8Array(44 + length * 2);
  const view = new DataView(bytes.buffer);
  const label = (offset, value) => bytes.set(new TextEncoder().encode(value), offset);
  label(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); label(8, 'WAVE'); label(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true); view.setUint32(28, 32000, true); view.setUint16(32, 2, true);
  view.setUint16(34, 16, true); label(36, 'data'); view.setUint32(40, length * 2, true);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
  for (let i = 0; i < length; i++) {
    let sample = 0;
    for (const channel of channels) sample += channel[i] / channels.length;
    view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, sample)) * 32767, true);
  }
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 16384) binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  return btoa(binary);
}

submit('voice-form', async () => {
  const wav = await referenceWave(el('clip').files[0]);
  render(await api('voice/add', { wav, name: el('voice-name').value, id: el('voice-id').value,
    subscriber: el('voice-subscriber').checked, consent: el('consent').checked }));
  el('voice-form').reset();
  el('voice-details').open = false;
  notice('Voice saved. Use Preview to hear it through your XTTS server.');
});

submit('test-form', async () => {
  const result = await api('test', { text: el('test-text').value, follower: el('test-follower').checked,
    subscriber: el('test-subscriber').checked });
  el('test-result').textContent = result.accepted ? `Passed · ${result.voiceId} voice${armed ? ' · queued' : ' · audio paused'}` : result.reason;
  render(await api('state'));
});

el('audio').addEventListener('click', async () => {
  el('audio').disabled = true;
  try {
    if (armed) {
      showArmed(false);
      stopPlayback();
      await api('pause', { client });
    } else {
      await unlockAudio();
      const next = await api('arm', { client });
      generation = next.generation;
      showArmed(true);
    }
  } catch (error) { notice(error.message, true); }
  finally { el('audio').disabled = false; }
});

let pollNumber = 0;
async function poll() {
  try {
    if (armed) {
      const next = await api('next', { client, ready: !playback });
      if (armed && (generation !== next.generation || !next.armed)) stopPlayback();
      generation = next.generation;
      if (!next.armed && armed) showArmed(false);
      if (armed && next.item) void play(next.item.text, next.item.voiceId);
    }
    if (pollNumber++ % 2 === 0) render(await api('state'));
  } catch {
    el('connection-detail').textContent = 'The local app is unreachable. Keep the launcher window open.';
    showArmed(false);
    stopPlayback();
  } finally { setTimeout(poll, 550); }
}

showArmed(false);
speechSynthesis.getVoices();
void poll();
