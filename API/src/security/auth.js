// ==============================================
// FILE: src/security/auth.js (Identitas instalasi & kunci admin)
// ==============================================
// Tanpa login. Setiap instalasi app membuat token acak 32 byte sendiri
// (64 karakter hex) dan menyimpannya terenkripsi di HP. Token dikirim lewat
// header `Authorization: Bearer <token>`.
//
// Server TIDAK menyimpan token-nya, hanya SHA-256 dari token (owner_hash).
// Jadi:
// - Riwayat hanya bisa dibaca oleh pemegang token (bukan lagi siapa saja yang
//   tahu device_id).
// - Kalau database bocor, token tetap tidak bisa dipakai karena hash tidak
//   bisa dibalik.

const crypto = require('crypto');

const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Ambil owner_hash dari header Authorization. Mengembalikan null kalau header
 * tidak ada atau formatnya salah (token pendek/tebakan ditolak).
 */
function ownerFromRequest(req) {
    const header = req.get('authorization') || '';
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (!match) return null;
    const token = match[1].trim().toLowerCase();
    if (!TOKEN_PATTERN.test(token)) return null;
    return crypto.createHash('sha256').update(token).digest('hex');
}

/** Middleware: wajib token instalasi yang valid. */
function requireOwner(req, res, next) {
    const ownerHash = ownerFromRequest(req);
    if (!ownerHash) {
        return res.status(401).json({ error: 'Token instalasi tidak valid' });
    }
    req.ownerHash = ownerHash;
    next();
}

/**
 * Middleware untuk endpoint khusus pengembang (test Gemini, daftar model).
 * Kalau ADMIN_KEY tidak diset, endpoint dianggap tidak ada (404), jadi di
 * server produksi endpoint ini mati secara default.
 */
function requireAdmin(req, res, next) {
    const adminKey = process.env.ADMIN_KEY;
    if (!adminKey) return res.status(404).json({ error: 'Not found' });

    const given = Buffer.from(req.get('x-admin-key') || '');
    const expected = Buffer.from(adminKey);
    const ok = given.length === expected.length && crypto.timingSafeEqual(given, expected);
    if (!ok) return res.status(403).json({ error: 'Forbidden' });
    next();
}

module.exports = { ownerFromRequest, requireOwner, requireAdmin };
