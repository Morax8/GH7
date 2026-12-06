// ==============================================
// FILE: src/config/regions.js (Wilayah layanan Jabodetabek)
// ==============================================
//
// Lokasi kejadian dipetakan ke salah satu wilayah di bawah, lalu RS
// dicari di wilayah yang sama dan dalam radius wilayah itu. Jadi kejadian
// di Jakarta tidak "dilempar" ke RS di Gading Serpong yang 30 km jauhnya.
//
// Batas wilayah di sini PERKIRAAN (kotak/poligon kasar), bukan batas
// administratif resmi. Di daerah perbatasan (mis. Ciledug, Bintaro,
// Pondok Gede) klasifikasinya bisa meleset, makanya pencarian RS punya
// fallback lintas wilayah dalam radius yang sama.

// Kotak luar Jabodetabek. Di luar ini = di luar area layanan.
const SERVICE_AREA = { minLat: -6.80, maxLat: -5.95, minLng: 106.40, maxLng: 107.20 };

// Radius maksimal pencarian RS per wilayah (km). Jakarta padat, RS rapat,
// jadi radiusnya kecil; Bogor lebih renggang, jadi lebih besar.
const REGIONS = {
    'Jakarta': { maxRadiusKm: 10 },
    'Tangerang Raya': { maxRadiusKm: 15 }, // Kota & Kab. Tangerang, Tangsel (GS, BSD, Alam Sutera)
    'Bekasi': { maxRadiusKm: 15 },         // Kota & Kab. Bekasi
    'Depok': { maxRadiusKm: 12 },
    'Bogor': { maxRadiusKm: 25 },          // Kota & Kab. Bogor
};

// Poligon kasar DKI Jakarta daratan, titik [lng, lat] searah jarum jam.
const JAKARTA_POLYGON = [
    [106.69, -6.08], [106.98, -6.08], [106.97, -6.22], [106.92, -6.25],
    [106.91, -6.355], [106.80, -6.355], [106.76, -6.29], [106.72, -6.23],
    [106.69, -6.20],
];

// Ray casting: titik ada di dalam poligon atau tidak.
function pointInPolygon(lng, lat, polygon) {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [xi, yi] = polygon[i];
        const [xj, yj] = polygon[j];
        const crosses = (yi > lat) !== (yj > lat) &&
            lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
        if (crosses) inside = !inside;
    }
    return inside;
}

/**
 * Tentukan wilayah Jabodetabek dari koordinat.
 * @returns {string|null} nama wilayah, atau null kalau di luar area layanan
 */
function detectRegion(lat, lng) {
    if (typeof lat !== 'number' || typeof lng !== 'number' ||
        Number.isNaN(lat) || Number.isNaN(lng)) {
        return null;
    }
    const a = SERVICE_AREA;
    if (lat < a.minLat || lat > a.maxLat || lng < a.minLng || lng > a.maxLng) {
        return null;
    }

    // Urutan penting: Jakarta dulu, baru wilayah di sekelilingnya.
    if (pointInPolygon(lng, lat, JAKARTA_POLYGON)) return 'Jakarta';
    if (lng < 106.78 && lat > -6.38) return 'Tangerang Raya';   // barat Jakarta
    if (lng > 106.88 && lat > -6.38) return 'Bekasi';           // timur Jakarta
    if (lat > -6.30) return 'Jakarta';                          // sisa pesisir/pinggiran Jakarta
    if (lat > -6.48 && lng <= 106.92) return 'Depok';           // selatan Jakarta
    return 'Bogor';                                             // paling selatan
}

module.exports = { REGIONS, SERVICE_AREA, detectRegion };
