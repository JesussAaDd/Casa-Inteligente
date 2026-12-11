/*
  Casa inteligente v2 - ESP32 + Firebase Realtime Database (REST)

  Librerías (Gestor de librerías): DHT sensor library for ESPx (DHTesp),
  ArduinoJson (v7), ESP32Servo

  Novedades respecto a la v1
  - La alarma de humo (zumbador + LED rojo) funciona AUNQUE no haya WiFi:
    toda la comunicación con Firebase corre en una tarea aparte (núcleo 0).
  - Conexión HTTPS reutilizada (keep-alive): menos retardo en cada petición.
  - Renovación de token con refreshToken, reintento cada 10 s y re-login si hay 401.
  - Reconexión WiFi sin bloquear el programa.
  - Histéresis en humo y luz (no parpadea cerca del umbral).
  - Calentamiento del MQ-2 (primeros 60 s no dispara alarma).
  - Nuevos controles desde la web: silenciar zumbador, probar alarma,
    umbral_humo y umbral_oscuro ajustables.
  - Nuevo nodo /casa/eventos (bitácora) y más campos en /casa/estado.
*/
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <DHTesp.h>
#include <ESP32Servo.h>

// ================== WIFI ==================
const char* WIFI_SSID = "***";      // <-- cambia por tu red
const char* WIFI_PASS = "***";     // <-- y su contraseña

// ================== FIREBASE ==================
const char* DB_URL  = "https://casa-inteligente-b120b-default-rtdb.firebaseio.com";
const char* API_KEY = "AIzaSyA6Rpsygq8C8hK3WOp8746w-Vt9awQsXhg";

// ================== PINES ==================
#define PIN_DHT      4
#define PIN_MQ2      34
#define PIN_LDR      35
#define PIN_PIR      14
#define PIN_SALA     27   // LED amarillo
#define PIN_COCINA   33   // LED verde
#define PIN_DORM     25   // LED naranja
#define PIN_BANO     32   // LED azul
#define PIN_VENT     26   // LED rojo de alerta (cocina)
#define PIN_SERVO    18
#define PIN_BUZZER   23   // zumbador activo (cocina)

// ================== UMBRALES ==================
const int  UMBRAL_HUMO_DEF   = 1800;   // MQ-2: mayor = humo (ajustable desde la web)
const int  UMBRAL_OSCURO_DEF = 3700;   // LDR: mayor = oscuro (ajustable desde la web)
const bool OSCURO_ES_MAYOR   = true;   // si te sale al revés, cámbialo a false
const int  HISTERESIS_HUMO   = 150;
const int  HISTERESIS_LUZ    = 100;
const unsigned long BANO_HOLD_MS          = 10000;  // baño encendido 10 s tras movimiento
const unsigned long CALENTAMIENTO_MQ2_MS  = 60000;  // el MQ-2 necesita calentarse
const unsigned long TEST_ALARMA_MS        = 3000;   // duración de "Probar alarma"

// ================== TIEMPOS ==================
const unsigned long T_SENSORES  = 100;     // leer MQ-2, LDR y PIR
const unsigned long T_DHT       = 2500;    // el DHT22 admite una lectura cada 2 s
const unsigned long T_CONTROL   = 1500;    // leer control desde Firebase
const unsigned long T_ESTADO    = 2000;    // subir estado
const unsigned long T_HISTORIAL = 30000;   // guardar en historial
const unsigned long TOKEN_RENOVAR_MS = 3000000UL;  // 50 min

DHTesp dht;
Servo puerta;

// ---------------------------------------------------------
// Variables compartidas entre el loop (núcleo 1) y la tarea de red (núcleo 0).
// Son datos de 32 bits o menos: en el ESP32 se leen/escriben de forma atómica.

// Control (desde la web)
bool cSala = false, cCocina = false, cDorm = false, cBano = false, cPuerta = false;
bool modoAuto = false, cSilenciar = false;
int  umbralHumo = UMBRAL_HUMO_DEF, umbralOscuro = UMBRAL_OSCURO_DEF;
unsigned long testHasta = 0;
bool limpiarSilencio = false;

// Estado
float temperatura = 0, humedad = 0;
int   humo = 0, luz = 0;
bool  alertaHumo = false, presencia = false, oscuro = false, calentando = true;
bool  puertaAbierta = false, silenciada = false, zumbadorOn = false;
bool  lSala = false, lCocina = false, lDorm = false, lBano = false;
unsigned long ultimaPresencia = 0;
unsigned long tSensores = 0, tDHT = 0, tSerial = 0;

// ---------------------------------------------------------
// Bitácora de eventos (cola segura entre tareas)
struct Evento { char tipo[12]; char msg[64]; };
QueueHandle_t colaEv = nullptr;

void evento(const char* tipo, const char* msg) {
  if (!colaEv) return;
  Evento e;
  strlcpy(e.tipo, tipo, sizeof(e.tipo));
  strlcpy(e.msg, msg, sizeof(e.msg));
  xQueueSend(colaEv, &e, 0);
}

// =========================================================
//  SENSORES Y SALIDAS (loop principal, no depende de la red)
// =========================================================
int leerAdcProm(int pin) {
  long s = 0;
  for (int i = 0; i < 8; i++) s += analogRead(pin);
  return (int)(s / 8);
}

void leerSensores() {
  humo = leerAdcProm(PIN_MQ2);
  luz  = leerAdcProm(PIN_LDR);

  if (digitalRead(PIN_PIR) == HIGH) ultimaPresencia = millis();
  presencia = (ultimaPresencia != 0) && (millis() - ultimaPresencia < BANO_HOLD_MS);

  // Luz ambiente con histéresis
  int d = OSCURO_ES_MAYOR ? (luz - umbralOscuro) : (umbralOscuro - luz);
  if (!oscuro && d > HISTERESIS_LUZ) oscuro = true;
  else if (oscuro && d < -HISTERESIS_LUZ) oscuro = false;

  // Humo con histéresis y calentamiento
  calentando = millis() < CALENTAMIENTO_MQ2_MS;
  bool antes = alertaHumo;
  if (calentando) alertaHumo = false;
  else if (!alertaHumo && humo > umbralHumo) alertaHumo = true;
  else if (alertaHumo && humo < umbralHumo - HISTERESIS_HUMO) alertaHumo = false;

  if (alertaHumo != antes) {
    char m[64];
    if (alertaHumo) snprintf(m, sizeof(m), "Humo detectado en la cocina (%d)", humo);
    else            snprintf(m, sizeof(m), "Humo despejado (%d)", humo);
    evento(alertaHumo ? "alerta" : "ok", m);
  }
}

void leerDHT() {
  TempAndHumidity th = dht.getTempAndHumidity();
  if (dht.getStatus() == DHTesp::ERROR_NONE && !isnan(th.temperature)) {
    temperatura = th.temperature;
    humedad = th.humidity;
  }
}

void aplicarSalidas() {
  // Sala y cocina: siempre manuales
  lSala = cSala;
  lCocina = cCocina;

  static bool modoPrev = false;
  if (modoAuto != modoPrev) {
    modoPrev = modoAuto;
    evento("modo", modoAuto ? "Modo automatico activado" : "Modo manual activado");
  }

  if (modoAuto) {
    lDorm = oscuro;      // dormitorio: se enciende si está oscuro
    lBano = presencia;   // baño: se enciende si hay presencia
  } else {
    lDorm = cDorm;
    lBano = cBano;
  }

  // Puerta: manual; en modo auto se abre sola si hay humo
  bool abrir = (modoAuto && alertaHumo) ? true : cPuerta;
  if (abrir != puertaAbierta) {
    puertaAbierta = abrir;
    puerta.write(abrir ? 90 : 0);
    if (abrir && modoAuto && alertaHumo) evento("puerta", "Puerta abierta automaticamente por humo");
    else evento("puerta", abrir ? "Puerta abierta" : "Puerta cerrada");
  }

  digitalWrite(PIN_SALA,   lSala);
  digitalWrite(PIN_COCINA, lCocina);
  digitalWrite(PIN_DORM,   lDorm);
  digitalWrite(PIN_BANO,   lBano);
}

// Zumbador y LED rojo pitan juntos (300 ms ON / 300 ms OFF) mientras haya humo.
// Si la web "silencia" la alarma, el LED rojo sigue parpadeando pero el zumbador calla.
void actualizarAlarma() {
  bool test = millis() < testHasta;
  silenciada = alertaHumo && cSilenciar;
  zumbadorOn = (alertaHumo && !cSilenciar) || test;
  bool blink = ((millis() / 300) % 2) == 0;
  digitalWrite(PIN_BUZZER, zumbadorOn && blink);
  digitalWrite(PIN_VENT, (alertaHumo || test) && blink);
}

// =========================================================
//  FIREBASE (todo este bloque corre en la tarea de red)
// =========================================================
String idToken = "", refreshToken = "";
unsigned long tokenMs = 0;
int authFallos = 0;
WiFiClientSecure cliDB;   // conexión reutilizada con la base de datos

bool okHttp(int c) { return c == 200 || c == 204; }

String urlDB(const String& path, bool silent) {
  String u = String(DB_URL) + path + ".json";
  char sep = '?';
  if (idToken.length()) { u += "?auth=" + idToken; sep = '&'; }
  if (silent) { u += sep; u += "print=silent"; }
  return u;
}

// GET/PATCH/POST con reintento si la conexión reutilizada estaba caída
int dbRequest(const char* metodo, const String& path, const String& body,
              String* resp = nullptr, bool silent = false) {
  for (int intento = 0; intento < 2; intento++) {
    HTTPClient http;
    http.setTimeout(5000);
    http.setReuse(false);
    int code = -1;
    if (http.begin(cliDB, urlDB(path, silent))) {
      http.addHeader("Content-Type", "application/json");
      if (strcmp(metodo, "GET") == 0) code = http.GET();
      else code = http.sendRequest(metodo, body);
      if (code > 0) {
        String r = http.getString();          // se lee siempre para dejar limpia la conexión
        if (resp) *resp = r;
      }
      http.end();
    }
    if (code > 0) {
      if (code == 401 || code == 403) { idToken = ""; }   // token vencido o sin permiso: re-login
      return code;
    }
    cliDB.stop();   // conexión caída: reintenta con una nueva
  }
  return -1;
}

bool authPost(const String& url, const char* ctype, const String& body, JsonDocument& d) {
  WiFiClientSecure cli; cli.setInsecure();
  HTTPClient http;
  http.setTimeout(6000);
  bool ok = false;
  if (http.begin(cli, url)) {
    http.addHeader("Content-Type", ctype);
    int code = http.POST(body);
    if (code == 200) ok = !deserializeJson(d, http.getString());
    else Serial.printf("Auth HTTP %d\n", code);
    http.end();
  }
  return ok;
}

bool autenticar() {
  JsonDocument d;
  if (refreshToken.length()) {   // primero intenta renovar sin crear otro usuario
    String url = String("https://securetoken.googleapis.com/v1/token?key=") + API_KEY;
    if (authPost(url, "application/x-www-form-urlencoded",
                 "grant_type=refresh_token&refresh_token=" + refreshToken, d)) {
      idToken = d["id_token"].as<String>();
      String nr = d["refresh_token"].as<String>();
      if (nr.length()) refreshToken = nr;
      tokenMs = millis(); authFallos = 0;
      Serial.println("Token renovado");
      return idToken.length() > 0;
    }
    refreshToken = "";
    d.clear();
  }
  String url = String("https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=") + API_KEY;
  if (authPost(url, "application/json", "{\"returnSecureToken\":true}", d)) {
    idToken = d["idToken"].as<String>();
    refreshToken = d["refreshToken"].as<String>();
    tokenMs = millis(); authFallos = 0;
    Serial.println("Auth anonima OK");
    return idToken.length() > 0;
  }
  authFallos++;
  return false;
}

void leerControl() {
  String r;
  int code = dbRequest("GET", "/casa/control", "", &r);
  if (code != 200) { Serial.printf("GET control fallo: %d\n", code); return; }
  JsonDocument d;
  if (deserializeJson(d, r)) return;

  cSala      = d["sala"]       | false;
  cCocina    = d["cocina"]     | false;
  cDorm      = d["dormitorio"] | false;
  cBano      = d["bano"]       | false;
  cPuerta    = d["puerta"]     | false;
  modoAuto   = d["modo_auto"]  | false;
  cSilenciar = d["silenciar"]  | false;
  umbralHumo   = constrain((int)(d["umbral_humo"]   | UMBRAL_HUMO_DEF),   200, 4000);
  umbralOscuro = constrain((int)(d["umbral_oscuro"] | UMBRAL_OSCURO_DEF), 200, 4000);

  if (d["test_alarma"] | false) {        // "Probar alarma" desde la web
    testHasta = millis() + TEST_ALARMA_MS;
    evento("test", "Prueba de alarma desde la web");
    dbRequest("PATCH", "/casa/control", "{\"test_alarma\":false}", nullptr, true);
  }
}

void subirEstado() {
  JsonDocument d;
  d["temperatura"]    = round(temperatura * 10) / 10.0;
  d["humedad"]        = round(humedad);
  d["humo"]           = humo;
  d["luz_ambiente"]   = luz;
  d["oscuro"]         = oscuro;
  d["alerta_humo"]    = alertaHumo;
  d["calentando"]     = calentando;
  d["presencia_bano"] = presencia;
  d["luz_sala"]       = lSala;
  d["luz_cocina"]     = lCocina;
  d["luz_dormitorio"] = lDorm;
  d["luz_bano"]       = lBano;
  d["ventilador"]     = alertaHumo;       // compatibilidad: indica alerta activa
  d["zumbador_activo"]= zumbadorOn;
  d["silenciada"]     = silenciada;
  d["puerta_abierta"] = puertaAbierta;
  d["modo_auto"]      = modoAuto;
  d["umbral_humo"]    = umbralHumo;
  d["umbral_oscuro"]  = umbralOscuro;
  d["rssi"]           = WiFi.RSSI();
  d["uptime_s"]       = (unsigned long)(millis() / 1000);
  d["ultimo_ping"][".sv"] = "timestamp";  // hora del servidor de Firebase
  String body; serializeJson(d, body);
  int code = dbRequest("PATCH", "/casa/estado", body, nullptr, true);
  if (!okHttp(code)) Serial.printf("PATCH estado fallo: %d\n", code);
}

void guardarHistorial() {
  JsonDocument d;
  d["temperatura"]    = round(temperatura * 10) / 10.0;
  d["humedad"]        = round(humedad);
  d["humo"]           = humo;
  d["luz_ambiente"]   = luz;
  d["alerta_humo"]    = alertaHumo;
  d["presencia_bano"] = presencia;
  d["ventilador"]     = alertaHumo;
  d["timestamp"][".sv"] = "timestamp";
  String body; serializeJson(d, body);
  int code = dbRequest("POST", "/casa/historial", body, nullptr, true);   // POST = id único
  if (!okHttp(code)) Serial.printf("POST historial fallo: %d\n", code);
}

void enviarEventos() {
  Evento e;
  int n = 0;
  while (n++ < 3 && xQueueReceive(colaEv, &e, 0) == pdTRUE) {
    JsonDocument d;
    d["tipo"] = e.tipo;
    d["msg"]  = e.msg;
    d["ts"][".sv"] = "timestamp";
    String body; serializeJson(d, body);
    dbRequest("POST", "/casa/eventos", body, nullptr, true);
  }
}

void tareaRed(void*) {
  cliDB.setInsecure();
  unsigned long tCtl = 0, tEst = 0, tHis = 0, tWifi = 0, tAuth = 0;
  bool wifiOk = false;

  for (;;) {
    unsigned long now = millis();

    // --- WiFi (sin bloquear el resto del programa) ---
    if (WiFi.status() != WL_CONNECTED) {
      if (wifiOk) { wifiOk = false; Serial.println("WiFi perdido"); cliDB.stop(); }
      if (now - tWifi > 10000) {
        tWifi = now;
        Serial.println("Conectando WiFi...");
        WiFi.disconnect();
        WiFi.begin(WIFI_SSID, WIFI_PASS);
      }
      vTaskDelay(pdMS_TO_TICKS(500));
      continue;
    }
    if (!wifiOk) {
      wifiOk = true;
      Serial.println("WiFi OK: " + WiFi.localIP().toString());
      evento("info", "WiFi conectado");
    }

    // --- Token: si falta o está por vencer, reintenta cada 10 s ---
    if (idToken.isEmpty() || now - tokenMs > TOKEN_RENOVAR_MS) {
      if (tAuth == 0 || now - tAuth > 10000) {
        tAuth = now ? now : 1;
        autenticar();
      }
    }
    // Sin token solo se sigue tras 3 fallos (por si las reglas estuvieran abiertas)
    bool puedeDB = idToken.length() || authFallos >= 3;

    if (puedeDB) {
      if (limpiarSilencio) {   // la alarma terminó: el "silencio" ya no aplica
        int c = dbRequest("PATCH", "/casa/control", "{\"silenciar\":false}", nullptr, true);
        if (okHttp(c)) { cSilenciar = false; limpiarSilencio = false; }
      }
      if (now - tCtl >= T_CONTROL)   { tCtl = now; leerControl(); }
      if (now - tEst >= T_ESTADO)    { tEst = now; subirEstado(); }
      if (now - tHis >= T_HISTORIAL) { tHis = now; guardarHistorial(); }
      enviarEventos();
    }
    vTaskDelay(pdMS_TO_TICKS(50));
  }
}

// =========================================================
void setup() {
  Serial.begin(115200);
  pinMode(PIN_PIR, INPUT);
  pinMode(PIN_SALA, OUTPUT);   pinMode(PIN_COCINA, OUTPUT);
  pinMode(PIN_DORM, OUTPUT);   pinMode(PIN_BANO, OUTPUT);
  pinMode(PIN_VENT, OUTPUT);   pinMode(PIN_BUZZER, OUTPUT);
  digitalWrite(PIN_BUZZER, LOW);
  analogReadResolution(12);

  dht.setup(PIN_DHT, DHTesp::DHT22);
  ESP32PWM::allocateTimer(0);
  puerta.setPeriodHertz(50);
  puerta.attach(PIN_SERVO, 500, 2400);
  puerta.write(0);

  colaEv = xQueueCreate(8, sizeof(Evento));
  evento("info", "Maqueta encendida");

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASS);

  // La red va en el núcleo 0; sensores y alarma siguen en el núcleo 1
  xTaskCreatePinnedToCore(tareaRed, "red", 16384, nullptr, 1, nullptr, 0);
}

void loop() {
  unsigned long now = millis();

  if (now - tSensores >= T_SENSORES) { tSensores = now; leerSensores(); }
  if (now - tDHT >= T_DHT)           { tDHT = now; leerDHT(); }

  aplicarSalidas();
  actualizarAlarma();

  if (!alertaHumo && cSilenciar) limpiarSilencio = true;

  if (now - tSerial >= 2000) {
    tSerial = now;
    Serial.printf("T:%.1f H:%.0f Humo:%d Luz:%d PIR:%d Alerta:%d Puerta:%d WiFi:%s\n",
                  temperatura, humedad, humo, luz, presencia, alertaHumo, puertaAbierta,
                  WiFi.status() == WL_CONNECTED ? "OK" : "--");
  }
  delay(10);
}
