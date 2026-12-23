import dotenv from 'dotenv';
dotenv.config();

const APPS_SCRIPT_URL = process.env.APPS_SCRIPT_URL;

export async function buscarProductos(query) {
  try {
    const url = `${APPS_SCRIPT_URL}?accion=buscar&q=${encodeURIComponent(query)}`;
    const response = await fetch(url);
    const data = await response.json();
    return data;
  } catch (error) {
    console.error('Error consultando productos en Sheets:', error);
    return { status: 'error', mensaje: 'No se pudo consultar el inventario en este momento.' };
  }
}

export async function obtenerInfoTienda() {
  try {
    const url = `${APPS_SCRIPT_URL}?accion=info`;
    const response = await fetch(url);
    const data = await response.json();
    return data;
  } catch (error) {
    console.error('Error consultando info de tienda:', error);
    return { status: 'error', mensaje: 'No se pudo obtener la información de la tienda.' };
  }
}