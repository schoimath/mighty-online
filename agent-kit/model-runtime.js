// Private entropy for a single reviewed policy instance. The seed belongs to
// the runner and is never part of the S/P arguments or the public game state.
export function modelRuntime(seed = crypto.getRandomValues(new Uint32Array(1))[0]) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new RangeError('Expected an unsigned 32-bit model runtime seed.');
  }
  let state = seed;
  function word() {
    state = (state + 0x9e3779b9) >>> 0;
    let x = Math.imul(state ^ (state >>> 16), 0x85ebca6b);
    x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
    return (x ^ (x >>> 16)) >>> 0;
  }
  const math = Object.create(Math);
  Object.defineProperty(math, 'random', {value:() => (word() * 0x200000 + (word() >>> 11)) / 2 ** 53});
  function getRandomValues(array) {
    if (!ArrayBuffer.isView(array) || !/^\[object (?:Uint8Clamped|(?:Uint|Int)(?:8|16|32)|Big(?:Uint|Int)64)Array\]$/.test(Object.prototype.toString.call(array))) {
      throw new TypeError('Expected an integer typed array.');
    }
    if (array.byteLength > 65536) throw new RangeError('A random draw must be at most 65536 bytes.');
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    let random;
    for (let i = 0; i < bytes.length; i++) {
      if (i % 4 === 0) random = word();
      bytes[i] = random & 255;
      random >>>= 8;
    }
    return array;
  }
  function randomUUID() {
    const bytes = getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
  }
  const localCrypto = {getRandomValues, randomUUID, subtle:globalThis.crypto?.subtle};
  const localGlobal = Object.create(globalThis);
  Object.defineProperties(localGlobal, {
    Math:{value:math}, crypto:{value:localCrypto}, globalThis:{value:localGlobal}, self:{value:localGlobal},
  });
  return {Math:math, crypto:localCrypto, globalThis:localGlobal, self:localGlobal};
}
