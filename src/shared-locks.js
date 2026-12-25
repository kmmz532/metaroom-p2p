// Host-authoritative leases. A lock is advisory until the operation uses acquire().
export class SharedLocks {
  constructor({ broadcast, sendHost, isHost, self }) {
    Object.assign(this, { broadcast, sendHost, isHost, self });
    this.locks = new Map();
    this.waiting = new Map();
    this.serial = 0;
    this.renewed = new Map();
  }
  valid(key) {
    return typeof key === 'string' && /^[a-z0-9.:-]{1,80}$/.test(key);
  }
  owner(key) {
    const lock = this.locks.get(key);
    // 期限切れは tick() を待たずに空きとして扱う（tick の呼び忘れで永久に塞がない）
    if (!lock || (lock.until !== undefined && lock.until <= performance.now())) return null;
    return lock.owner || null;
  }
  publish(key, owner) {
    if (owner) this.locks.set(key, { owner, until: performance.now() + 30000 });
    else this.locks.delete(key);
    this.broadcast({ type: 'lock-state', key, owner });
  }
  acquire(key) {
    if (!this.valid(key)) return Promise.resolve(false);
    if (!this.self()) return Promise.resolve(true);
    if (this.isHost()) return Promise.resolve(this.request(key, this.self()));
    // 同じキーの取得待ちがすでにあるときは、その結果を共有する（即座に失敗にしない）
    if (this.waiting.has(key)) return this.waiting.get(key).promise;
    let resolve;
    const promise = new Promise((r) => (resolve = r));
    const token = ++this.serial;
    const timer = setTimeout(() => {
      this.waiting.delete(key);
      resolve(false);
    }, 3000);
    this.waiting.set(key, { token, resolve, timer, promise });
    try {
      this.sendHost({ type: 'lock-request', key, token });
    } catch {
      clearTimeout(timer);
      this.waiting.delete(key);
      resolve(false);
    }
    return promise;
  }
  request(key, id) {
    const old = this.owner(key);
    if (old && old !== id) return false;
    this.publish(key, id);
    return true;
  }
  renew(key) {
    if (!this.self() || this.owner(key) !== this.self()) return;
    const now = performance.now();
    if (now - (this.renewed.get(key) || 0) < 10000) return;
    this.renewed.set(key, now);
    if (this.isHost()) {
      const v = this.locks.get(key);
      if (v) v.until = now + 30000;
    } else this.sendHost({ type: 'lock-renew', key });
  }
  release(key) {
    this.renewed.delete(key);
    // 取得待ちの間に手放したら待ちを取り消す。後から許可が届いた場合は
    // receive の lock-result 処理が改めて解放を送る
    const waiting = this.waiting.get(key);
    if (waiting) {
      clearTimeout(waiting.timer);
      this.waiting.delete(key);
      waiting.resolve(false);
    }
    if (this.isHost()) {
      if (this.owner(key) === this.self()) this.publish(key, null);
    } else this.sendHost({ type: 'lock-release', key });
  }
  receive(c, m) {
    if (!['lock-request', 'lock-release', 'lock-state', 'lock-result', 'lock-renew'].includes(m.type)) return false;
    if (!this.valid(m.key)) return true;
    const key = m.key;
    if (this.isHost()) {
      if (m.type === 'lock-request' && Number.isSafeInteger(m.token)) {
        const ok = this.request(key, c.peer);
        c.send({ type: 'lock-result', key, token: m.token, ok });
      } else if (m.type === 'lock-release' && this.owner(key) === c.peer) this.publish(key, null);
      else if (m.type === 'lock-renew' && this.owner(key) === c.peer)
        this.locks.get(key).until = performance.now() + 30000;
    } else if (m.type === 'lock-state') {
      if (typeof m.owner === 'string') this.locks.set(key, { owner: m.owner });
      else if (m.owner === null) this.locks.delete(key);
    } else if (m.type === 'lock-result') {
      const p = this.waiting.get(key);
      if (p && p.token === m.token) {
        clearTimeout(p.timer);
        this.waiting.delete(key);
        p.resolve(m.ok === true);
      } else if (m.ok === true) this.release(key);
    }
    return true;
  }
  initial(c) {
    for (const key of this.locks.keys()) {
      const owner = this.owner(key); // 期限切れを新しい参加者に渡さない
      if (owner) c.send({ type: 'lock-state', key, owner });
    }
  }
  drop(id) {
    if (this.isHost()) for (const [key, v] of this.locks) if (v.owner === id) this.publish(key, null);
  }
  tick() {
    if (this.isHost()) for (const [key, v] of this.locks) if (v.until <= performance.now()) this.publish(key, null);
  }
  reset() {
    for (const p of this.waiting.values()) {
      clearTimeout(p.timer);
      p.resolve(false);
    }
    this.waiting.clear();
    this.locks.clear();
    this.renewed.clear();
  }
}
