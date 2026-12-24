import makeWASocket, { useMultiFileAuthState, DisconnectReason } from '@whiskeysockets/baileys';
import pino from 'pino';
import express from 'express';
import QRCode from 'qrcode';
import { generarRespuestaIA } from './services/gemini.js';
import { obtenerInfoTienda } from './services/sheets.js';

const app = express();
const PORT = process.env.PORT || 3000;

let qrActual = null;
let estadoConexion = 'Iniciando...';
let intentosQR = 0;
const MAX_INTENTOS_QR = 3; // Detiene el bucle si nadie escanea tras 3 ciclos (ahorra RAM)

// Mapa para pausar el bot 15 min en chats donde el dueño intervino manualmente
const chatsPausadosPorDueno = new Map();
const TIEMPO_PAUSA_MS = 15 * 60 * 1000;

// Función auxiliar para esperar (retraso dinámico)
const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Valida que sea texto puro y no contenga URLs
function esTextoPuroSinUrls(texto) {
  if (!texto || typeof texto !== 'string') return false;
  const limpio = texto.trim();
  if (!limpio) return false;
  const regexUrl = /(https?:\/\/[^\s]+|www\.[^\s]+)/i;
  return !regexUrl.test(limpio);
}

// Ruta principal (UptimeRobot)
app.get('/', (req, res) => {
  res.send(`🤖 Bot de la Ferretería activo. Estado: <b>${estadoConexion}</b>`);
});

// Página web para escanear el código QR
app.get('/vincular', async (req, res) => {
  // Si el usuario entra cuando el bot estaba en espera por límite de QR, lo reactiva
  if (estadoConexion === 'Pausado (Sin escanear)' || req.query.reiniciar === '1') {
    intentosQR = 0;
    estadoConexion = 'Reiniciando...';
    iniciarBot();
  }

  if (estadoConexion === 'Conectado') {
    return res.send(`
      <html>
        <head>
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Bot Ferretería - Conectado</title>
        </head>
        <body style="font-family: sans-serif; text-align: center; padding: 40px; background: #f3f4f6;">
          <div style="background: white; padding: 30px; border-radius: 12px; max-width: 400px; margin: auto;">
            <h2 style="color: #10B981;">✅ ¡WhatsApp Conectado!</h2>
            <p style="color: #4B5563;">El bot ya está atendiendo clientes correctamente.</p>
          </div>
        </body>
      </html>
    `);
  }

  if (!qrActual) {
    return res.send(`
      <html>
        <head>
          <meta http-equiv="refresh" content="3">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Generando QR...</title>
        </head>
        <body style="font-family: sans-serif; text-align: center; padding: 40px; background: #f3f4f6;">
          <h3>⏳ Generando código QR...</h3>
          <p style="color: #6B7280;">La página se actualizará sola en 3 segundos.</p>
        </body>
      </html>
    `);
  }

  try {
    const imagenQR = await QRCode.toDataURL(qrActual);
    res.send(`
      <html>
        <head>
          <meta http-equiv="refresh" content="20">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Vincular WhatsApp</title>
        </head>
        <body style="font-family: sans-serif; text-align: center; padding: 30px; background: #f3f4f6;">
          <div style="background: white; padding: 25px; border-radius: 12px; max-width: 400px; margin: auto;">
            <h2>Vincular WhatsApp</h2>
            <p style="color: #4B5563; font-size: 14px;">
              Abre WhatsApp > <b>Dispositivos vinculados</b> > <b>Vincular un dispositivo</b> y escanea este código:
            </p>
            <img src="${imagenQR}" alt="Código QR" style="width: 260px; height: 260px; margin: 15px 0;" />
            <p style="color: #9CA3AF; font-size: 12px;">Se actualiza cada 20 segundos.</p>
          </div>
        </body>
      </html>
    `);
  } catch (error) {
    res.status(500).send('Error al generar la imagen del QR.');
  }
});

app.listen(PORT, () => {
  console.log(`🌐 Servidor web escuchando en puerto ${PORT}`);
});

async function iniciarBot() {
  const { state, saveCreds } = await useMultiFileAuthState('sesion_whatsapp');

  const sock = makeWASocket({
    auth: state,
    logger: pino({ level: 'silent' }),
    browser: ['Bot Ferreteria', 'Chrome', '1.0.0'],
    qrTimeout: 45000 // Da 45 segundos por QR antes de rotar (evita spam de QR)
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      intentosQR++;
      if (intentosQR > MAX_INTENTOS_QR) {
        qrActual = null;
        estadoConexion = 'Pausado (Sin escanear)';
        console.log('💤 Límite de QR alcanzado. Esperando visita a /vincular para ahorrar memoria.');
        sock.end();
        return;
      }
      qrActual = qr;
      estadoConexion = 'Esperando escaneo de QR';
      console.log(`📱 QR generado (${intentosQR}/${MAX_INTENTOS_QR}). Entra a /vincular.`);
    }

    if (connection === 'close') {
      qrActual = null;
      if (estadoConexion === 'Pausado (Sin escanear)') return;

      estadoConexion = 'Desconectado';
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const debeReconectar = statusCode !== DisconnectReason.loggedOut;

      console.log('❌ Conexión cerrada. Reconectando:', debeReconectar);
      if (debeReconectar) {
        setTimeout(() => iniciarBot(), 5000); // Espera 5s antes de reconectar
      }
    } else if (connection === 'open') {
      qrActual = null;
      intentosQR = 0;
      estadoConexion = 'Conectado';
      console.log('✅ ¡Bot de la Ferretería conectado!');
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    const msg = messages[0];
    if (!msg.message) return;

    const remitente = msg.key.remoteJid;

    // 1. Ignorar grupos, estados y canales
    if (!remitente || remitente.endsWith('@g.us') || remitente === 'status@broadcast' || remitente.endsWith('@newsletter')) {
      return;
    }

    // 2. Detectar si el PROPIETARIO escribió manualmente desde su teléfono
    if (msg.key.fromMe) {
      // Pausamos el bot solo para este cliente durante 15 minutos
      chatsPausadosPorDueno.set(remitente, Date.now() + TIEMPO_PAUSA_MS);
      console.log(`✋ Propietario intervino en el chat ${remitente}. Bot silenciado 15 min para este cliente.`);
      return;
    }

    // 3. Verificar si este chat está en pausa temporal porque el dueño lo está atendiendo
    if (chatsPausadosPorDueno.has(remitente)) {
      const expira = chatsPausadosPorDueno.get(remitente);
      if (Date.now() < expira) {
        console.log(`⏳ Chat ${remitente} en espera por intervención del dueño.`);
        return;
      } else {
        chatsPausadosPorDueno.delete(remitente);
      }
    }

    // 4. Filtro estricto: Solo mensajes de texto puro (ignora audios, fotos, videos, stickers, etc.)
    const esTextoNormal = Boolean(msg.message.conversation);
    const esTextoExtendido = Boolean(msg.message.extendedTextMessage?.text);

    if (!esTextoNormal && !esTextoExtendido) {
      console.log(`🚫 Multimedia o mensaje no textual ignorado de ${remitente}`);
      return;
    }

    const textoMensaje = msg.message.conversation || msg.message.extendedTextMessage.text;

    // Ignorar si contiene URLs o está vacío
    if (!esTextoPuroSinUrls(textoMensaje)) {
      console.log(`🔗 Mensaje con URL o vacío ignorado de ${remitente}`);
      return;
    }

    console.log(`📩 Mensaje válido de ${remitente}: ${textoMensaje}`);

    // 5. Verificar interruptor global de la App Móvil (Bot_Activo)
    const infoTienda = await obtenerInfoTienda();
    if (infoTienda?.tienda?.Bot_Activo === 'NO') {
      console.log('⏸️ Bot apagado globalmente desde la app del dueño.');
      return;
    }

    // 6. Activar estado "escribiendo..." y generar respuesta con Gemini
    await sock.sendPresenceUpdate('composing', remitente);
    const respuesta = await generarRespuestaIA(remitente, textoMensaje);

    // 7. Retraso dinámico proporcional al largo de la respuesta (mín 1.5s, máx 7s)
    const tiempoEscritura = Math.min(Math.max(respuesta.length * 45, 1500), 7000);
    await esperar(tiempoEscritura);

    await sock.sendPresenceUpdate('paused', remitente);
    await sock.sendMessage(remitente, { text: respuesta });
    console.log(`📤 Respuesta enviada (${(tiempoEscritura / 1000).toFixed(1)}s de escritura) a ${remitente}`);
  });
}

iniciarBot();
