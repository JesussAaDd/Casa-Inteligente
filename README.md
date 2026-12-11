# 🏠 Casa Inteligente

Maqueta de una casa de dos pisos controlada por un **ESP32**, con monitoreo y control remoto desde una **página web** sincronizada en tiempo real mediante **Firebase Realtime Database**.

> Proyecto de Ingeniería de Sistemas · Universidad César Vallejo

---

## ✨ Características

- **Casa interactiva en vivo**: dibujo de la maqueta con sus 4 habitaciones, el color del LED de cada una, los componentes (PIR, MQ-2, DHT22, LDR, servo, zumbador) y sus lecturas actuales.
- **Control remoto**: luces de sala, cocina, dormitorio y baño, y puerta principal (servomotor).
- **Modo automático**: el dormitorio se enciende al oscurecer (LDR), el baño al detectar presencia (PIR) y la puerta se abre sola si hay humo.
- **Alarma de humo**: zumbador y LED rojo pitan juntos; la web muestra un banner de alerta y permite **silenciar** el zumbador o **probar** la alarma.
- **Alarma local**: la detección de humo y el zumbador funcionan aunque el ESP32 pierda el WiFi.
- **Escenas rápidas**: "Llegué a casa", "Buenas noches", "Salir de casa", "Todo encendido".
- **Calibración desde la web**: umbrales de humo y de oscuridad ajustables sin reprogramar la placa.
- **Historial y bitácora**: gráficos de temperatura, humedad, humo y luz, más un registro de eventos (humo detectado, puerta, modo).
- **Estado de conexión**: la web avisa cuando la maqueta no envía datos desde hace más de 15 s.
- **Tema claro y oscuro**, y diseño adaptable a celular.

---

## 🧰 Tecnologías

| Parte | Tecnología |
|-------|------------|
| Microcontrolador | ESP32 (placa de 38 pines) |
| Firmware | Arduino C++ · `DHTesp`, `ArduinoJson v7`, `ESP32Servo` |
| Nube | Firebase Realtime Database + Autenticación anónima (API REST) |
| Web | HTML, CSS y JavaScript puro · Firebase JS SDK 10.12 · Chart.js 4.4 |

---

## 📁 Estructura del repositorio

```
Casa-Inteligente/
├── index.html      # estructura de la página y dibujos SVG de los componentes
├── styles.css      # estilos, temas claro/oscuro y animaciones
├── app.js          # lógica: conexión a Firebase, controles, gráficos, bitácora
├── esp32/
│   └── casa_inteligente/
│       └── casa_inteligente.ino   # firmware del ESP32
└── README.md
```

> La carpeta del sketch debe llamarse igual que el archivo `.ino` (`casa_inteligente`) para que el IDE de Arduino lo abra.

---

## 🔌 Componentes y pines

| Componente | Habitación | Pin ESP32 |
|------------|-----------|-----------|
| LED amarillo | Sala | GPIO 27 |
| LED verde | Cocina | GPIO 33 |
| LED naranja | Dormitorio | GPIO 25 |
| LED azul | Baño | GPIO 32 |
| LED rojo (alerta de humo) | Cocina | GPIO 26 |
| Sensor PIR HC-SR501 | Baño | GPIO 14 |
| Sensor MQ-2 (con divisor 10 kΩ + 10 kΩ) | Cocina | GPIO 34 |
| Sensor DHT22 | Dormitorio | GPIO 4 |
| Módulo LDR | Dormitorio | GPIO 35 |
| Servomotor SG90 (puerta) | Sala | GPIO 18 |
| Zumbador activo | Cocina | GPIO 23 |

Alimentación: cargador de **5 V y 2 A**. Cada LED va con una resistencia de **220 Ω**. El MQ-2 se alimenta a 5 V y su salida analógica **debe pasar por el divisor de tensión** antes de entrar al ESP32, que solo tolera 3.3 V.

---

## 🚀 Puesta en marcha

### 1. Firebase

1. Crea un proyecto en [console.firebase.google.com](https://console.firebase.google.com).
2. **Realtime Database** → Crear base de datos.
3. **Authentication** → Método de acceso → activa **Anónimo**.
4. En **Realtime Database → Reglas**, pega y publica:

```json
{
  "rules": {
    "casa": {
      ".read": "auth != null",
      ".write": "auth != null"
    }
  }
}
```

5. Si usas tu propio proyecto, cambia `DB_URL` y `API_KEY` en el `.ino`, y `firebaseConfig` al inicio de `app.js`.

### 2. ESP32

1. Instala desde el Gestor de librerías: **DHT sensor library for ESPx (DHTesp)**, **ArduinoJson (v7)** y **ESP32Servo**.
2. Abre `casa_inteligente.ino` y edita tu red:

```cpp
const char* WIFI_SSID = "TU_WIFI";
const char* WIFI_PASS = "TU_CLAVE";
```

3. Selecciona la placa **ESP32 Dev Module**, carga el código y abre el monitor serie a 115200 baudios.
4. El MQ-2 necesita unos 60 s de calentamiento: durante ese tiempo no se dispara la alarma.

### 3. Página web

Abre la carpeta con un servidor estático (no con doble clic sobre el archivo):

- **VS Code**: extensión *Live Server* → "Open with Live Server".
- **GitHub Pages**: *Settings → Pages → Deploy from a branch → main / root*.
- **Firebase Hosting**: `firebase init hosting` y `firebase deploy`.

Si usas GitHub Pages o Hosting con dominio propio, agrega el dominio en *Firebase → Authentication → Configuración → Dominios autorizados*.

---

## 🗄️ Estructura de datos en Firebase

```
casa/
├── control/      ← la web escribe, el ESP32 lee
├── estado/       ← el ESP32 escribe (cada 2 s), la web lee
├── historial/    ← el ESP32 agrega un registro cada 30 s
└── eventos/      ← bitácora (humo, puerta, modo, pruebas)
```

### `casa/control`

| Campo | Tipo | Descripción |
|-------|------|-------------|
| `sala`, `cocina`, `dormitorio`, `bano` | bool | Encender/apagar cada luz (dormitorio y baño se ignoran en modo auto) |
| `puerta` | bool | `true` = abierta (90°), `false` = cerrada (0°) |
| `modo_auto` | bool | Activa la lógica automática |
| `silenciar` | bool | Silencia el zumbador mientras haya humo (el ESP32 lo reinicia solo) |
| `test_alarma` | bool | Prueba zumbador y LED rojo por 3 s (el ESP32 lo reinicia solo) |
| `umbral_humo` | int | Lectura del MQ-2 a partir de la cual hay alerta (por defecto 1800) |
| `umbral_oscuro` | int | Lectura del LDR a partir de la cual se considera oscuro (por defecto 3700) |

### `casa/estado`

`temperatura`, `humedad`, `humo`, `luz_ambiente`, `oscuro`, `alerta_humo`, `calentando`, `presencia_bano`, `luz_sala`, `luz_cocina`, `luz_dormitorio`, `luz_bano`, `puerta_abierta`, `zumbador_activo`, `silenciada`, `modo_auto`, `umbral_humo`, `umbral_oscuro`, `rssi`, `uptime_s`, `ultimo_ping` (hora del servidor) y `ventilador` (se conserva por compatibilidad: indica alerta de humo activa).

---

## 🧠 Lógica de control

| Salida | Modo manual | Modo automático |
|--------|-------------|-----------------|
| LED sala y cocina | Web | Web (siempre manual) |
| LED dormitorio | Web | Se enciende si está oscuro |
| LED baño | Web | Se enciende si hay presencia (10 s) |
| Puerta (servo) | Web | Se abre sola si hay humo |
| Zumbador y LED rojo | Pitan 300 ms sí / 300 ms no con humo | Igual (siempre activos por seguridad) |

---

## 🛠️ Solución de problemas

| Síntoma | Posible causa |
|---------|---------------|
| La web dice "Sin permiso para leer" | Reglas mal publicadas o autenticación anónima desactivada |
| "Maqueta sin señal" | El ESP32 no tiene WiFi o no logra autenticarse (revisa el monitor serie) |
| El humo marca valores altos siempre | Falta el divisor de tensión o el MQ-2 aún se está calentando; ajusta el umbral en *Calibración* |
| El dormitorio se enciende al revés | Cambia `OSCURO_ES_MAYOR` a `false` en el `.ino` |
| El ESP32 se reinicia al mover el servo | Poca corriente: usa cargador de 5 V / 2 A o una fuente externa para el servo, y el capacitor de 470 µF |
| Falla el inicio de sesión al abrir el HTML | Abre la página desde un servidor (Live Server, Pages), no con doble clic |

---

## 🔒 Seguridad

- **No subas tu contraseña de WiFi** a GitHub. Deja `TU_WIFI` / `TU_CLAVE` en el repositorio.
- La `apiKey` de Firebase de una app web es pública por diseño; la protección real está en las **reglas** de la base de datos y en la autenticación.
- Con autenticación anónima, cualquiera que abra la web puede controlar la casa. Para algo más que un proyecto académico, usa inicio de sesión con correo y reglas por usuario.

---

## 📄 Licencia

Proyecto académico. Puedes usarlo y adaptarlo citando la fuente.
