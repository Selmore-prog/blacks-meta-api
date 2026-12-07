#!/usr/bin/env python3
"""
PIEZAS DE NAVIDAD — dic-2026

Pedido de Sebastián (7-dic-2026): replicar lo que funcionó en el Black Friday
y en el finde largo (imagen del producto con el precio grande y una fecha de
fin) para Navidad, con piezas "un poco más modernas".

Dos estilos, para que Meta tenga creativos DISTINTOS entre sí (desde 2025 su
sistema de entrega, Andromeda, trata como uno solo a los anuncios que se ven
iguales; lo que suma es variar el concepto, no el texto):

  · "clasica": el armado que vendió (piezas-cyber.py / piezas-black-friday.py),
    con la banda en verde pino, "NAVIDAD" en dorado y el % en rojo. Es el
    control: en el Black la imagen del jean con precio hizo 6 de 8 compras.
  · "tarjeta": la foto entera, sin banda, con una pastilla arriba y una
    tarjeta blanca redondeada con el precio (estética de tienda moderna). Para
    regalos: chomba, bermuda, jean + chomba.

Y el banner genérico del carrusel del home (--banners): sin precios de un
producto, el evento con las fechas y los precios "desde".

Uso:
  python3 scripts/piezas-navidad.py anuncios/2026-12/navidad/piezas.json <carpeta> [--guia]
  python3 scripts/piezas-navidad.py anuncios/2026-12/navidad/piezas.json <carpeta> --banners
  ... --solo=01-jean,02-regalo   → sólo esas piezas

Tachado = precio de lista de la tienda y % redondeado para abajo (nunca
prometer más que la tienda), igual que el Black.
"""

import importlib.util
import json
import os
import sys

from PIL import Image, ImageDraw, ImageFilter

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location("bf", os.path.join(AQUI, "piezas-black-friday.py"))
bf = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bf)
cyber = bf.cyber
overlay = cyber.overlay

FORMATOS = cyber.FORMATOS
BLANCO = (255, 255, 255)
VERDE = (11, 42, 30)        # verde pino (el mismo de la sección del home)
VERDE_2 = (18, 56, 42)
DORADO = (227, 182, 91)
ROJO = (200, 32, 47)        # el % OFF
TINTA = (17, 17, 17)
GRIS = (110, 110, 110)

F_TITULAR = cyber.F_TITULAR                          # Avenir Next Condensed
F_MODERNA = "/System/Library/Fonts/Avenir Next.ttc"  # 0 Bold · 2 Demi · 5 Medium · 8 Heavy
F_TEXTO = cyber.F_TEXTO                              # Helvetica Neue
fuente, asc, pesos, off = cyber.fuente, cyber.asc, cyber.pesos, cyber.off


# ------------------------------------------------------------------ estrella

def estrella(draw, cx, cy, r, color):
    """Destello de 4 puntas (no la estrella de 5 de los adornos)."""
    k = r * 0.28
    draw.polygon([(cx, cy - r), (cx + k, cy - k), (cx + r, cy), (cx + k, cy + k),
                  (cx, cy + r), (cx - k, cy + k), (cx - r, cy), (cx - k, cy - k)], fill=color)


# ------------------------------------------------------------------ estilo clásico

def banda_navidad(draw, evento, fecha, derecha, formato, fondo=True):
    """La banda del Black en verde pino: la PRIMERA palabra en dorado
    ("NAVIDAD BLACKS": el evento es propio, como CYBER BLACKS) y un destello."""
    ancho, alto = FORMATOS[formato]
    margen = int(ancho * 0.075)
    f_fe = fuente(F_TEXTO, int(ancho * (0.030 if formato != "11" else 0.027)), 1)
    f_de = fuente(F_TITULAR, int(ancho * (0.034 if formato != "11" else 0.031)), 8)
    # "NAVIDAD BLACKS" es más largo que "BLACK FRIDAY": se achica hasta que
    # entre con el destello y aire antes de las cuotas de la derecha.
    ancho_der = max((asc(draw, l.strip().upper(), f_de)[0] for l in (derecha or "").split("|")), default=0)
    disponible = ancho - margen * 2 - ancho_der - int(ancho * 0.05)
    tam = ancho * (0.092 if formato != "11" else 0.084)
    while True:
        f_ev = fuente(F_TITULAR, int(tam), 8)
        if draw.textlength(evento, font=f_ev) + f_ev.size * 0.40 <= disponible or tam < ancho * 0.05:
            break
        tam *= 0.97
    _, a_ev = asc(draw, evento, f_ev)
    _, a_fe = asc(draw, fecha.upper(), f_fe)
    y_ev = int(alto * cyber.TECHO_BANDA[formato]) + a_ev
    y_fe = y_ev + int(f_fe.size * 0.75) + a_fe
    fin = y_fe + int(ancho * 0.038)
    if fondo:
        draw.rectangle([0, 0, ancho, fin], fill=VERDE)
        draw.rectangle([0, fin, ancho, fin + 6], fill=DORADO)
    else:
        draw.rectangle([margen + 2, y_fe + int(ancho * 0.022), margen + int(ancho * 0.11), y_fe + int(ancho * 0.022) + 6], fill=DORADO)
    primera, _, resto = evento.partition(" ")
    x = margen
    draw.text((x, y_ev), primera, font=f_ev, fill=DORADO, anchor="ls")
    x += draw.textlength(primera + " ", font=f_ev)
    if resto:
        draw.text((x, y_ev), resto, font=f_ev, fill=BLANCO, anchor="ls")
        x += draw.textlength(resto, font=f_ev)
    estrella(draw, x + int(f_ev.size * 0.22), y_ev - int(a_ev * 0.78), int(f_ev.size * 0.13), DORADO)
    cyber.texto_espaciado(draw, (margen + 4, y_fe), fecha.upper(), f_fe, (235, 235, 235), int(ancho * 0.004))
    if derecha:
        y = y_ev - a_ev
        for l in [l.strip().upper() for l in derecha.split("|")]:
            w, a = asc(draw, l, f_de)
            y += a
            draw.text((ancho - margen - w, y), l, font=f_de, fill=BLANCO, anchor="ls")
            y += int(f_de.size * 0.34)
    return fin + 6 if fondo else fin + int(ancho * 0.03)


def preparar_clasica():
    cyber.banda = banda_navidad
    cyber.NARANJA = ROJO  # el chip del % (dibujar() lo lee de acá)


# ------------------------------------------------------------------ estilo tarjeta

# Dónde puede ir la tarjeta: 9:16 entre lo que tapa Reels arriba (14%) y el
# 65% (abajo tapa la interfaz); 4:5 dentro del 90% (zona del cuadrado central
# para el precio); 1:1 casi hasta el borde.
TECHO_T = {"45": 0.04, "916": overlay.REELS_TOP + 0.01, "11": 0.045}
PISO_T = {"45": 0.94, "916": overlay.PISO_916, "11": 0.95}


def pastilla(lienzo, texto, formato, y):
    """Pastilla verde arriba a la izquierda: destello dorado + evento y fecha."""
    ancho, _ = FORMATOS[formato]
    margen = int(ancho * 0.06)
    d = ImageDraw.Draw(lienzo)
    f = fuente(F_MODERNA, int(ancho * 0.028), 0)
    aire = int(ancho * 0.0015)
    w, a = asc(d, texto, f)
    w += aire * (len(texto) - 1)
    px, py = int(ancho * 0.028), int(ancho * 0.018)
    r = int(a * 0.55)
    alto_p = a + py * 2
    ancho_p = px + r * 2 + int(ancho * 0.014) + w + px
    d.rounded_rectangle([margen, y, margen + ancho_p, y + alto_p], radius=alto_p // 2, fill=VERDE)
    estrella(d, margen + px + r, y + alto_p // 2, r, DORADO)
    cyber.texto_espaciado(d, (margen + px + r * 2 + int(ancho * 0.014), y + py + a), texto, f, BLANCO, aire)
    return y + alto_p


def contenido_tarjeta(p, formato, d, ancho_max):
    """Renglones de la tarjeta (base relativa al techo de la tarjeta)."""
    ancho, _ = FORMATOS[formato]
    chico = formato == "11"
    f_kick = fuente(F_MODERNA, int(ancho * (0.024 if chico else 0.026)), 2)
    f_tit = fuente(F_MODERNA, int(ancho * float(p.get("tam_titular", 0.050 if chico else 0.056))), 0)
    f_baj = fuente(F_TEXTO, int(ancho * (0.027 if chico else 0.030)), 0)
    f_precio = fuente(F_MODERNA, int(ancho * (0.098 if chico else 0.112)), 8)
    f_chip = fuente(F_MODERNA, int(ancho * (0.028 if chico else 0.031)), 0)
    f_tach = fuente(F_TEXTO, int(ancho * (0.030 if chico else 0.033)), 0)
    f_ben = fuente(F_TEXTO, int(ancho * (0.027 if chico else 0.030)), 10)
    f_lin = fuente(F_MODERNA, int(ancho * (0.040 if chico else 0.045)), 2)
    renglones, y = [], 0

    def sumar(tipo, texto, fnt, aire, **extra):
        nonlocal y
        _, a = asc(d, texto, fnt)
        y += aire + a
        renglones.append({"tipo": tipo, "texto": texto, "fnt": fnt, "base": y, **extra})
        y += int(fnt.size * 0.24)

    if p.get("kicker"):
        sumar("kicker", p["kicker"].upper(), f_kick, 0)
    for i, parte in enumerate(p["titular"].split("|")):
        for linea in overlay.partir(parte.strip(), f_tit, d, ancho_max):
            primera = not any(r["tipo"] == "titular" for r in renglones)
            sumar("titular", linea, f_tit, int(ancho * 0.016) if primera and renglones else int(f_tit.size * 0.02))
    if p.get("bajada"):
        sumar("bajada", p["bajada"], f_baj, int(ancho * 0.010))
    for linea in p.get("lineas_precio") or []:
        # "Jean|$39.999": nombre a la izquierda, precio a la derecha (para combos).
        nombre, _, valor = linea.partition("|")
        sumar("linea_precio", nombre.strip(), f_lin, int(ancho * 0.016), valor=valor.strip())
    if p.get("precio"):
        lista, precio = p.get("lista"), p["precio"]
        extra = {}
        if lista and lista > precio:
            extra = {"chip": f"{off(lista, precio)}% OFF", "f_chip": f_chip, "tachado": pesos(lista), "f_tach": f_tach}
        sumar("precio", pesos(precio), f_precio, int(ancho * 0.020), **extra)
    for i, linea in enumerate((p.get("beneficio") or "").split("|")):
        if linea.strip():
            sumar("beneficio", linea.strip(), f_ben, int(ancho * (0.014 if i == 0 else 0.004)))
    return renglones, y


def tarjeta(p, formato, origen, destino, evento, guia=False):
    ancho, alto = FORMATOS[formato]
    foto = overlay.encajar(Image.open(origen).convert("RGB"), ancho, alto, float(p.get("recorte", 0.5)))
    lienzo = foto.convert("RGBA")

    # Velo suave arriba para que la pastilla se lea en cualquier foto.
    velo = Image.new("L", (ancho, alto), 0)
    dv = ImageDraw.Draw(velo)
    tope = int(alto * (TECHO_T[formato] + 0.10))
    for y in range(tope):
        dv.line([(0, y), (ancho, y)], fill=int(90 * (1 - y / tope) ** 1.6))
    lienzo = Image.composite(Image.new("RGBA", (ancho, alto), (0, 0, 0, 255)), lienzo, velo)

    y_pastilla = int(alto * TECHO_T[formato])
    fin_pastilla = pastilla(lienzo, f"{evento} · {p['fecha']}".upper(), formato, y_pastilla)

    d = ImageDraw.Draw(lienzo)
    margen = int(ancho * 0.06)
    pad = int(ancho * 0.052)
    ancho_t = ancho - margen * 2
    renglones, total = contenido_tarjeta(p, formato, d, ancho_t - pad * 2)
    alto_t = total + pad * 2 - int(ancho * 0.006)
    piso = int(alto * PISO_T[formato])
    if p.get("posicion") == "arriba":
        y_t = fin_pastilla + int(ancho * 0.03)
    else:
        y_t = piso - alto_t
    if y_t < fin_pastilla + int(ancho * 0.02) or y_t + alto_t > piso:
        raise SystemExit(f"✗ {p.get('clave')} {formato}: la tarjeta ocupa {y_t}-{y_t + alto_t}px y no entra entre "
                         f"la pastilla ({fin_pastilla}px) y el piso seguro ({piso}px). Acortá el texto.")

    # Sombra difusa debajo de la tarjeta.
    sombra = Image.new("RGBA", (ancho, alto), (0, 0, 0, 0))
    ds = ImageDraw.Draw(sombra)
    radio = int(ancho * 0.04)
    ds.rounded_rectangle([margen, y_t + int(ancho * 0.012), margen + ancho_t, y_t + alto_t + int(ancho * 0.012)], radius=radio, fill=(0, 0, 0, 110))
    sombra = sombra.filter(ImageFilter.GaussianBlur(int(ancho * 0.022)))
    lienzo = Image.alpha_composite(lienzo, sombra)
    d = ImageDraw.Draw(lienzo)
    d.rounded_rectangle([margen, y_t, margen + ancho_t, y_t + alto_t], radius=radio, fill=(255, 255, 255, 250))
    # Filete dorado arriba de la tarjeta, corto, como un moño.
    d.rounded_rectangle([margen + pad, y_t, margen + pad + int(ancho * 0.09), y_t + 6], radius=3, fill=DORADO)

    x = margen + pad
    techo = y_t + pad
    derecha = margen + ancho_t - pad
    for r in renglones:
        fnt, base = r["fnt"], techo + r["base"]
        if r["tipo"] == "kicker":
            cyber.texto_espaciado(d, (x, base), r["texto"], fnt, VERDE_2, int(ancho * 0.003))
        elif r["tipo"] == "titular":
            d.text((x, base), r["texto"], font=fnt, fill=TINTA, anchor="ls")
        elif r["tipo"] == "bajada":
            d.text((x, base), r["texto"], font=fnt, fill=GRIS, anchor="ls")
        elif r["tipo"] == "linea_precio":
            d.text((x, base), r["texto"], font=fnt, fill=TINTA, anchor="ls")
            w, _ = asc(d, r["valor"], fnt)
            d.text((derecha - w, base), r["valor"], font=fnt, fill=VERDE, anchor="ls")
        elif r["tipo"] == "precio":
            d.text((x, base), r["texto"], font=fnt, fill=VERDE, anchor="ls")
            if "chip" in r:
                w, a = asc(d, r["texto"], fnt)
                x0 = x + w + int(fnt.size * 0.14)
                fc, ft = r["f_chip"], r["f_tach"]
                cw, ca = asc(d, r["chip"], fc)
                px, py = int(fc.size * 0.5), int(fc.size * 0.3)
                y0 = base - a + int(a * 0.04)
                d.rounded_rectangle([x0, y0, x0 + cw + px * 2, y0 + ca + py * 2], radius=(ca + py * 2) // 2, fill=ROJO)
                d.text((x0 + px, y0 + py + ca), r["chip"], font=fc, fill=BLANCO, anchor="ls")
                tw, ta = asc(d, r["tachado"], ft)
                d.text((x0 + 2, base), r["tachado"], font=ft, fill=GRIS, anchor="ls")
                g = max(2, ft.size // 14)
                d.rectangle([x0 - 1, base - ta // 2 - g // 2, x0 + tw + 4, base - ta // 2 + g // 2], fill=GRIS)
                if x0 + max(cw + px * 2, tw) > derecha + int(pad * 0.6):
                    raise SystemExit(f"✗ {p.get('clave')} {formato}: el precio con el % no entra a lo ancho.")
        else:
            d.text((x, base), r["texto"], font=fnt, fill=(52, 52, 52), anchor="ls")

    final = lienzo.convert("RGB")
    final.save(destino, "JPEG", quality=92, optimize=True)
    if guia and formato == "916":
        overlay.guardar_guia(final, destino.replace(".jpg", "_guia.jpg"))
    return y_t, y_t + alto_t


# ------------------------------------------------------------------ banner del home

BANNERS = {"slider": (1920, 823), "mobile": (1080, 1440), "grid": (1200, 1200)}


def fondo_verde(ancho, alto):
    """Degradé verde pino con brillo dorado y destellos tenues (como la sección del home)."""
    base = Image.new("RGB", (ancho, alto), VERDE)
    d = ImageDraw.Draw(base)
    for x in range(ancho):
        t = x / ancho
        c = tuple(int(VERDE[i] + (VERDE_2[i] - VERDE[i]) * (1 - abs(t - 0.5) * 2) * 0.9) for i in range(3))
        d.line([(x, 0), (x, alto)], fill=c)
    brillo = Image.new("L", (ancho, alto), 0)
    db = ImageDraw.Draw(brillo)
    r = int(max(ancho, alto) * 0.45)
    db.ellipse([ancho * 0.08 - r, -r * 0.9, ancho * 0.08 + r, r * 1.1], fill=30)
    brillo = brillo.filter(ImageFilter.GaussianBlur(r // 3))
    base = Image.composite(Image.new("RGB", (ancho, alto), DORADO), base, brillo)
    capa = Image.new("RGBA", (ancho, alto), (0, 0, 0, 0))
    dc = ImageDraw.Draw(capa)
    paso = int(min(ancho, alto) * 0.16)
    import random
    rnd = random.Random(7)
    for yy in range(0, alto, paso):
        for xx in range(0, ancho, paso):
            estrella(dc, xx + rnd.randint(0, paso), yy + rnd.randint(0, paso), rnd.randint(4, 11), DORADO + (38,))
    return Image.alpha_composite(base.convert("RGBA"), capa).convert("RGB")


def banner(spec, b, nombre, destino):
    ancho, alto = BANNERS[nombre]
    lienzo = fondo_verde(ancho, alto)
    origen = b.get(f"fuente_{nombre}", b["fuente"])
    recorte = float(b.get(f"recorte_{nombre}", b.get("recorte", 0.5)))
    if nombre == "slider":
        ancho_foto = int(ancho * 0.44)
        foto = overlay.encajar(Image.open(origen).convert("RGB"), ancho_foto, alto, recorte)
        mascara = Image.new("L", (ancho_foto, alto), 255)
        dm = ImageDraw.Draw(mascara)
        tramo = int(ancho * 0.12)
        for x in range(tramo):
            dm.line([(x, 0), (x, alto)], fill=int(255 * (x / tramo) ** 1.2))
        lienzo.paste(foto, (ancho - ancho_foto, 0), mascara)
        x, y = int(ancho * 0.19), int(alto * 0.20)       # dentro del 62% central
        k = alto / 823 * 0.86
        limite = int(ancho * 0.62)
    else:
        alto_foto = int(alto * 0.40)
        foto = overlay.encajar(Image.open(origen).convert("RGB"), ancho, alto_foto, recorte)
        mascara = Image.new("L", (ancho, alto_foto), 255)
        dm = ImageDraw.Draw(mascara)
        tramo = int(alto * 0.10)
        for y in range(tramo):
            dm.line([(0, y), (ancho, y)], fill=int(255 * (y / tramo) ** 1.2))
        lienzo.paste(foto, (0, alto - alto_foto), mascara)
        x, y = int(ancho * 0.08), int(alto * 0.09)
        k = ancho / 1080 * (1.08 if nombre == "mobile" else 0.9)
        limite = ancho - int(ancho * 0.06)

    d = ImageDraw.Draw(lienzo)
    f_ofe = fuente(F_MODERNA, int(40 * k), 2)
    f_ev = fuente(F_TITULAR, int(150 * k), 8)
    f_fe = fuente(F_MODERNA, int(34 * k), 2)
    f_chip = fuente(F_MODERNA, int(36 * k), 2)

    _, a = asc(d, "OFERTAS DE", f_ofe)
    y += a
    cyber.texto_espaciado(d, (x + 4, y), "OFERTAS DE", f_ofe, BLANCO, int(8 * k))
    _, a = asc(d, "NAVIDAD", f_ev)
    y += int(a * 1.12)
    d.text((x, y), "NAVIDAD", font=f_ev, fill=DORADO, anchor="ls")
    w, _ = asc(d, "NAVIDAD", f_ev)
    estrella(d, x + w + int(f_ev.size * 0.16), y - int(a * 0.82), int(f_ev.size * 0.12), DORADO)
    y += int(f_fe.size * 1.9)
    d.text((x + 2, y), spec["fecha_banner"], font=f_fe, fill=(232, 236, 233), anchor="ls")
    # Pastillas de precios "desde": blancas con texto verde.
    y += int(f_chip.size * 1.2)
    xc = x
    for chip in b.get("chips", []):
        cw, ca = asc(d, chip, f_chip)
        px, py = int(f_chip.size * 0.6), int(f_chip.size * 0.42)
        if xc + cw + px * 2 > limite:
            xc = x
            y += ca + py * 2 + int(f_chip.size * 0.45)
        d.rounded_rectangle([xc, y, xc + cw + px * 2, y + ca + py * 2], radius=(ca + py * 2) // 2, fill=BLANCO)
        d.text((xc + px, y + py + ca), chip, font=f_chip, fill=VERDE, anchor="ls")
        xc += cw + px * 2 + int(f_chip.size * 0.45)
    y += int(f_chip.size * 2.2)
    if b.get("boton"):
        f_bt = fuente(F_MODERNA, int(36 * k), 0)
        tw, ta = asc(d, b["boton"].upper(), f_bt)
        px, py = int(36 * k), int(22 * k)
        y += int(18 * k)
        d.rounded_rectangle([x, y, x + tw + px * 2, y + ta + py * 2], radius=(ta + py * 2) // 2, fill=DORADO)
        d.text((x + px, y + py + ta), b["boton"].upper(), font=f_bt, fill=VERDE, anchor="ls")
        y += ta + py * 2
    tope = alto if nombre == "slider" else alto - int(alto * 0.40) + int(alto * 0.04)
    if y > tope:
        raise SystemExit(f"✗ banner {b['clave']} {nombre}: el texto llega a {y}px y el máximo es {tope}px.")
    lienzo.save(destino, "JPEG", quality=90, optimize=True)


# ------------------------------------------------------------------ main

def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if len(args) < 2:
        print(__doc__)
        sys.exit(1)
    spec_path, out = args
    spec = json.load(open(spec_path))
    base = os.path.dirname(os.path.abspath(spec_path))
    solo = next((a.split("=", 1)[1].split(",") for a in sys.argv if a.startswith("--solo=")), None)
    guia = "--guia" in sys.argv

    if "--banners" in sys.argv:
        for nombre in BANNERS:
            os.makedirs(os.path.join(out, "banners", nombre), exist_ok=True)
        for b in spec["banners"]:
            if solo and b["clave"] not in solo:
                continue
            for nombre in BANNERS:
                destino = os.path.join(out, "banners", nombre, f"{b['clave']}_{nombre}.jpg")
                banner(spec, b, nombre, destino)
                print(f"  ✓ {destino}")
        return

    preparar_clasica()
    evento = spec.get("evento", "NAVIDAD BLACKS")
    derecha = spec.get("banda_derecha")
    for f in FORMATOS:
        os.makedirs(os.path.join(out, f), exist_ok=True)
    for p in spec["piezas"]:
        if solo and p["clave"] not in solo:
            continue
        p = {"fecha": spec.get("fecha", ""), **p}
        for formato in FORMATOS:
            rel = p.get(f"fuente_{formato}") or (p.get("fuente_45") if formato == "11" else None)
            if not rel:
                continue
            origen = rel if os.path.isabs(rel) else os.path.join(base, rel)
            if not os.path.exists(origen):
                print(f"  ✗ falta {origen}")
                continue
            destino = os.path.join(out, formato, f"{p['clave']}_{formato}.jpg")
            pf = cyber.para_formato(p, formato)
            for campo in ("posicion", "recorte", "tam_titular"):
                if f"{campo}_{formato}" in p:
                    pf[campo] = p[f"{campo}_{formato}"]
            if p.get("estilo") == "tarjeta":
                techo, piso = tarjeta(pf, formato, origen, destino, spec.get("evento_corto", evento), guia)
            else:
                techo, piso = cyber.componer(pf, formato, origen, destino, evento, derecha, guia)
            alto = FORMATOS[formato][1]
            print(f"  ✓ {destino}  texto {100 * techo // alto}%–{100 * piso // alto}% del alto")


if __name__ == "__main__":
    main()
