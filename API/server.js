    // ==============================================
    // FILE: server.js (Entry Point Utama)
    // ==============================================
    
    const express = require('express');
    const cors = require('cors');
    const http = require('http');
    const socketIo = require('socket.io');
    require('dotenv').config();
    
    // === JARING PENGAMAN PROSES ===
    
    // Library pihak ketiga (mis. WebSocket msedge-tts) bisa melempar error
    // secara async di luar try/catch mana pun. TTS yang gagal tidak boleh
    // mematikan seluruh server dispatch — client Android punya fallback TTS
    // lokal, jadi server harus tetap hidup apa pun yang terjadi.
    process.on('unhandledRejection', (reason) => {
        console.warn('⚠️ Unhandled rejection (diabaikan):', reason && reason.message ? reason.message : reason);
    });
    process.on('uncaughtException', (error) => {
        console.error('❌ Uncaught exception (server tetap hidup):', error && error.message);
    });
    
    // === IMPORT MODUL INTERNAL (buatan kita sendiri) ===
    
    // Koneksi ke database PostgreSQL (Supabase)
    const { connectDB } = require('./src/config/database');
    const { AVAILABLE_MODELS } = require('./src/config/gemini');
    const apiRoutes = require('./src/routes/api');
    const { 
        handleEmergencyMessage, 
        handleUserLocation,
        userSessions
    } = require('./src/controllers/emergencyController');
    const { ensureIncidentSchema } = require('./src/models/incidentModel');
    
    // INIT APP (Setup Server)
    
    const app = express();
    const server = http.createServer(app);
    const io = socketIo(server, {
        cors: {
            origin: "*",        
            methods: ["GET", "POST"]
        }
    });
    
    // MIDDLEWARE (Proses request sebelum sampai ke route)
    
    // Aktifkan CORS
    app.use(cors());
    app.use(express.json());
    app.use(express.urlencoded({ extended: true }));
    
    // ROUTES (Endpoint HTTP)
    
    app.use('/api', apiRoutes);
    
    app.get('/', (req, res) => {
        res.json({
            name: 'Emergency Dispatcher Backend',
            version: '1.0.0',
            status: 'running',
            endpoints: {
                health: 'GET /api/health',
                hospitals: 'GET /api/hospitals',
                incidents: 'POST|GET|DELETE /api/incidents (Authorization: Bearer <token instalasi>)'
            },
            socket: {
                events: {
                    from_client: ['user-message', 'user-location'],
                    to_client: ['ai-response', 'ask-location', 'location-response', 'error']
                }
            }
        });
    });
    
    // SOCKET.IO (Komunikasi Real-time dengan Android)
    
    io.on('connection', (socket) => {
        console.log(`✅ User connected: ${socket.id}`);
        
        // --- EVENT 1: Nerima pesan darurat dari user ---
        // Payload: string (APK lama) atau { text, forSelf, medicalProfile }.
        socket.on('user-message', async (payload) => {
            await handleEmergencyMessage(socket, payload);
        });
        
        // --- EVENT 2: Nerima lokasi dari user ---
        socket.on('user-location', (data) => {
            // Panggil controller buat simpan lokasi
            handleUserLocation(socket, data);
        });
        
        // --- EVENT 3: User disconnect ---
        socket.on('disconnect', () => {
            // Sesi berisi riwayat percakapan & lokasi: jangan disimpan lebih
            // lama dari koneksinya. Reconnect selalu dapat socket.id baru.
            userSessions.delete(socket.id);
            console.log(`❌ User disconnected: ${socket.id}`);
        });
    });
    
    // START SERVER
    
    // Default 3000 supaya tetap jalan tanpa .env (kalau tidak, log jadi localhost:undefined)
const PORT = process.env.PORT || 3000;
    
    // Jalankan server
    server.listen(PORT, async () => {
        console.log(`\n🚀 Server jalan di http://localhost:${PORT}`);
        console.log(`📋 Model yang digunakan: ${AVAILABLE_MODELS.join(', ')}`);
        
        if (await connectDB()) {
            try {
                await ensureIncidentSchema();
            } catch (error) {
                console.error('❌ Migrasi skema incidents gagal:', error.message);
            }
        }

        // Buka koneksi TTS lebih awal biar suara pertama gak kena delay handshake
        await require('./src/services/ttsService').prewarm();

        console.log(`\n📡 Socket.IO: http://localhost:${PORT}`);
        console.log(`📝 API Docs: http://localhost:${PORT}/`);
    });