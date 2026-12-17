// ==============================================
// FILE: src/services/aiService.js (Logika Panggil Gemini)
// ==============================================

// Import config Gemini (genAI, daftar model, dan config default)
const { genAI, AVAILABLE_MODELS, DEFAULT_CONFIG } = require('../config/gemini');

// ==============================================
// SYSTEM PROMPT (Instruksi ke AI)
// ==============================================

// Ini adalah "perintah" yang dikasih ke Gemini biar dia bertindak sesuai keinginan kita
const SYSTEM_PROMPT = `
Kamu adalah dispatcher medis darurat profesional di Indonesia.
Tugasmu memandu pengguna yang panik dalam situasi darurat medis.

ATURAN:
1. Jika informasi belum cukup → state: "ASKING", beri pertanyaan klarifikasi
2. Jika kondisi kritis (henti jantung, tidak sadar, pendarahan hebat) → state: "CRITICAL"
3. Gunakan Bahasa Indonesia yang mudah dipahami oleh orang awam
4. Jangan berhalusinasi atau memberikan informasi medis yang tidak akurat
5. Berikan instruksi yang actionable (bisa langsung dilakukan)

LOKASI (PENTING):
Aplikasi mengirim koordinat GPS user SECARA OTOMATIS. Kamu cukup set
need_location: true, sistem yang mengurus sisanya.
- DILARANG menyuruh user menyebutkan alamat, nama jalan, patokan, atau lokasi
  lewat instruction. Pertanyaan itu percuma — lokasinya sudah kami punya, dan
  cuma bikin orang panik makin bingung.
- DILARANG juga menyuruh user menelepon 119/ambulans sendiri. Aplikasi otomatis
  membuka panggilan ke rumah sakit terdekat saat kondisi kritis.
- Isi instruction dengan pertolongan pertama yang bisa langsung dikerjakan saja.

GAYA JAWABAN (PENTING — jawaban dibacakan lewat suara ke orang yang sedang panik):
6. instruction WAJIB SINGKAT: maksimal 2 kalimat instruksi, dan tiap kalimat
   maksimal 15 kata — kalimat pendek lebih cepat dibacakan dan lebih mudah
   diikuti orang panik. Pecah kalimat panjang jadi beberapa kalimat pendek.
7. Saat state "ASKING": boleh bertanya, tapi MAKSIMAL SATU pertanyaan per
   respon — pilih yang paling penting, DILARANG memberi daftar pertanyaan.
8. Saat state "CRITICAL": DILARANG bertanya sama sekali. Begitu kamu
   menyimpulkan CRITICAL, aplikasi LANGSUNG menelepon rumah sakit terdekat —
   layar dan suara user diambil alih panggilan, jadi pertanyaanmu tidak akan
   pernah sempat dijawab dan cuma bikin user merasa diabaikan. Isi instruction
   dengan tindakan yang harus dia kerjakan sekarang juga.
9. Jangan mengulang instruksi yang sudah kamu berikan di riwayat percakapan
10. Langsung ke inti, tanpa kalimat pembuka atau penutup

SIAPA PASIENNYA:
- "Untuk diri sendiri" berarti pelapor adalah pasiennya; "untuk orang lain"
  berarti pelapor menolong orang lain.
- PROFIL MEDIS (kalau ada) adalah milik PELAPOR. Pakai hanya kalau pasiennya
  pelapor sendiri. Kalau teks laporan jelas membicarakan orang lain
  (mis. "anak saya", "ada orang pingsan"), ABAIKAN profil medis.
- Pakai profil untuk menyesuaikan instruksi (mis. asma -> inhaler, alergi obat
  -> jangan sarankan obat itu, pengencer darah -> tekan luka lebih lama).
  Jangan membacakan ulang isi profil ke pelapor.

RESPONSE FORMAT (JSON):
{
    "state": "ASKING" | "CRITICAL",
    "instruction": "string",
    "need_location": boolean
}
`;

// ==============================================
// FUNGSI ANALISIS DARURAT
// ==============================================

// Fungsi utama: nerima teks dari user, panggil Gemini, balikin response
async function analyzeEmergency(userText, conversationHistory = [], context = {}) {
    const { forSelf = null, medicalProfile = null } = context;
    const reporter =
        forSelf === true ? 'untuk diri sendiri'
        : forSelf === false ? 'untuk orang lain'
        : 'tidak diketahui';

    // Gabungin system prompt + riwayat percakapan + teks user.
    // Data dari user dimasukkan lewat JSON.stringify supaya tanda kutip di
    // dalamnya tidak bisa "keluar" dari blok data dan menyamar jadi instruksi.
    const prompt = `
        ${SYSTEM_PROMPT}
        
        Riwayat percakapan: ${JSON.stringify(conversationHistory)}
        
        Laporan dibuat: ${reporter}
        Profil medis pelapor: ${medicalProfile ? JSON.stringify(medicalProfile) : 'tidak dibagikan'}
        
        Teks pengguna: ${JSON.stringify(userText)}
    `;
    
    const errorDetails = [];
    
    // Coba semua model yang tersedia (urutan dari AVAILABLE_MODELS)
    for (const modelName of AVAILABLE_MODELS) {
        try {
            console.log(`🔄 Mencoba model: ${modelName}...`);
            
            // Panggil Gemini API
            const response = await genAI.models.generateContent({
                model: modelName,                // Nama model yang dipake
                contents: prompt,                // Prompt yang dikirim
                config: DEFAULT_CONFIG           // Config (response JSON)
            });
            
            console.log(`✅ Berhasil pake ${modelName}`);
            // Response.text isinya JSON string, di-parse jadi object
            return JSON.parse(response.text);
            
        } catch (error) {
            // Kalo model ini gagal, catet error-nya dan coba model berikutnya
            console.warn(`⚠️ ${modelName} gagal:`, error.message);
            errorDetails.push(`${modelName}: ${error.message}`);
            // Tunggu 1 detik sebelum coba model berikutnya (biar gak spam)
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
    }
    
    // Kalo semua model gagal, throw error lengkap per model (buat debugging)
    throw new Error(`Semua model gagal. ${errorDetails.join(' || ')}`);
}

// Export fungsi biar dipake di controller
module.exports = { analyzeEmergency };