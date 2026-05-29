// server.js - Servidor Independiente 24/7 para Impostor Futbolero
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());

const server = http.createServer(app);

// Configuración de WebSockets con CORS abierto para conexiones móviles
const io = new Server(server, {
    cors: {
        origin: "*", 
        methods: ["GET", "POST"]
    }
});

// Estructura de la Base de Datos en memoria
const rooms = {}; 

// Palabras secretas organizadas por dificultad (Nombres de Jugadores / Leyendas)
const words = {
    facil: [
        "Messi", "Cristiano Ronaldo", "Pelé", "Maradona", "Zidane", "Ronaldo Nazario",
        "Buffon", "Casillas", "David Villa", "Raúl", "Roberto Carlos", "Benzema",
        "Mbappé", "Griezmann", "Haaland"
    ],
    medio: [
        "Modric", "Ter Stegen", "Carvajal", "Marcelo", "Lautaro Martínez", "Dibu Martínez",
        "Sancho", "Falcao", "James", "David Ospina", "Bellingham", "Xavi", "Iniesta"
    ],
    dificil: [
        "Lamine Yamal", "Di Stéfano" 
    ]
};

io.on('connection', (socket) => {
    console.log(`Usuario conectado: ${socket.id}`);

    // 1. EVENTO: CREAR SALA
    socket.on('create_room', ({ playerName, difficulty }) => {
        // Genera un código de 4 letras aleatorias (Ej: AFK2, X97B)
        const roomCode = Math.random().toString(36).substring(2, 6).toUpperCase(); 
        
        rooms[roomCode] = {
            code: roomCode,
            difficulty: difficulty,
            players: [{ id: socket.id, name: playerName, isImpostor: false, votedFor: null }],
            gameStarted: false,
            secretWord: "",
            votesCount: 0 // Lleva el rastreo de cuántos han votado
        };

        socket.join(roomCode);
        socket.emit('room_created', rooms[roomCode]);
        console.log(`Sala creada: ${roomCode} por ${playerName}`);
    });

    // 2. EVENTO: UNIRSE A SALA
    socket.on('join_room', ({ roomCode, playerName }) => {
        const room = rooms[roomCode];
        
        if (!room) {
            socket.emit('error_message', 'La sala no existe, crack.');
            return;
        }
        if (room.gameStarted) {
            socket.emit('error_message', 'El partido ya empezó, llegaste tarde.');
            return;
        }
        if (room.players.length >= 6) {
            socket.emit('error_message', 'La banca está llena (Máximo 6 jugadores).');
            return;
        }

        // Registrar nuevo jugador en la sala
        room.players.push({ id: socket.id, name: playerName, isImpostor: false, votedFor: null });
        socket.join(roomCode);

        // Notificar cambios de lobby a todos los de la sala
        io.to(roomCode).emit('room_updated', room);
    });

    // 3. EVENTO: INICIAR PARTIDA
    socket.on('start_game', ({ roomCode }) => {
        const room = rooms[roomCode];
        if (!room || room.players.length < 3) return;

        room.gameStarted = true;
        room.votesCount = 0; // Resetear contador de votos
        
        // Seleccionar palabra según la dificultad elegida
        const currentWords = words[room.difficulty];
        room.secretWord = currentWords[Math.floor(Math.random() * currentWords.length)];

        // Asignar rol de Impostor aleatoriamente
        const impostorIndex = Math.floor(Math.random() * room.players.length);
        
        room.players.forEach((player, index) => {
            player.isImpostor = (index === impostorIndex);
            player.votedFor = null; // Limpiar votos anteriores
            
            // Enviar el rol en secreto ÚNICAMENTE al dueño de ese celular (Seguridad anti-hacks)
            io.to(player.id).emit('receive_role', {
                isImpostor: player.isImpostor,
                word: player.isImpostor ? null : room.secretWord
            });
        });

        // Avisar a toda la sala que pasen a la pantalla de juego enviando la lista de nombres
        io.to(roomCode).emit('game_started_broadcast', { 
            players: room.players.map(p => p.name) 
        });
    });

    // 4. EVENTO: PROCESAR VOTOS EN TIEMPO REAL
    socket.on('cast_vote', ({ roomCode, votedPlayerName }) => {
        const room = rooms[roomCode];
        if (!room) return;

        // Buscar el jugador que emitió el voto usando su ID de conexión
        const voter = room.players.find(p => p.id === socket.id);
        if (voter && !voter.votedFor) {
            voter.votedFor = votedPlayerName;
            room.votesCount++;

            // Cuando TODOS los jugadores conectados hayan emitido su voto
            if (room.votesCount >= room.players.length) {
                
                // Contabilizar quién recibió más acusaciones
                const voteRegistry = {};
                room.players.forEach(p => {
                    if (p.votedFor) {
                        voteRegistry[p.votedFor] = (voteRegistry[p.votedFor] || 0) + 1;
                    }
                });

                // Encontrar el nombre más votado de la lista
                let mostVotedPlayerName = "";
                let maxVotes = -1;
                for (const name in voteRegistry) {
                    if (voteRegistry[name] > maxVotes) {
                        maxVotes = voteRegistry[name];
                        mostVotedPlayerName = name;
                    }
                }

                // Identificar quién era el verdadero impostor de la sala
                const realImpostor = room.players.find(p => p.isImpostor);
                
                // Evaluar condición de victoria
                // Si el más votado coincide con el impostor real -> Ganan los jugadores normales
                let gameResult = "impostor"; 
                if (mostVotedPlayerName === realImpostor.name) {
                    gameResult = "players";
                }

                // Emitir el desenlace final a todas las pantallas conectadas a la sala
                io.to(roomCode).emit('game_over', {
                    result: gameResult,
                    impostorName: realImpostor.name,
                    word: room.secretWord
                });

                // Resetear estado de la sala para poder volver a jugar otra ronda
                room.gameStarted = false;
            }
        }
    });

    // Manejar desconexiones limpiando las salas vacías
    socket.on('disconnect', () => {
        console.log(`Usuario desconectado: ${socket.id}`);
        
        for (const roomCode in rooms) {
            const room = rooms[roomCode];
            const index = room.players.findIndex(p => p.id === socket.id);
            
            if (index !== -1) {
                room.players.splice(index, 1); // Quitar jugador desconectado
                
                if (room.players.length === 0) {
                    delete rooms[roomCode]; // Si la sala se queda vacía, se elimina
                    console.log(`Sala ${roomCode} eliminada por estar vacía.`);
                } else {
                    io.to(roomCode).emit('room_updated', room); // Actualizar lista de los que quedan
                }
                break;
            }
        }
    });
});

// El puerto se adapta automáticamente si estás en Render/Railway usando variables de entorno
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Servidor de Impostor Futbolero corriendo en el puerto ${PORT}`);
});