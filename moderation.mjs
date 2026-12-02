const shortEnglish = new Set([
  'hi', 'hey', 'hello', 'good morning', 'good night', 'good evening', 'yes', 'no', 'okay', 'ok',
  'thanks', 'thank you', 'welcome', 'sorry', 'nice', 'great', 'wow', 'sweet', 'awesome', 'amazing',
  'cool', 'good game', 'gg', 'let us go', 'lets go', 'that is cool', 'well done', 'love it', 'how are you',
  'see you', 'bye', 'good luck', 'have fun', 'good job', 'nice work', 'hello there', 'hey there',
  'hi there', 'first', 'same', 'true', 'so cool', 'so funny', 'good stream', 'nice stream', 'happy birthday'
]);

export const starterWords = ['fuck', 'shit', 'bitch', 'asshole', 'cunt', 'motherfucker', 'dickhead', 'bastard'];

function normalize(text) {
  return text.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/[’‘]/g, "'");
}

function moderationText(text) {
  return normalize(text).toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/[аαеεіιоοрρсϲхκуѕһ]/gu, letter => ({
      а:'a', α:'a', е:'e', ε:'e', і:'i', ι:'i', о:'o', ο:'o', р:'p', ρ:'p',
      с:'c', ϲ:'c', х:'x', κ:'k', у:'y', ѕ:'s', һ:'h'
    })[letter])
    .replace(/[013457@$]/g, char => ({'0':'o','1':'i','3':'e','4':'a','5':'s','7':'t','@':'a','$':'s'})[char]);
}

function sound(text) {
  return text.replace(/^(kn|gn|pn|wr)/, pair => pair[1])
    .replace(/ph/g, 'f').replace(/gh(?=t)/g, '').replace(/ck|qu|q/g, 'k')
    .replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k').replace(/z/g, 's')
    .replace(/v/g, 'f').replace(/x/g, 'ks').replace(/e$/, '')
    .replace(/[aeiouy]+/g, 'a').replace(/(.)\1+/g, '$1');
}

export function compileBlocklist(words) {
  return words.map(word => {
    const parts = moderationText(word).match(/[a-z0-9]+/g) ?? [];
    const compact = parts.join('');
    return { compact, parts, phonetic: compact.length >= 3 ? sound(compact) : '' };
  }).filter(word => word.compact);
}

function isBlocked(text, rules) {
  const parts = moderationText(text).match(/[a-z0-9]+/g) ?? [];
  return rules.some(rule => parts.some((part, index) => {
    let joined = '';
    for (let end = index; end < Math.min(parts.length, index + rule.compact.length + 2); end++) {
      joined += parts[end];
      const collapsed = joined.replace(/(.)\1+/g, '$1');
      if (joined === rule.compact || collapsed === rule.compact.replace(/(.)\1+/g, '$1')) return true;
      if (rule.compact.length >= 4 && ['s', 'es', 'ing', 'ed', 'er', 'ers'].some(suffix => joined === rule.compact + suffix)) return true;
      if (!rule.phonetic) continue;
      const singleWord = end === index;
      const phraseLength = end - index + 1 === rule.parts.length;
      if ((singleWord || phraseLength) && sound(joined) === rule.phonetic) return true;
    }
    return false;
  }));
}

export function judgeChat(raw, viewer, settings, voices, blocked, detect) {
  if (settings.followers && !viewer.follower) return { reason: 'Follower status required' };
  if (settings.subscribers && !viewer.subscriber) return { reason: 'Subscriber status required' };
  if (typeof raw !== 'string' || raw.length > 280) return { reason: 'Message too long' };
  let body = normalize(raw).trim();
  let voiceId = settings.defaultVoice;
  const command = /^!voice\s+([a-z0-9-]+)\s+(.+)$/is.exec(body);
  if (command) { [, voiceId, body] = command; voiceId = voiceId.toLowerCase(); }
  else if (body.startsWith('!')) return { reason: 'Use !voice followed by a voice ID and message' };
  const voice = voices.find(item => item.id === voiceId);
  if (!voice) return { reason: 'Unknown voice' };
  if (voice.subscriber && !viewer.subscriber) return { reason: 'Voice reserved for subscribers' };
  if (/https?:|www\.|[a-z0-9-]+\.(?:com|net|org|gg|io|co)\b/i.test(body)) return { reason: 'Link blocked' };
  if (isBlocked(body, blocked)) return { reason: 'Blocked word or sound-alike' };
  if (/[^\x00-\x7f\p{P}\p{Z}\p{Extended_Pictographic}\uFE0F]/u.test(body)) return { reason: 'Unsupported script or characters' };
  const text = body.replace(/[^a-z0-9 .,?!'\-]/gi, ' ').replace(/\s+/g, ' ').trim();
  const sample = text.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!shortEnglish.has(sample)) {
    const ranks = sample.length >= 12 ? detect?.(sample) : null;
    if (ranks?.[0]?.[0] !== 'eng' || (ranks[1] && ranks[0][1] - ranks[1][1] < 0.06)) {
      return { reason: 'English could not be verified' };
    }
  }
  return { text, voiceId };
}

export function getViewer(event) {
  const user = event.user ?? {};
  const identity = event.userIdentity ?? {};
  const follow = user.followInfo?.followStatus ?? user.followStatus ?? event.followInfo?.followStatus ?? event.followRole;
  const id = String(user.id || user.idStr || event.userId || '');
  return {
    key: id && id !== '0' ? id : String(user.displayId || event.uniqueId || '').toLowerCase(),
    name: String(user.displayId || event.uniqueId || 'viewer').slice(0, 60),
    follower: user.isFollower === true || identity.isFollower === true || [1, 2, '1', '2'].includes(follow),
    subscriber: identity.isSubscribedToAnchor === true || user.isSubscribe === true ||
      user.subscribeInfo?.isSubscribe === true || event.isSubscriber === true
  };
}
