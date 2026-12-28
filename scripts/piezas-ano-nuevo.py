#!/usr/bin/env python3
"""
PIEZAS DE AÑO NUEVO (30-dic-2026 al 6-ene-2027, Reyes)

Pedido de Sebastián (28-dic-2026): reemplazar Navidad por algo parecido, "a lo
seguro", y más rentable. Reusa piezas-navidad.py entero (los dos estilos) y
cambia sólo los colores: negro y naranja, los de la sección "black" del home,
que ya está subida al tema.

El tachado es $43.999: el precio al que la tienda vendió el jean del 24 al
29-dic (y en noviembre), no el de lista de $50.999, que no se cobró en ninguna
venta desde agosto. Por eso el chip dice cuánto se ahorra y no un % ("chip").

  python3 scripts/piezas-ano-nuevo.py anuncios/2026-12/ano-nuevo/piezas.json <carpeta> [--guia] [--solo=clave]
"""

import importlib.util
import os
import sys

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location("nav", os.path.join(AQUI, "piezas-navidad.py"))
nav = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(nav)

nav.VERDE = nav.cyber.NEGRO
nav.VERDE_2 = (60, 60, 60)
nav.DORADO = nav.overlay.NARANJA
nav.ROJO = nav.overlay.NARANJA

if __name__ == "__main__":
    nav.main()
