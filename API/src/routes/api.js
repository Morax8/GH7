// FILE: src/routes/api.js (Route HTTP untuk Testing)

const express = require("express");
const {
  getAllHospitals,
  getNearbyHospitals,
} = require("../models/hospitalModel");
const {
  STATUSES,
  createIncident,
  listIncidents,
  updateIncident,
  deleteIncident,
  deleteIncidents,
} = require("../models/incidentModel");
const { analyzeEmergency } = require("../services/aiService");
const {
  ownerFromRequest,
  requireOwner,
  requireAdmin,
} = require("../security/auth");

const router = express.Router();

// Tanggal ISO dari app; null kalau kosong/tidak valid.
function validDate(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// ENDPOINT 1: HEALTH CHECK

// GET /api/health - Buat cek server hidup
router.get("/health", (req, res) => {
  res.json({
    status: "OK",
    timestamp: new Date().toISOString(),
    service: "Emergency Dispatcher",
  });
});

// ENDPOINT 2: TEST GEMINI (tanpa Socket.IO)

// POST /api/test-gemini - Buat test Gemini pake HTTP (biar gampang)
// Khusus pengembang: butuh header x-admin-key = ADMIN_KEY. Tanpa ADMIN_KEY di
// env, endpoint ini 404 supaya orang luar tidak bisa menghabiskan kuota Gemini.
router.post("/test-gemini", requireAdmin, async (req, res) => {
  try {
    const { text } = req.body;

    if (!text) {
      return res.status(400).json({ error: "Text is required" });
    }

    const result = await analyzeEmergency(text);
    res.json(result);
  } catch (error) {
    console.error("❌ Test Gemini error:", error.message);
    res.status(500).json({ error: error.message });
  }
});

// ENDPOINT 3: LIST SEMUA RUMAH SAKIT

// GET /api/hospitals              -> semua RS di database
// GET /api/hospitals?lat=..&lng=.. -> hanya RS dalam radius lokasi itu
router.get("/hospitals", async (req, res) => {
  try {
    const { lat, lng } = req.query;
    const hasLocation = lat !== undefined || lng !== undefined;
    const latitude = parseFloat(lat);
    const longitude = parseFloat(lng);
    if (hasLocation && !(Number.isFinite(latitude) && Number.isFinite(longitude))) {
      return res.status(400).json({ error: "lat dan lng harus angka" });
    }

    const hospitals = hasLocation
      ? await getNearbyHospitals(latitude, longitude)
      : await getAllHospitals();
    res.json({
      total: hospitals.length,
      data: hospitals,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ENDPOINT 4: TEXT-TO-SPEECH (Edge TTS, suara natural)

// GET /api/tts?text=... -> stream audio MP3 (chunk dikirim begitu jadi)
// Dipakai MediaPlayer Android secara streaming biar suara cepat mulai.
function handleTts(text, res) {
  if (!text) {
    return res.status(400).json({ error: "Text is required" });
  }
  try {
    const { pipeAudioTo } = require("../services/ttsService");
    res.set("Content-Type", "audio/mpeg");
    pipeAudioTo(text, res);
  } catch (error) {
    console.error("❌ TTS error:", error.message);
    res.status(500).json({ error: error.message });
  }
}

router.get("/tts", (req, res) => handleTts(req.query.text, res));

// POST /api/tts - body { "text": "..." } -> audio MP3 (untuk testing manual)
router.post("/tts", (req, res) => handleTts(req.body.text, res));

// ENDPOINT 5: LIST MODEL GEMINI

// GET /api/models - Buat liat model Gemini yang tersedia
router.get("/models", requireAdmin, (req, res) => {
  const { AVAILABLE_MODELS } = require("../config/gemini");
  res.json({
    models: AVAILABLE_MODELS,
    count: AVAILABLE_MODELS.length,
  });
});

// ENDPOINT 6: CREATE LAPORAN DARURAT

// POST /api/incidents - Simpan satu laporan darurat (CREATE)
// Header: Authorization: Bearer <token instalasi>.
// APK lama (tanpa token) masih boleh mengirim deviceId; laporannya tersimpan
// tapi tidak bisa dibaca lewat API.
router.post("/incidents", async (req, res) => {
  try {
    const {
      clientId,
      deviceId,
      report,
      instruction,
      state,
      note,
      status,
      createdAt,
      updatedAt,
      hospitalName,
      hospitalPhone,
      latitude,
      longitude,
    } = req.body;

    const ownerHash = ownerFromRequest(req);
    if (!clientId || !report || (!ownerHash && !deviceId)) {
      return res
        .status(400)
        .json({ error: "clientId, report, dan token instalasi wajib diisi" });
    }
    if (status != null && !STATUSES.includes(status)) {
      return res.status(400).json({ error: "status tidak dikenal" });
    }

    const saved = await createIncident({
      clientId,
      ownerHash,
      deviceId: ownerHash ? null : deviceId,
      report,
      instruction,
      state,
      note: note ?? null,
      status: status ?? "ONGOING",
      createdAt: validDate(createdAt),
      updatedAt: validDate(updatedAt),
      hospitalName,
      hospitalPhone,
      latitude,
      longitude,
    });
    if (!saved) {
      return res.status(409).json({ error: "clientId sudah dipakai" });
    }
    res.status(201).json({ data: saved });
  } catch (error) {
    console.error("❌ Create incident error:", error.message);
    res.status(500).json({ error: "Gagal menyimpan laporan" });
  }
});

// ENDPOINT 7: READ LAPORAN DARURAT MILIK INSTALASI INI

// GET /api/incidents - Daftar laporan untuk layar Riwayat.
// Wajib token: tanpa token tidak ada yang bisa dibaca (dulu cukup tahu
// device_id, jadi riwayat & lokasi orang lain bisa diintip).
router.get("/incidents", requireOwner, async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 50, 100);
    const data = await listIncidents({ ownerHash: req.ownerHash, limit });
    res.json({ total: data.length, data });
  } catch (error) {
    console.error("❌ List incidents error:", error.message);
    res.status(500).json({ error: "Gagal mengambil riwayat" });
  }
});

// ENDPOINT 8: UBAH CATATAN & STATUS SATU LAPORAN (UPDATE)

// PATCH /api/incidents/:clientId
// Body: { note, status: "ONGOING" | "RESOLVED", updatedAt: ISO 8601 }
// Yang paling baru menang: kalau data di server lebih baru dari updatedAt,
// perubahan diabaikan dan server mengembalikan versinya (applied: false).
router.patch("/incidents/:clientId", requireOwner, async (req, res) => {
  try {
    const { note, status, updatedAt } = req.body || {};
    const when = validDate(updatedAt);
    if (!STATUSES.includes(status) || !when) {
      return res
        .status(400)
        .json({ error: "status (ONGOING/RESOLVED) dan updatedAt wajib diisi" });
    }
    const cleanNote = typeof note === "string" && note.trim() ? note.trim().slice(0, 1000) : null;

    const result = await updateIncident({
      ownerHash: req.ownerHash,
      clientId: req.params.clientId,
      note: cleanNote,
      status,
      updatedAt: when,
    });
    if (!result) return res.status(404).json({ error: "Laporan tidak ditemukan" });
    res.json({ applied: result.applied, data: result.row });
  } catch (error) {
    console.error("❌ Update incident error:", error.message);
    res.status(500).json({ error: "Gagal mengubah laporan" });
  }
});

// ENDPOINT 9: HAPUS SATU LAPORAN

// DELETE /api/incidents/:clientId - 404 juga dianggap berhasil oleh app
// (laporannya memang sudah tidak ada).
router.delete("/incidents/:clientId", requireOwner, async (req, res) => {
  try {
    const deleted = await deleteIncident({
      ownerHash: req.ownerHash,
      clientId: req.params.clientId,
    });
    if (!deleted) return res.status(404).json({ error: "Laporan tidak ditemukan" });
    res.json({ deleted: 1 });
  } catch (error) {
    console.error("❌ Delete incident error:", error.message);
    res.status(500).json({ error: "Gagal menghapus laporan" });
  }
});

// ENDPOINT 10: HAPUS SEMUA LAPORAN MILIK INSTALASI INI

// DELETE /api/incidents - dipanggil dari "Hapus semua data saya" di app.
router.delete("/incidents", requireOwner, async (req, res) => {
  try {
    const deleted = await deleteIncidents({ ownerHash: req.ownerHash });
    res.json({ deleted });
  } catch (error) {
    console.error("❌ Delete incidents error:", error.message);
    res.status(500).json({ error: "Gagal menghapus riwayat" });
  }
});

module.exports = router;
