import http from 'node:http';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { compileBlocklist, getViewer, judgeChat, starterWords } from './moderation.mjs';

const port = Number(process.env.TTS_DESK_PORT || 4319);
const origin = `http://127.0.0.1:${port}`;
const dataDir = resolve(process.env.TTS_DESK_DATA || resolve(import.meta.dirname, 'data'));
const settingsFile = resolve(dataDir, 'settings.json');
const builtIn = { id: 'system', name: 'System English', subscriber: false };
const defaults = {
  username: '', followers: true, subscribers: false, defaultVoice: 'system', blocked: starterWords,
  xttsPort: 5002, xttsMode: 'coqui', voices: []
};
mkdirSync(dataDir, { recursive: true });
let settings = existsSync(settingsFile) ? { ...defaults, ...JSON.parse(readFileSync(settingsFile, 'utf8')) } : defaults;
let rules = compileBlocklist(settings.blocked);
const deskToken = randomUUID();
const [detector, connector] = await Promise.all([
  import('franc').then(module => module.francAll).catch(() => null),
  import('tiktok-live-connector').catch(() => null)
]);
let session = null;
let connection = { phase: 'offline', detail: 'Enter your TikTok handle to connect.' };
let activity = [];
let pending = [];
let counters = { accepted: 0, blocked: 0 };
let listener = null;
let listenerUntil = 0;
let generation = 0;
let lastQueued = 0;
const recent = new Map();

function save(next) {
  const temp = `${settingsFile}.tmp`;
  writeFileSync(temp, JSON.stringify(next, null, 2));
  renameSync(temp, settingsFile);
  settings = next;
  rules = compileBlocklist(settings.blocked);
}

function clearQueue() {
  pending = [];
  generation++;
}

function record(viewer, text, reason, voiceId) {
  counters[voiceId ? 'accepted' : 'blocked']++;
  activity = [{ id: randomUUID(), viewer: viewer.name, text: String(text).slice(0, 280), reason, voiceId, time: Date.now() }, ...activity].slice(0, 60);
}

function chat(text, viewer, test = false) {
  const result = judgeChat(text, viewer, settings, [builtIn, ...settings.voices], rules, detector);
  if (result.reason) {
    record(viewer, text, result.reason);
    return { accepted: false, ...result };
  }
  const now = Date.now();
  let reason = '';
  if (listenerUntil < now && !test) reason = 'Audio is paused';
  else if (!test && (!viewer.key || now - (recent.get(viewer.key) ?? 0) < 8000 || now - lastQueued < 900)) reason = 'Chat cooldown';
  else if (pending.length >= 12) reason = 'Speech queue full';
  if (reason) {
    record(viewer, text, reason);
    return { accepted: false, reason };
  }
  if (!test) {
    if (recent.size >= 2048) recent.delete(recent.keys().next().value);
    recent.set(viewer.key, now);
    lastQueued = now;
  }
  if (listenerUntil >= now) pending.push({ ...result, expires: now + 45000 });
  record(viewer, text, listenerUntil >= now ? 'Queued' : 'Passed filters', result.voiceId);
  return { accepted: true, ...result };
}

function endLive(detail = 'Disconnected.') {
  const previous = session;
  session = null;
  connection = { phase: 'offline', detail };
  clearQueue();
  recent.clear();
  if (previous?.client) void Promise.resolve().then(() => previous.client.disconnect()).catch(() => {});
}

async function startLive(username) {
  if (session) throw new Error('Disconnect before connecting to a different LIVE.');
  save({ ...settings, username });
  connection = { phase: 'connecting', detail: `Connecting to @${username}…` };
  const current = { recentlyFollowed: new Map() };
  session = current;
  try {
    const { TikTokLiveConnection, WebcastEvent, ControlEvent } = connector;
    if (session !== current) return;
    const client = new TikTokLiveConnection(username, {
      processInitialData: false,
      webClientOptions: { timeout: { request: 10000 } },
      wsClientOptions: { handshakeTimeout: 10000 },
      signApiKey: process.env.EULER_STREAM_API_KEY || undefined
    });
    current.client = client;
    client.on(WebcastEvent.CHAT, event => {
      if (session !== current || connection.phase !== 'live' || event.visibleToSender === true) return;
      const viewer = getViewer(event);
      if ((current.recentlyFollowed.get(viewer.key) ?? 0) > Date.now()) viewer.follower = true;
      chat(event.content ?? event.comment, viewer);
    });
    client.on(WebcastEvent.FOLLOW, event => {
      if (session !== current) return;
      const { key } = getViewer(event);
      if (!key) return;
      if (current.recentlyFollowed.size >= 2048) current.recentlyFollowed.delete(current.recentlyFollowed.keys().next().value);
      current.recentlyFollowed.set(key, Date.now() + 120000);
    });
    client.on(ControlEvent?.DISCONNECTED ?? 'disconnected', () => {
      if (session === current) endLive('The LIVE connection closed. Reconnect when the stream is available.');
    });
    client.on(WebcastEvent.STREAM_END, () => {
      if (session === current) endLive('The livestream ended.');
    });
    client.on(ControlEvent?.ERROR ?? 'error', error => {
      if (session === current && connection.phase === 'live') endLive(`TikTok connection error: ${error.message || 'connection lost'}`);
    });
    await client.connect();
    if (session === current) connection = { phase: 'live', detail: `Listening to @${username}` };
    else await client.disconnect();
  } catch (error) {
    if (session === current) endLive(`Could not connect: ${error.message}`);
  }
}

async function body(req, limit = 650000) {
  let count = 0;
  const chunks = [];
  for await (const chunk of req) {
    count += chunk.length;
    if (count > limit) throw new Error('Upload is too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

function configure(input) {
  if (typeof input.blocked !== 'string' || input.blocked.length > 16000) throw new Error('The blocked words list is too long.');
  const blocked = [...new Set(input.blocked.split(/\r?\n/).map(word => word.trim()).filter(Boolean))];
  if (blocked.some(word => word.length > 80) || blocked.length > 250) throw new Error('Use up to 250 entries with 80 characters per line.');
  if (![builtIn, ...settings.voices].some(voice => voice.id === input.defaultVoice && !voice.subscriber)) throw new Error('Choose a free voice for regular chat.');
  const xttsPort = Number(input.xttsPort);
  if (!Number.isInteger(xttsPort) || xttsPort < 1 || xttsPort > 65535 || xttsPort === port) throw new Error('Enter a valid XTTS server port.');
  if (!['coqui', 'api-server'].includes(input.xttsMode)) throw new Error('Choose an XTTS server type.');
  save({ ...settings, blocked, xttsPort, xttsMode: input.xttsMode, defaultVoice: input.defaultVoice,
    followers: input.followers === true, subscribers: input.subscribers === true });
  clearQueue();
}

function addVoice(input) {
  if (input.consent !== true) throw new Error('Confirm that you have permission to clone this voice.');
  if (settings.voices.length >= 80) throw new Error('The voice library is full.');
  const name = String(input.name ?? '').trim();
  const id = String(input.id ?? '').trim().toLowerCase();
  if (!name || name.length > 45 || !/^[a-z0-9][a-z0-9-]{0,23}$/.test(id)) throw new Error('Enter a name and a voice ID with up to 24 letters, digits or hyphens.');
  if (id === 'system' || settings.voices.some(voice => voice.id === id)) throw new Error('That voice ID already exists.');
  const wav = Buffer.from(String(input.wav ?? ''), 'base64');
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
      wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== 16000 ||
      wav.readUInt16LE(34) !== 16 || wav.toString('ascii', 36, 40) !== 'data' ||
      wav.readUInt32LE(40) !== wav.length - 44 || wav.length < 44 + 6 * 32000 || wav.length > 44 + 10 * 32000) {
    throw new Error('Choose a decodable voice recording at least 6 seconds long.');
  }
  const file = `${randomUUID()}.wav`;
  const path = resolve(dataDir, file);
  writeFileSync(path, wav, { flag: 'wx' });
  try { save({ ...settings, voices: [...settings.voices, { id, name, subscriber: input.subscriber === true, file }] }); }
  catch (error) { rmSync(path, { force: true }); throw error; }
}

function updateVoice(input) {
  const current = settings.voices.find(voice => voice.id === input.id);
  if (!current) throw new Error('Voice not found.');
  const restricted = input.subscriber === true;
  const voices = input.remove === true ? settings.voices.filter(voice => voice !== current) :
    settings.voices.map(voice => voice !== current ? voice : { ...voice, subscriber: restricted });
  const defaultVoice = settings.defaultVoice === current.id && (restricted || input.remove === true) ? 'system' : settings.defaultVoice;
  save({ ...settings, voices, defaultVoice });
  clearQueue();
  if (input.remove === true) rmSync(resolve(dataDir, current.file), { force: true });
}

async function synthesize(input) {
  const voice = settings.voices.find(item => item.id === input.voiceId);
  if (!voice) throw new Error('This cloned voice is unavailable.');
  const text = String(input.text ?? '').trim();
  if (!text || text.length > 280) throw new Error('Enter speech text up to 280 characters.');
  const wav = resolve(dataDir, voice.file);
  const backend = `http://127.0.0.1:${settings.xttsPort}`;
  const signal = AbortSignal.timeout(45000);
  let response;
  try {
    response = settings.xttsMode === 'api-server'
      ? await fetch(`${backend}/tts_to_audio/`, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, speaker_wav: wav, language: 'en' }) })
      : await fetch(`${backend}/api/tts?${new URLSearchParams({ text, 'speaker-wav': wav, 'language-id': 'en' })}`, { signal });
  } catch (error) {
    throw new Error(error.name === 'TimeoutError' ? 'XTTS timed out.' : `XTTS is unreachable on port ${settings.xttsPort}. Start your local XTTS server.`);
  }
  if (!response.ok || !/audio\//i.test(response.headers.get('content-type') ?? '')) throw new Error(`XTTS returned HTTP ${response.status} or invalid audio. Check the server type and terminal output.`);
  const wavData = Buffer.from(await response.arrayBuffer());
  if (wavData.length < 44 || wavData.toString('ascii', 0, 4) !== 'RIFF') throw new Error('XTTS did not return a WAV file.');
  return wavData;
}

function state() {
  return { connection, activity, counters, queue: pending.length, generation, liveAvailable: Boolean(detector && connector),
    settings: { ...settings, voices: [builtIn, ...settings.voices.map(({ file, ...voice }) => voice)] } };
}

function send(res, status, value, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(type.startsWith('application/json') ? JSON.stringify(value) : value);
}

const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/desk.css': ['desk.css', 'text/css; charset=utf-8'],
  '/desk.js': ['desk.js', 'text/javascript; charset=utf-8']
};

const server = http.createServer(async (req, res) => {
  try {
    if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin)) return send(res, 403, { error: 'Local requests only.' });
    const path = new URL(req.url, origin).pathname;
    if (req.method === 'GET' && Object.hasOwn(assets, path)) {
      const [name, type] = assets[path];
      res.setHeader('Content-Security-Policy', "default-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      const content = readFileSync(resolve(import.meta.dirname, 'ui', name), 'utf8');
      return send(res, 200, content.replace('__DESK_TOKEN__', deskToken), type);
    }
    if (req.method !== 'POST' || req.headers['x-desk-token'] !== deskToken) return send(res, 403, { error: 'Open the local desk to make this request.' });
    const input = await body(req);
    switch (path) {
      case '/api/state': return send(res, 200, state());
      case '/api/connect': {
        const username = String(input.username ?? '').trim().replace(/^@/, '');
        if (!/^[a-z0-9_.]{2,24}$/i.test(username)) throw new Error('Enter a valid TikTok username.');
        if (session) throw new Error('Disconnect before connecting again.');
        if (!detector || !connector) throw new Error('LIVE dependencies are missing. Run the launcher with Node.js and npm installed.');
        void startLive(username).catch(error => endLive(error.message));
        break;
      }
      case '/api/disconnect': endLive(); break;
      case '/api/settings': configure(input); break;
      case '/api/voice/add': addVoice(input); break;
      case '/api/voice/update': updateVoice(input); break;
      case '/api/voice/synthesize': return send(res, 200, await synthesize(input), 'audio/wav');
      case '/api/arm': {
        if (typeof input.client !== 'string' || !/^[a-f0-9-]{36}$/.test(input.client)) throw new Error('Invalid audio session.');
        if (listener !== input.client || listenerUntil < Date.now()) clearQueue();
        listener = input.client;
        listenerUntil = Date.now() + 6000;
        break;
      }
      case '/api/pause':
        if (listener === input.client) { listener = null; listenerUntil = 0; clearQueue(); }
        break;
      case '/api/next': {
        if (listener !== input.client || listenerUntil < Date.now()) return send(res, 200, { armed: false, generation });
        listenerUntil = Date.now() + 6000;
        pending = pending.filter(item => item.expires > Date.now());
        const item = input.ready === true ? pending.shift() : null;
        return send(res, 200, { armed: true, generation, item });
      }
      case '/api/test': return send(res, 200, chat(input.text, {
        name: 'Test viewer', follower: input.follower === true, subscriber: input.subscriber === true
      }, true));
      default: return send(res, 404, { error: 'Unknown action.' });
    }
    return send(res, 200, state());
  } catch (error) {
    if (!res.writableEnded) send(res, 400, { error: error.message });
  }
});

server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use. Open ${origin} or close the other instance.` : error.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  console.log(`TikTok LIVE TTS Desk is open at ${origin}`);
  if (process.argv.includes('--open') && process.platform === 'win32') {
    const browser = spawn('explorer.exe', [origin], { detached: true, stdio: 'ignore' });
    browser.on('error', () => console.log(`Open ${origin} in Edge or Chrome.`));
    browser.unref();
  }
});
