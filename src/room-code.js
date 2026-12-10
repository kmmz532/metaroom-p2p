// 招待コード。読み間違えやすい I・O・0・1 を除いた 32 文字から 8 文字を選ぶ
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_PATTERN = /^[A-HJ-NP-Z2-9]{8}$/;

export function createRoomCode(random = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  return Array.from(random(8), (n) => ROOM_CODE_ALPHABET[n % 32]).join('');
}

export function normalizeRoomCode(value) {
  const code = String(value ?? '').trim().toUpperCase();
  return ROOM_CODE_PATTERN.test(code) ? code : null;
}

// 招待リンクの #join=<コード> を読む。該当しなければ null
export function parseInviteHash(hash) {
  const match = /^#join=([A-HJ-NP-Z2-9]{8})$/.exec(hash ?? '');
  return match ? match[1] : null;
}

export function inviteUrl({ origin, pathname }, code) {
  return origin + pathname + '#join=' + code;
}
