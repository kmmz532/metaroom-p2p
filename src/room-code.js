// 招待コード。読み間違えやすい I・O・0・1 を除いた 32 文字から 8 文字を選ぶ
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_PATTERN = /^[A-HJ-NP-Z2-9]{8}$/;

export function createRoomCode(random = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  return Array.from(random(8), (n) => ROOM_CODE_ALPHABET[n % 32]).join('');
}

export function normalizeRoomCode(value) {
  // 手入力では小文字・空白・区切りのハイフンが混ざりうる
  const code = String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]/g, '');
  return ROOM_CODE_PATTERN.test(code) ? code : null;
}

// 招待リンクの #join=<コード> を読む。該当しなければ null。
// 小文字のコードや、ほかの項目と並んだ #foo=1&join=<コード> も読む
export function parseInviteHash(hash) {
  const match = /(?:^#|&)join=([A-Za-z0-9]{8})(?:&|$)/.exec(hash ?? '');
  return match ? normalizeRoomCode(match[1]) : null;
}

export function inviteUrl({ origin, pathname }, code) {
  const normalized = normalizeRoomCode(code);
  if (!normalized || typeof origin !== 'string' || typeof pathname !== 'string')
    throw RangeError('招待リンクを作れません');
  return origin + pathname + '#join=' + normalized;
}
