import { GoogleGenAI, Type } from '@google/genai';
import dotenv from 'dotenv';
import { SYSTEM_PROMPT } from '../config/prompt.js';
import { buscarProductos, obtenerInfoTienda } from './sheets.js';

dotenv.config();

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

// Guardamos el historial reciente de cada cliente en memoria
const sesionesClientes = new Map();

// Definición de herramientas para Gemini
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

export async function generarRespuestaIA(telefonoCliente, mensajeUsuario) {
  try {
    if (!sesionesClientes.has(telefonoCliente)) {
      sesionesClientes.set(telefonoCliente, []);
    }

    const historial = sesionesClientes.get(telefonoCliente);
    historial.push({ role: 'user', parts: [{ text: mensajeUsuario }] });

    // Limitar historial a los últimos 10 mensajes para ahorrar tokens
    if (historial.length > 10) {
      historial.splice(0, historial.length - 10);
    }

    let response = await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: historial,
      config: {
        systemInstruction: SYSTEM_PROMPT,
        tools: herramientasFerreteria,
        temperature: 0.3
      }
    });

    // Verificar si Gemini pidió ejecutar alguna función
    if (response.functionCalls && response.functionCalls.length > 0) {
      const llamada = response.functionCalls[0];
      let resultadoFuncion;

      if (llamada.name === 'buscar_productos') {
        console.log(`🔍 IA buscando producto: "${llamada.args.query}"`);
        resultadoFuncion = await buscarProductos(llamada.args.query);
      } else if (llamada.name === 'obtener_info_tienda') {
        console.log('🏪 IA consultando info de la tienda');
        resultadoFuncion = await obtenerInfoTienda();
      }

      // Agregamos la petición de función de la IA y la respuesta de Sheets al historial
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

      // Pedimos a Gemini que redacte la respuesta final con los datos obtenidos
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
    return 'En este momento nuestro sistema está presentando una falla temporal. Por favor intenta de nuevo en unos minutos.';
  }
}
