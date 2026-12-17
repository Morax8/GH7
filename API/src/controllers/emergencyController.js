// src/controllers/emergencyController.js

// ==============================================
// FILE: emergencyController.js (LOGIKA UTAMA APLIKASI)
// ==============================================

// Import service untuk buat manggil AI
const { analyzeEmergency } = require('../services/aiService');

// Import model untuk mengakses database rumah sakit 
const { findNearestHospital } = require('../models/hospitalModel');

// Sintesis suara dimulai dari sini (bukan nunggu HP minta), biar latensi
// Edge TTS jalan barengan sama pengiriman event ke HP.
const { startSynthesis } = require('../services/ttsService');

// NOMOR DEMO: semua panggilan darurat diarahkan ke sini, bukan ke nomor RS
// asli — aplikasi menelepon OTOMATIS, jadi RS beneran jangan sampai kena saat
// testing. Sebelum dipakai sungguhan, kosongkan supaya balik ke nomor RS asli.
const DEMO_PHONE = process.env.DEMO_PHONE || '08119711322';

// ==============================================
// SESSION STORAGE (Penyimpanan sementara di memori)
// ==============================================

const userSessions = new Map();

// ==============================================
// FUNGSI HANDLE PESAN DARURAT
// ==============================================

/** Batas panjang ringkasan profil medis dari app (cukup untuk daftar kondisi). */
const MAX_MEDICAL_PROFILE_CHARS = 600;

/**
 * Normalisasi payload "user-message".
 * - APK lama mengirim string mentah.
 * - APK baru mengirim { text, forSelf, medicalProfile }.
 * medicalProfile hanya dipakai kalau laporan untuk diri sendiri.
 */
function parseUserMessage(payload) {
    if (typeof payload === 'string') {
        return { text: payload, forSelf: null, medicalProfile: null };
    }
    if (!payload || typeof payload !== 'object' || typeof payload.text !== 'string') {
        return { text: '', forSelf: null, medicalProfile: null };
    }
    const forSelf = typeof payload.forSelf === 'boolean' ? payload.forSelf : null;
    let medicalProfile = null;
    if (forSelf === true && typeof payload.medicalProfile === 'string') {
        medicalProfile = payload.medicalProfile.trim().slice(0, MAX_MEDICAL_PROFILE_CHARS) || null;
    }
    return { text: payload.text, forSelf, medicalProfile };
}

/**
 * @param {Object} socket - Objek socket.io untuk komunikasi real-time
 * @param {string|Object} payload - Teks laporan, atau { text, forSelf, medicalProfile }
 */
async function handleEmergencyMessage(socket, payload) {
    // get userId
    const userId = socket.id;
    // Profil medis SENGAJA tidak pernah di-log dan tidak disimpan di riwayat
    // sesi maupun database: hanya ikut ke prompt untuk pesan ini.
    const { text, forSelf, medicalProfile } = parseUserMessage(payload);
    if (!text.trim()) {
        socket.emit('error', { message: 'Laporan kosong. Silakan ulangi.' });
        return;
    }

    // for debugging jdi gw buat console log di terminal
    console.log(`🔄 [${userId}] START handleEmergencyMessage`);
    console.log(`📨 [${userId}] Text received:`, text);
    
    // Inisialisasi session user if not exist
    if (!userSessions.has(userId)) {
        console.log(`🆕 [${userId}] Creating new session`);
        userSessions.set(userId, { 
            history: [],          
            location: null,       
            district: null        
        });
    }
    
    // Ambil data session user dari Map 
    const session = userSessions.get(userId);
    console.log(`📊 [${userId}] Session history length:`, session.history.length);
    
    try {
    // Call Gemini AI 
        console.log(`🤖 [${userId}] Calling analyzeEmergency...`);
        
        const aiResponse = await analyzeEmergency(text, session.history, { forSelf, medicalProfile });
        
        console.log(`✅ [${userId}] analyzeEmergency success!`);
        console.log(`📦 [${userId}] AI Response:`, JSON.stringify(aiResponse, null, 2));
        
    // Save history 
        session.history.push({ user: text, ai: aiResponse });
        console.log(`📚 [${userId}] History updated, now:`, session.history.length);
        
    // cek AI need location apa ngga
        // Hanya minta lokasi kalau sesi BELUM punya lokasi; kalau sudah ada,
        // lanjut ke pencarian RS supaya tidak loop ask-location terus-menerus.
        if (aiResponse.need_location && !session.location) {
            console.log(`📍 [${userId}] need_location = true, requesting location...`);
            
            startSynthesis(aiResponse.instruction);
            socket.emit('ask-location', {
                type: 'LOCATION_REQUEST',
                instruction: aiResponse.instruction,
                state: aiResponse.state
            });
            
            console.log(`✅ [${userId}] ask-location event emitted!`);
            return; 
        }
        
    // state checking w/ victim location
        if (aiResponse.state === 'CRITICAL' && session.location) {
            console.log(`🏥 [${userId}] CRITICAL and location exists, finding hospital...`);
            console.log(`📍 [${userId}] Location:`, session.location);
            
            // Pencarian dibatasi per wilayah Jabodetabek (lihat config/regions.js)
            const hospital = await findNearestHospital(
                session.location.latitude,
                session.location.longitude
            );
            
            if (hospital) {
                console.log(`🏥 [${userId}] Hospital found:`, hospital.name);
                console.log(`📞 [${userId}] Hospital phone:`, hospital.phone);
                
                const distance = `${Math.round(hospital.distance_km)} km`;

                // Teks yang dibacakan HP disusun di sini supaya sintesisnya
                // bisa dimulai sekarang juga (HP tinggal ambil hasilnya).
                //
                // Nama RS dan jaraknya SENGAJA tidak dibacakan: itu informasi
                // untuk mata, dan sudah tampil di kartu. Membacakannya menunda
                // panggilan beberapa detik di saat user sedang menekan dada.
                // Yang perlu didengar cuma "apa yang sedang terjadi".
                const speech = `${aiResponse.instruction} ` +
                    `Menghubungkan Anda ke rumah sakit terdekat sekarang.`;
                startSynthesis(speech);

                socket.emit('ai-response', {
                    ...aiResponse,
                    hospital: {
                        name: hospital.name,
                        // Nomor demo dipakai apa adanya biar yang tampil di kartu
                        // sama dengan yang benar-benar ditelepon (jangan sampai
                        // user lihat nomor RS tapi yang tersambung nomor lain).
                        phone: DEMO_PHONE || hospital.phone,
                        address: hospital.address,
                        distance: distance
                    },
                    action: 'DIAL_EMERGENCY',
                    speech: speech
                });
                
                console.log(`✅ [${userId}] ai-response with hospital emitted!`);
                return; 
            } else {
                // Di luar Jabodetabek atau tidak ada RS terdaftar dalam radius
                // wilayahnya: jangan diam saja, arahkan user ke 119 (PSC).
                // Sengaja TIDAK auto-dial supaya 119 asli tidak tertelepon saat testing.
                console.log(`⚠️ [${userId}] No hospital in range!`);
                const speech = `${aiResponse.instruction} ` +
                    `Tidak ada rumah sakit terdaftar di sekitar lokasi Anda. Segera telepon 119.`;
                startSynthesis(speech);
                socket.emit('ai-response', {
                    ...aiResponse,
                    instruction: speech,
                    speech: speech
                });
                return;
            }
        }
        
        // - State ASKING (belum cukup info) ATAU
        // - State CRITICAL tapi belum ada lokasi ATAU
        // - Tidak ada RS di database
        console.log(`📤 [${userId}] Sending normal ai-response...`);

        startSynthesis(aiResponse.instruction);
        socket.emit('ai-response', aiResponse);
        
        console.log(`✅ [${userId}] ai-response emitted!`);
        console.log(`📦 [${userId}] Response data:`, JSON.stringify(aiResponse, null, 2));
        
    } catch (error) {
        // ERROR HANDLING
        console.error(`❌ [${userId}] ERROR in handleEmergencyMessage:`);
        console.error(`❌ [${userId}] Error message:`, error.message);
        console.error(`❌ [${userId}] Full error:`, error);
        
        socket.emit('error', { 
            message: 'Terjadi kesalahan sistem. Silakan coba lagi.' 
        });
        
        console.log(`✅ [${userId}] error event emitted (fallback)`);
    }
    
    console.log(`🏁 [${userId}] END handleEmergencyMessage`);
}

// FUNGSI HANDLE LOKASI USER

/**
 * Fungsi untuk menangani data lokasi yang dikirim dari Android
 * @param {Object} socket - Objek socket.io
 * @param {Object} locationData - Data lokasi dari user { latitude, longitude, district }
 */
async function handleUserLocation(socket, locationData) {
    const userId = socket.id;
    
    console.log(`📍 [${userId}] START handleUserLocation`);
    console.log(`📍 [${userId}] Location data:`, locationData);
    
    if (!userSessions.has(userId)) {
        console.log(`🆕 [${userId}] Creating new session for location`);
        userSessions.set(userId, { 
            history: [],          
            location: null,       
            district: null        
        });
    }
    
    const session = userSessions.get(userId);
    
    session.location = locationData;                     
    session.district = locationData.district || null;        
    console.log(`✅ [${userId}] Location saved!`);
    console.log(`📍 [${userId}] Lat: ${locationData.latitude}, Lng: ${locationData.longitude}`);
    
    socket.emit('location-response', {
        status: 'OK',                                    
        message: 'Lokasi diterima. Mencari RS terdekat...'
    });
    
    console.log(`✅ [${userId}] location-response emitted!`);
    console.log(`🏁 [${userId}] END handleUserLocation`);
}

// EXPORT MODULE

module.exports = { 
    handleEmergencyMessage,   
    handleUserLocation,       
    userSessions,
    parseUserMessage
};