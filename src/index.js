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

// Ruta principal (sirve para mantener despierto el bot en Render)
app.get('/', (req, res) => {
  res.send(`🤖 Bot de la Ferretería activo. Estado: <b>${estadoConexion}</b>`);
});

// Página web aparte para escanear el código QR
app.get('/vincular', async (req, res) => {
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
          <meta http-equiv="refresh" content="15">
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
            <p style="color: #9CA3AF; font-size: 12px;">Se actualiza automáticamente cada 15 segundos.</p>
          </div>
        </body>
      </html>
    `);
  } catch (error) {
    res.status(500).send('Error al generar la imagen del QR.');
  }
});

app.listen(PORT, () => {
  console.log(`🌐 Servidor web del bot escuchando en puerto ${PORT}`);
});

async function iniciarBot() {
  const { state, saveCreds } = await useMultiFileAuthState('sesion_whatsapp');

  const sock = makeWASocket({
    auth: state,
    logger: pino({ level: 'silent' }),
    browser: ['Bot Ferreteria', 'Chrome', '1.0.0']
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      qrActual = qr;
      estadoConexion = 'Esperando escaneo de QR';
      console.log('📱 Nuevo QR generado. Entra a /vincular en tu navegador.');
    }

    if (connection === 'close') {
      qrActual = null;
      estadoConexion = 'Desconectado';
      const debeReconectar = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
      console.log('❌ Conexión cerrada. Reconectando:', debeReconectar);
      if (debeReconectar) {
        iniciarBot();
      }
    } else if (connection === 'open') {
      qrActual = null;
      estadoConexion = 'Conectado';
      console.log('✅ ¡Bot de la Ferretería conectado!');
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    const msg = messages[0];
    if (!msg.message || msg.key.fromMe) return;

    const remitente = msg.key.remoteJid;
    if (remitente.endsWith('@g.us') || remitente === 'status@broadcast') return;

    const textoMensaje =
      msg.message.conversation ||
      msg.message.extendedTextMessage?.text ||
      '';

    if (!textoMensaje.trim()) return;

    console.log(`📩 Mensaje de ${remitente}: ${textoMensaje}`);

    // Consulta si el dueño apagó el bot desde la app móvil
    const infoTienda = await obtenerInfoTienda();
    if (infoTienda?.tienda?.Bot_Activo === 'NO') {
      console.log('⏸️ Bot en pausa por el dueño. Ignorando mensaje.');
      return;
    }

    await sock.sendPresenceUpdate('composing', remitente);
    const respuesta = await generarRespuestaIA(remitente, textoMensaje);
    await sock.sendPresenceUpdate('paused', remitente);

    await sock.sendMessage(remitente, { text: respuesta });
    console.log(`📤 Respuesta enviada a ${remitente}`);
  });
}

iniciarBot();