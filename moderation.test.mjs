import assert from 'node:assert/strict';
import test from 'node:test';
import { compileBlocklist, getViewer, judgeChat, starterWords } from './moderation.mjs';

const settings = { followers: true, subscribers: false, defaultVoice: 'system' };
const voices = [{ id: 'system' }, { id: 'studio', subscriber: true }];
const blocked = compileBlocklist([...starterWords, 'spoiler alert', 'knight']);
const follower = { follower: true };
const judge = (text, viewer = follower, detect) => judgeChat(text, viewer, settings, voices, blocked, detect);

test('requires a follower before evaluating the message', () => {
  assert.equal(judge('Hello there!', {}).reason, 'Follower status required');
  assert.equal(judge('Hello there!').text, 'Hello there!');
  assert.equal(judgeChat('Hello', follower, { ...settings, subscribers: true }, voices, blocked).reason, 'Subscriber status required');
});

test('subscriber voices require explicit verification and only the message is spoken', () => {
  assert.equal(judge('!voice studio Hello there!').reason, 'Voice reserved for subscribers');
  assert.deepEqual(judge('!voice STUDIO Hello there!', { ...follower, subscriber: true }), { text: 'Hello there!', voiceId: 'studio' });
  assert.equal(judge('!voice missing Hello there!').reason, 'Unknown voice');
});

test('blocks alternate spellings, phrases, inserted punctuation and sound-alikes', () => {
  for (const message of ['That was sh1t', 's.h.i.t', 's h i t', 's\u200bhit', 'shiiiiit', 'І hate this shіt', 'fuk', 'spoiler! alert', 'good night']) {
    assert.equal(judge(message).reason, 'Blocked word or sound-alike', message);
  }
  assert.equal(judge('Hello there! https://example.com').reason, 'Link blocked');
});

test('rejects unsupported scripts, uncertain language and ambiguous scores', () => {
  assert.equal(judge('こんにちは').reason, 'Unsupported script or characters');
  assert.equal(judge('hola').reason, 'English could not be verified');
  assert.equal(judge('Hola a todos, bienvenidos', follower, () => [['spa', 1], ['eng', .9]]).reason, 'English could not be verified');
  assert.equal(judge('This could be English', follower, () => [['eng', 1], ['fra', .98]]).reason, 'English could not be verified');
  assert.equal(judge('This is a longer English message', follower, () => [['eng', 1], ['fra', .8]]).voiceId, 'system');
});

test('room roles are derived from structured TikTok fields', () => {
  assert.deepEqual(getViewer({ user: { id: '123', displayId: 'Tess', followInfo: { followStatus: '2' }, subscribeInfo: { isSubscribe: true } } }),
    { key: '123', name: 'Tess', follower: true, subscriber: true });
  const unknown = getViewer({ user: { id: '456', displayId: 'fake_subscriber', isSubscribe: 'true', followStatus: '0' } });
  assert.equal(unknown.follower, false);
  assert.equal(unknown.subscriber, false);
});
