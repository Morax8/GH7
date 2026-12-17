// ==============================================
// FILE: src/models/incidentModel.js (CRUD laporan darurat)
// ==============================================
// CREATE: laporan darurat dikirim app setiap AI selesai menganalisis.
// READ  : daftar laporan milik satu instalasi, dipakai layar Riwayat.
// UPDATE: user mengubah catatan tindak lanjut & status penanganan.
// DELETE: hapus satu laporan, atau semua lewat "Hapus semua data saya".
//
// App menyimpan laporan di Room (offline-first) lalu mengirim perubahan
// lewat WorkManager. Konflik diselesaikan dengan "yang paling baru menang"
// berdasarkan updated_at yang dibuat di HP saat perubahan terjadi.
//
// Pemilik laporan = owner_hash (SHA-256 token instalasi, lihat
// src/security/auth.js). Kolom device_id hanya untuk laporan dari APK lama
// (sebelum ada token); laporan itu tidak bisa dibaca lewat API.

const { pool } = require('../config/database');

const STATUSES = ['ONGOING', 'RESOLVED'];

const COLUMNS = `client_id, created_at, updated_at, report, instruction, state, note, status,
    hospital_name, hospital_phone, latitude, longitude`;

/**
 * Perubahan skema yang aman dijalankan berulang (hanya menambah). Dipanggil
 * saat server start, jadi database tidak perlu dimigrasi manual.
 */
async function ensureIncidentSchema() {
    await pool.query(`ALTER TABLE incidents ADD COLUMN IF NOT EXISTS owner_hash TEXT NULL`);
    await pool.query(`ALTER TABLE incidents ALTER COLUMN device_id DROP NOT NULL`);
    await pool.query(`ALTER TABLE incidents ADD COLUMN IF NOT EXISTS note TEXT NULL`);
    await pool.query(
        `ALTER TABLE incidents ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'ONGOING'`
    );
    await pool.query(
        `ALTER TABLE incidents ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
    );
    await pool.query(
        `CREATE INDEX IF NOT EXISTS incidents_owner_idx ON incidents (owner_hash, created_at DESC)`
    );
}

// Simpan laporan baru. client_id dipakai sebagai kunci supaya retry
// (misal koneksi putus lalu dikirim ulang) tidak bikin data dobel.
// Update saat konflik hanya boleh oleh pemilik yang sama, supaya laporan
// orang lain tidak bisa ditimpa dengan menebak client_id.
async function createIncident({
    clientId,
    ownerHash = null,
    deviceId = null,
    report,
    instruction = null,
    state = null,
    note = null,
    status = 'ONGOING',
    createdAt = null,
    updatedAt = null,
    hospitalName = null,
    hospitalPhone = null,
    latitude = null,
    longitude = null,
}) {
    // Laporan yang dibuat saat offline dikirim belakangan; createdAt dari HP
    // menjaga urutan Riwayat tetap sesuai waktu kejadian.
    const { rows } = await pool.query(
        `INSERT INTO incidents
            (client_id, owner_hash, device_id, report, instruction, state, note, status,
             created_at, updated_at, hospital_name, hospital_phone, latitude, longitude)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8,
                 COALESCE($9::timestamptz, NOW()), COALESCE($10::timestamptz, NOW()), $11, $12, $13, $14)
         ON CONFLICT (client_id) DO UPDATE SET
            report = EXCLUDED.report,
            instruction = COALESCE(EXCLUDED.instruction, incidents.instruction),
            state = COALESCE(EXCLUDED.state, incidents.state),
            hospital_name = COALESCE(EXCLUDED.hospital_name, incidents.hospital_name),
            hospital_phone = COALESCE(EXCLUDED.hospital_phone, incidents.hospital_phone),
            latitude = COALESCE(EXCLUDED.latitude, incidents.latitude),
            longitude = COALESCE(EXCLUDED.longitude, incidents.longitude),
            note = CASE WHEN EXCLUDED.updated_at >= incidents.updated_at
                        THEN EXCLUDED.note ELSE incidents.note END,
            status = CASE WHEN EXCLUDED.updated_at >= incidents.updated_at
                          THEN EXCLUDED.status ELSE incidents.status END,
            updated_at = GREATEST(EXCLUDED.updated_at, incidents.updated_at)
         WHERE incidents.owner_hash IS NOT DISTINCT FROM EXCLUDED.owner_hash
           AND incidents.device_id IS NOT DISTINCT FROM EXCLUDED.device_id
         RETURNING ${COLUMNS}`,
        [clientId, ownerHash, deviceId, report, instruction, state, note, status,
         createdAt, updatedAt, hospitalName, hospitalPhone, latitude, longitude]
    );
    // Kosong = client_id sudah dipakai pemilik lain.
    return rows[0] || null;
}

// Ambil laporan milik satu instalasi, terbaru dulu.
async function listIncidents({ ownerHash, limit = 50 }) {
    const { rows } = await pool.query(
        `SELECT ${COLUMNS}
         FROM incidents
         WHERE owner_hash = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [ownerHash, limit]
    );
    return rows;
}

/**
 * Ubah catatan & status satu laporan (UPDATE).
 *
 * Yang paling baru menang: perubahan hanya dipakai kalau [updatedAt] dari HP
 * tidak lebih lama dari yang tersimpan. Hasilnya selalu baris terbaru di
 * server, jadi app bisa langsung menyamakan datanya.
 *
 * @returns {{ row: object, applied: boolean } | null} null kalau laporan
 *   tidak ada atau bukan milik pemilik ini.
 */
async function updateIncident({ ownerHash, clientId, note, status, updatedAt }) {
    const { rows } = await pool.query(
        `UPDATE incidents
            SET note = $3, status = $4, updated_at = $5
          WHERE client_id = $1 AND owner_hash = $2 AND updated_at <= $5
          RETURNING ${COLUMNS}`,
        [clientId, ownerHash, note, status, updatedAt]
    );
    if (rows[0]) return { row: rows[0], applied: true };

    const current = await pool.query(
        `SELECT ${COLUMNS} FROM incidents WHERE client_id = $1 AND owner_hash = $2`,
        [clientId, ownerHash]
    );
    return current.rows[0] ? { row: current.rows[0], applied: false } : null;
}

// Hapus satu laporan. true kalau ada yang terhapus.
async function deleteIncident({ ownerHash, clientId }) {
    const { rowCount } = await pool.query(
        `DELETE FROM incidents WHERE client_id = $1 AND owner_hash = $2`,
        [clientId, ownerHash]
    );
    return rowCount > 0;
}

// Hapus semua laporan milik satu instalasi. Mengembalikan jumlah baris.
async function deleteIncidents({ ownerHash }) {
    const { rowCount } = await pool.query(`DELETE FROM incidents WHERE owner_hash = $1`, [ownerHash]);
    return rowCount;
}

module.exports = {
    STATUSES,
    ensureIncidentSchema,
    createIncident,
    listIncidents,
    updateIncident,
    deleteIncident,
    deleteIncidents,
};
