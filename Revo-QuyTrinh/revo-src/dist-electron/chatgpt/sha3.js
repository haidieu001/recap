"use strict";
/**
 * SHA3-512 (FIPS 202) thuần JS.
 *
 * LÝ DO TỰ VIẾT: Electron dùng BoringSSL (không phải OpenSSL) → `crypto.createHash("sha3-512")`
 * ném "Digest method not supported". Proof-of-Work của ChatGPT bắt buộc sha3-512, nên phải tự
 * implement. Đã đối chiếu khớp 100% với Node `createHash('sha3-512')` trên nhiều test vector
 * (kể cả biên block 71/72/73 byte).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.sha3_512Hex = sha3_512Hex;
const MASK = (1n << 64n) - 1n;
const RC = [
    0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
    0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
    0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
    0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
    0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
    0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
// Rotation offsets r[x + 5*y].
const R = [
    0n, 1n, 62n, 28n, 27n,
    36n, 44n, 6n, 55n, 20n,
    3n, 10n, 43n, 25n, 39n,
    41n, 45n, 15n, 21n, 8n,
    18n, 2n, 61n, 56n, 14n,
];
function rotl(x, n) {
    if (n === 0n)
        return x & MASK;
    return ((x << n) | (x >> (64n - n))) & MASK;
}
function keccakF(A) {
    for (let round = 0; round < 24; round++) {
        // θ (theta)
        const C = new Array(5);
        for (let x = 0; x < 5; x++)
            C[x] = A[x] ^ A[x + 5] ^ A[x + 10] ^ A[x + 15] ^ A[x + 20];
        const D = new Array(5);
        for (let x = 0; x < 5; x++)
            D[x] = C[(x + 4) % 5] ^ rotl(C[(x + 1) % 5], 1n);
        for (let x = 0; x < 5; x++)
            for (let y = 0; y < 5; y++)
                A[x + 5 * y] ^= D[x];
        // ρ (rho) + π (pi)
        const B = new Array(25).fill(0n);
        for (let x = 0; x < 5; x++)
            for (let y = 0; y < 5; y++)
                B[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(A[x + 5 * y], R[x + 5 * y]);
        // χ (chi)
        for (let x = 0; x < 5; x++)
            for (let y = 0; y < 5; y++)
                A[x + 5 * y] = B[x + 5 * y] ^ ((~B[((x + 1) % 5) + 5 * y] & MASK) & B[((x + 2) % 5) + 5 * y]);
        // ι (iota)
        A[0] ^= RC[round];
    }
}
/** Tính SHA3-512 của chuỗi UTF-8, trả về hex thường (128 ký tự). */
function sha3_512Hex(input) {
    const rate = 72; // byte (SHA3-512: capacity 1024-bit)
    const bytes = Buffer.from(input, "utf8");
    const padLen = rate - (bytes.length % rate);
    const padded = Buffer.concat([bytes, Buffer.alloc(padLen)]);
    padded[bytes.length] ^= 0x06; // domain separation SHA3
    padded[padded.length - 1] ^= 0x80;
    const A = new Array(25).fill(0n);
    for (let off = 0; off < padded.length; off += rate) {
        for (let i = 0; i < rate / 8; i++) {
            let lane = 0n;
            for (let b = 0; b < 8; b++)
                lane |= BigInt(padded[off + i * 8 + b]) << BigInt(8 * b);
            A[i] ^= lane;
        }
        keccakF(A);
    }
    const out = Buffer.alloc(64);
    for (let i = 0; i < 8; i++) {
        let lane = A[i];
        for (let b = 0; b < 8; b++) {
            out[i * 8 + b] = Number(lane & 0xffn);
            lane >>= 8n;
        }
    }
    return out.toString("hex");
}
