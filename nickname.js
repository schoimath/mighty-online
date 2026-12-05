// Compare what the prefix looks like, but preserve the spelling of accepted names.
// The Auth database trigger uses the same NFKC and invisible-character rules.
export const reservedNameMessage = 'AI로 시작하는 닉네임은 AI 선수 전용입니다. 다른 닉네임을 입력해 주세요.';
export function reservedNickname(name) {
  return typeof name === 'string' && /^ai/i.test(name.normalize('NFKC')
    .replace(/[\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff]/gu,'').trimStart());
}
export function nicknameError(name) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 16) return '닉네임은 1~16자로 입력해 주세요.';
  return reservedNickname(name) ? reservedNameMessage : '';
}
