// ==============================================
// FILE: src/models/hospitalModel.js (Query Database RS)
// ==============================================

const { pool } = require('../config/database');
const { REGIONS, detectRegion } = require('../config/regions');

// ==============================================
// DATA FALLBACK (cermin dari seed.sql)
// Dipakai kalau database tidak bisa dihubungi atau tabelnya kosong,
// supaya API tetap melayani data RS: list /api/hospitals buat UI
// Faskes, dan pencarian RS terdekat buat alur dispatch darurat.
// ==============================================
const FALLBACK_HOSPITALS = [
    // --- Tangerang Raya (Gading Serpong, BSD, Alam Sutera, Kota Tangerang) ---
    { id: 1, name: 'RS Bethsaida Gading Serpong', phone: '021-29309999', address: 'Jl. Boulevard Raya Gading Serpong, Tangerang', latitude: -6.2394, longitude: 106.6281, district: 'Gading Serpong' },
    { id: 2, name: 'RS St. Carolus Summarecon Serpong', phone: '021-54220811', address: 'Jl. Gading Golf Boulevard, Gading Serpong, Tangerang', latitude: -6.2367, longitude: 106.6350, district: 'Gading Serpong' },
    { id: 3, name: 'Siloam Hospitals Kelapa Dua', phone: '021-80639900', address: 'Jl. Kelapa Dua Raya No.1001, Kelapa Dua, Tangerang', latitude: -6.2238, longitude: 106.6142, district: 'Kelapa Dua' },
    { id: 4, name: 'Eka Hospital BSD', phone: '021-25655555', address: 'Central Business District Lot IX, BSD City, Tangerang Selatan', latitude: -6.3009, longitude: 106.6683, district: 'BSD' },
    { id: 5, name: 'Omni Hospital Alam Sutera', phone: '021-29779999', address: 'Jl. Alam Sutera Boulevard No.Kav. 25, Tangerang Selatan', latitude: -6.2246, longitude: 106.6539, district: 'Alam Sutera' },
    { id: 6, name: 'RSUD Kabupaten Tangerang', phone: '021-5523333', address: 'Jl. Jend. Ahmad Yani No.9, Tangerang', latitude: -6.1767, longitude: 106.6303, district: 'Tangerang' },
    // --- Jakarta ---
    { id: 7, name: 'RSUPN Dr. Cipto Mangunkusumo', phone: '021-1500135', address: 'Jl. Diponegoro No.71, Kenari, Senen, Jakarta Pusat', latitude: -6.1975, longitude: 106.8475, district: 'Jakarta Pusat' },
    { id: 8, name: 'RSUP Fatmawati', phone: '021-7501524', address: 'Jl. RS Fatmawati Raya, Cilandak, Jakarta Selatan', latitude: -6.2925, longitude: 106.7928, district: 'Jakarta Selatan' },
    { id: 9, name: 'RSUP Persahabatan', phone: '021-4891708', address: 'Jl. Persahabatan Raya No.1, Rawamangun, Jakarta Timur', latitude: -6.2047, longitude: 106.8869, district: 'Jakarta Timur' },
    { id: 10, name: 'RSUD Cengkareng', phone: '021-54372874', address: 'Jl. Kamal Raya, Cengkareng, Jakarta Barat', latitude: -6.1400, longitude: 106.7340, district: 'Jakarta Barat' },
    { id: 11, name: 'RSUD Koja', phone: '021-43938478', address: 'Jl. Deli No.4, Koja, Jakarta Utara', latitude: -6.1105, longitude: 106.9105, district: 'Jakarta Utara' },
    // --- Bekasi ---
    { id: 12, name: 'RSUD dr. Chasbullah Abdulmadjid', phone: '021-8841005', address: 'Jl. Pramuka No.55, Bekasi Selatan, Kota Bekasi', latitude: -6.2470, longitude: 106.9935, district: 'Bekasi Selatan' },
    { id: 13, name: 'Mitra Keluarga Bekasi Barat', phone: '021-8853333', address: 'Jl. Ahmad Yani, Bekasi Barat, Kota Bekasi', latitude: -6.2265, longitude: 106.9990, district: 'Bekasi Barat' },
    { id: 14, name: 'RSUD Kabupaten Bekasi', phone: '021-88370444', address: 'Jl. Raya Teuku Umar No.202, Cibitung, Kab. Bekasi', latitude: -6.2645, longitude: 107.0920, district: 'Cibitung' },
    // --- Depok ---
    { id: 15, name: 'RS Universitas Indonesia', phone: '021-50829292', address: 'Jl. Prof. Dr. Bahder Djohan, Kampus UI, Depok', latitude: -6.3700, longitude: 106.8310, district: 'Beji' },
    { id: 16, name: 'RSUD Kota Depok', phone: '021-29266100', address: 'Jl. Raya Muchtar No.99, Sawangan, Depok', latitude: -6.4010, longitude: 106.7690, district: 'Sawangan' },
    // --- Bogor ---
    { id: 17, name: 'RS PMI Bogor', phone: '0251-8324080', address: 'Jl. Pajajaran No.80, Bogor Tengah, Kota Bogor', latitude: -6.5945, longitude: 106.8065, district: 'Bogor Tengah' },
    { id: 18, name: 'RSUD Cibinong', phone: '021-8763302', address: 'Jl. KSR Dadi Kusmayadi No.27, Cibinong, Kab. Bogor', latitude: -6.4820, longitude: 106.8460, district: 'Cibinong' },
];

// Haversine (km). Hasil acos di-clamp ke 1 biar titik yang sama
// persis tidak menghasilkan NaN karena error pembulatan.
function haversineKm(lat1, lng1, lat2, lng2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    return 6371 * Math.acos(Math.min(1,
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
        Math.cos(toRad(lng2) - toRad(lng1)) +
        Math.sin(toRad(lat1)) * Math.sin(toRad(lat2))
    ));
}

// Tempelkan wilayah (dihitung dari koordinat RS) ke tiap data RS.
function withRegion(h) {
    return { ...h, region: detectRegion(Number(h.latitude), Number(h.longitude)) };
}

// Ambil semua RS aktif. DB kosong / tidak bisa dihubungi -> data fallback.
async function loadHospitals() {
    try {
        const { rows } = await pool.query(
            'SELECT id, name, phone, address, latitude, longitude, district FROM hospitals WHERE is_active = true'
        );
        return (rows.length > 0 ? rows : FALLBACK_HOSPITALS).map(withRegion);
    } catch (error) {
        console.error('❌ Query error:', error.message);
        console.warn('⚠️ Pakai data RS fallback (database tidak tersedia)');
        return FALLBACK_HOSPITALS.map(withRegion);
    }
}

// Semua RS dalam radius wilayah lokasi user, urut dari yang terdekat.
// Di luar Jabodetabek -> daftar kosong.
function hospitalsInRange(hospitals, lat, lng) {
    const region = detectRegion(lat, lng);
    if (!region) return [];

    const maxRadiusKm = REGIONS[region].maxRadiusKm;
    return hospitals
        .map((h) => ({
            ...h,
            distance_km: haversineKm(lat, lng, Number(h.latitude), Number(h.longitude)),
        }))
        .filter((h) => h.distance_km <= maxRadiusKm)
        .sort((x, y) => x.distance_km - y.distance_km);
}

// Pilih RS terdekat sesuai wilayah lokasi kejadian.
//   1. RS di wilayah yang sama, dalam radius wilayah itu.
//   2. Kalau tidak ada (mis. kejadian di perbatasan): RS wilayah mana pun
//      dalam radius yang sama.
//   3. Kalau tetap tidak ada, atau kejadian di luar Jabodetabek: null.
function pickNearest(hospitals, lat, lng) {
    const region = detectRegion(lat, lng);
    const inRange = hospitalsInRange(hospitals, lat, lng);
    const best = inRange.find((h) => h.region === region) || inRange[0];
    return best ? { ...best, incident_region: region } : null;
}

// FUNGSI CARI RS TERDEKAT
// Mengembalikan RS terdekat di wilayah kejadian (lihat pickNearest),
// atau null kalau tidak ada RS terdaftar dalam jangkauan.
async function findNearestHospital(lat, lng) {
    const hospitals = await loadHospitals();
    const hospital = pickNearest(hospitals, Number(lat), Number(lng));
    if (!hospital) {
        const region = detectRegion(Number(lat), Number(lng));
        console.warn(region
            ? `⚠️ Tidak ada RS dalam ${REGIONS[region].maxRadiusKm} km di wilayah ${region}`
            : '⚠️ Lokasi kejadian di luar area layanan Jabodetabek');
    }
    return hospital;
}

// FUNGSI AMBIL SEMUA RS
async function getAllHospitals() {
    return loadHospitals();
}

// FUNGSI AMBIL RS DI SEKITAR USER (halaman Faskes)
async function getNearbyHospitals(lat, lng) {
    return hospitalsInRange(await loadHospitals(), lat, lng);
}

module.exports = { findNearestHospital, getAllHospitals, getNearbyHospitals, pickNearest, FALLBACK_HOSPITALS };
