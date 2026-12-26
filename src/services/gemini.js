import { GoogleGenAI, Type } from '@google/genai';
import dotenv from 'dotenv';
import { SYSTEM_PROMPT } from '../config/prompt.js';
import { buscarProductos, obtenerInfoTienda } from './sheets.js';

dotenv.config();

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const sesionesClientes = new Map();

const herramientasFerreteria = [
  {
    functionDeclarations: [
      {
        name: 'buscar_productos',
        description: 'Busca productos, precios y disponibilidad en el inventario de la ferretería usando una palabra clave (ej. "cemento", "tubo pvc", "pintura", "clavos").',
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: {
              type: Type.STRING,
              description: 'Palabra clave o nombre del producto a buscar.'
            }
          },
          required: ['query']
        }
      },
      {
        name: 'obtener_info_tienda',
        description: 'Obtiene información general de la ferretería como horario de atención, dirección, delivery, tasa BCV y datos de Pago Móvil.',
        parameters: {
          type: Type.OBJECT,
          properties: {}
        }
      }
    ]
  }
];

// Recorta el historial de forma segura sin romper pares de functionCall / functionResponse
function limpiarHistorialSeguro(historial) {
  while (historial.length > 10) {
    historial.shift();
  }
  // Garantiza que el primer elemento siempre sea un mensaje de texto real del usuario
  while (
    historial.length > 0 &&
    (historial[0].role !== 'user' || !historial[0].parts?.[0]?.text)
  ) {
    historial.shift();
  }
}

export async function generarRespuestaIA(telefonoCliente, mensajeUsuario) {
  if (!sesionesClientes.has(telefonoCliente)) {
    sesionesClientes.set(telefonoCliente, []);
  }

  const historial = sesionesClientes.get(telefonoCliente);
  historial.push({ role: 'user', parts: [{ text: mensajeUsuario }] });
  limpiarHistorialSeguro(historial);

  try {
    let response = await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: historial,
      config: {
        systemInstruction: SYSTEM_PROMPT,
        tools: herramientasFerreteria,
        temperature: 0.3
      }
    });

    // Bucle por si Gemini necesita hacer 1 o varias consultas seguidas (ej. producto + info tienda)
    let pasos = 0;
    while (response.functionCalls && response.functionCalls.length > 0 && pasos < 3) {
      pasos++;
      const llamada = response.functionCalls[0];
      let resultadoFuncion;

      if (llamada.name === 'buscar_productos') {
        console.log(`🔍 IA buscando producto: "${llamada.args.query}"`);
        resultadoFuncion = await buscarProductos(llamada.args.query);
      } else if (llamada.name === 'obtener_info_tienda') {
        console.log('🏪 IA consultando info de la tienda');
        resultadoFuncion = await obtenerInfoTienda();
      }

      historial.push(response.candidates[0].content);
      historial.push({
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: llamada.name,
              response: resultadoFuncion
            }
          }
        ]
      });

      response = await ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: historial,
        config: {
          systemInstruction: SYSTEM_PROMPT,
          tools: herramientasFerreteria,
          temperature: 0.3
        }
      });
    }

    const textoFinal = response.text || 'Disculpa, tuve un inconveniente procesando tu consulta. ¿Podrías repetirla?';
    historial.push({ role: 'model', parts: [{ text: textoFinal }] });

    return textoFinal;
  } catch (error) {
    console.error('Error en Gemini:', error);
    // Si falla, reiniciamos la sesión de ese cliente para que no quede corrupta
    sesionesClientes.delete(telefonoCliente);
    return 'En este momento nuestro sistema está presentando una falla temporal. Por favor intenta de nuevo en unos segundos.';
  }
}
