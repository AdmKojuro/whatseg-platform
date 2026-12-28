#include <ESP8266WiFi.h>
#include <ESP8266WebServer.h>
#include <EEPROM.h>
#include <PubSubClient.h>

ESP8266WebServer server(80);

// Modulo rele ESP-01:
//   RELE_SERIAL true  -> version con STC15: el rele se maneja por serie a 9600
//   RELE_SERIAL false -> version simple: rele en GPIO0, activo en BAJO
#define RELE_SERIAL true
#define RELE_PIN 0
#define RELE_ACTIVO_BAJO true
#define SERIAL_BAUD (RELE_SERIAL ? 9600 : 115200)

inline void setRele(bool on) {
#if RELE_SERIAL
  static const uint8_t cmdOn[]  = {0xA0, 0x01, 0x01, 0xA2};
  static const uint8_t cmdOff[] = {0xA0, 0x01, 0x00, 0xA1};
  if (on) Serial.write(cmdOn, sizeof(cmdOn));
  else    Serial.write(cmdOff, sizeof(cmdOff));
  Serial.flush();
#else
  digitalWrite(RELE_PIN, (on != RELE_ACTIVO_BAJO) ? HIGH : LOW);
#endif
}
#define LED_WIFI 2   // LED azul del ESP-01S (GPIO2, activo en bajo)
#define EEPROM_SIZE 128

String savedSSID = "";
String savedPASS = "";

bool relayActivo = false;
unsigned long relayOffAt = 0;

// ===== DATOS WHATSEG =====
const char* device_id  = "whatseg-022";
const char* mqtt_server = "187.77.5.214";
const int   mqtt_port   = 1883;
const char* mqtt_user   = "esp8266_device";
const char* mqtt_pass   = "63e5619c141239b4ccbb319d8e1e5c3a";

// ===== MQTT =====
WiFiClient    wifiClient;
PubSubClient  mqttClient(wifiClient);

bool          mqttConectado     = false;
unsigned long mqttLastReconnect = 0;
unsigned long mqttLastHeartbeat = 0;
#define HEARTBEAT_INTERVAL 25000

// ---------------- EEPROM ----------------
void writeStringToEEPROM(int addr, const String& data, int maxLen) {
  for (int i = 0; i < maxLen; i++) {
    EEPROM.write(addr + i, i < (int)data.length() ? data[i] : 0);
  }
}

String readStringFromEEPROM(int addr, int maxLen) {
  char data[maxLen + 1];
  for (int i = 0; i < maxLen; i++) {
    data[i] = EEPROM.read(addr + i);
  }
  data[maxLen] = '\0';
  return String(data);
}

// ---------------- Utilidades ----------------
String wifiStatusText() {
  return WiFi.status() == WL_CONNECTED ? "Conectado" : "No conectado";
}

String mqttStatusText() {
  return mqttConectado ? "Conectado" : "Desconectado";
}

String relayStatusText() {
  return relayActivo ? "Encendido" : "Apagado";
}

String rssiText() {
  if (WiFi.status() != WL_CONNECTED) return "-- dBm";
  return String(WiFi.RSSI()) + " dBm";
}

String uptimeText() {
  unsigned long s = millis() / 1000;
  unsigned long h = s / 3600;
  unsigned long m = (s % 3600) / 60;
  unsigned long sec = s % 60;
  return String(h) + "h " + String(m) + "m " + String(sec) + "s";
}

String topicBase() {
  return String("whatseg/") + device_id;
}

String availableNetworksOptions() {
  String out = "<option value=''>Selecciona una red...</option>";
  int n = WiFi.scanNetworks();
  if (n <= 0) return out;

  for (int i = 0; i < n; i++) {
    String ssid = WiFi.SSID(i);
    if (!ssid.length()) continue;

    out += "<option value='";
    out += ssid;
    out += "'";
    if (ssid == savedSSID) out += " selected";
    out += ">";
    out += ssid;
    out += "</option>";
  }
  return out;
}

String buildShareText() {
  String base = topicBase();
  String msg = "";

  msg += "WHATSEG - DATOS DE INTEGRACION\n";
  msg += "----------------------------------\n";
  msg += "Device ID: " + String(device_id) + "\n";
  msg += "Estado WiFi: " + wifiStatusText() + "\n";
  msg += "SSID guardado: " + savedSSID + "\n";
  msg += "SSID conectado: " + WiFi.SSID() + "\n";
  msg += "IP local: " + WiFi.localIP().toString() + "\n";
  msg += "IP AP: " + WiFi.softAPIP().toString() + "\n";
  msg += "MAC: " + WiFi.macAddress() + "\n";
  msg += "RSSI: " + rssiText() + "\n";
  msg += "Estado MQTT: " + mqttStatusText() + "\n";
  msg += "Broker MQTT: " + String(mqtt_server) + "\n";
  msg += "Puerto MQTT: " + String(mqtt_port) + "\n";
  msg += "Usuario MQTT: " + String(mqtt_user) + "\n";
  msg += "Topic base: " + base + "\n";
  msg += "Topic status: " + base + "/status\n";
  msg += "Topic event: " + base + "/event\n";
  msg += "Topic cmd: " + base + "/cmd\n";
  msg += "Comandos soportados: status, relay_on, relay_on:5, relay_off, restart\n";
  msg += "Estado rele: " + relayStatusText() + "\n";
  msg += "Uptime: " + uptimeText() + "\n";

  return msg;
}

// ---------------- MQTT Callback ----------------
void mqttCallback(char* topic, byte* payload, unsigned int length) {
  String cmd = "";
  for (unsigned int i = 0; i < length; i++) {
    cmd += (char)payload[i];
  }
  cmd.trim();

  Serial.print("[MQTT] Comando recibido: ");
  Serial.println(cmd);

  if (cmd == "relay_off") {
    setRele(false);
    relayActivo = false;

  } else if (cmd == "relay_on") {
    setRele(true);
    relayActivo = true;
    relayOffAt = 0; // sin tiempo límite

  } else if (cmd.startsWith("relay_on:")) {
    int segundos = cmd.substring(9).toInt();
    if (segundos < 1) segundos = 1;
    if (segundos > 120) segundos = 120;
    setRele(true);
    relayActivo = true;
    relayOffAt = millis() + ((unsigned long)segundos * 1000UL);

  } else if (cmd == "restart") {
    delay(500);
    ESP.restart();

  } else if (cmd == "status") {
    String base = topicBase();
    String info = "ok|relay:" + relayStatusText() + "|uptime:" + uptimeText();
    mqttClient.publish((base + "/event").c_str(), info.c_str());
  }
}

// ---------------- MQTT Reconexión ----------------
void mqttReconnect() {
  if (WiFi.status() != WL_CONNECTED) return;
  if (mqttClient.connected()) return;

  unsigned long now = millis();
  if (now - mqttLastReconnect < 5000) return;
  mqttLastReconnect = now;

  String base = topicBase();
  String willTopic = base + "/will";

  Serial.print("[MQTT] Conectando a ");
  Serial.print(mqtt_server);
  Serial.print(":");
  Serial.println(mqtt_port);

  String clientId = String("whatseg_") + device_id + "_" + String(millis());

  bool ok = mqttClient.connect(
    clientId.c_str(),
    mqtt_user,
    mqtt_pass,
    willTopic.c_str(),  // LWT topic
    1,                  // LWT QoS
    true,               // LWT retained
    "offline"           // LWT payload
  );

  if (ok) {
    mqttConectado = true;
    Serial.println("[MQTT] Conectado");

    // Anunciar que estamos online
    mqttClient.publish((base + "/status").c_str(), "online", false);

    // Suscribirse a comandos
    mqttClient.subscribe((base + "/cmd").c_str(), 1);
    Serial.print("[MQTT] Suscripto a: ");
    Serial.println(base + "/cmd");

  } else {
    mqttConectado = false;
    Serial.print("[MQTT] Error rc=");
    Serial.println(mqttClient.state());
  }
}

// ---------------- WiFi externo ----------------
void conectarWifiGuardado() {
  savedSSID = readStringFromEEPROM(0, 32);
  savedPASS = readStringFromEEPROM(32, 64);

  savedSSID.trim();
  savedPASS.trim();

  if (savedSSID.length() == 0) {
    Serial.println("No hay red guardada");
    return;
  }

  WiFi.begin(savedSSID.c_str(), savedPASS.c_str());

  Serial.print("Conectando a: ");
  Serial.println(savedSSID);

  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 15000) {
    delay(500);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("WiFi conectado");
    Serial.print("IP local: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("No conecto al WiFi externo");
  }
}

// ---------------- Web ----------------
String page(String mensaje = "") {
  String base = topicBase();
  String html = "";

  html += "<!DOCTYPE html><html><head><meta charset='UTF-8'>";
  html += "<meta name='viewport' content='width=device-width, initial-scale=1'>";
  html += "<title>Whatseg</title>";
  html += "<style>";
  html += "body{font-family:Arial;background:#f4f7f4;margin:0;color:#222;}";
  html += ".w{max-width:420px;margin:auto;padding:12px;}";
  html += ".c{background:#fff;border:1px solid #ddd;border-radius:12px;padding:12px;margin-bottom:10px;}";
  html += "h1{margin:0;text-align:center;color:#0e8e2e;} h1 span{color:#d60000;}";
  html += ".s{text-align:center;color:#666;font-size:12px;margin-top:4px;}";
  html += ".r{margin:6px 0;font-size:14px;word-break:break-word;}";
  html += ".l{display:block;font-size:12px;color:#666;margin-bottom:4px;}";
  html += "input,select{width:100%;padding:10px;border:1px solid #ccc;border-radius:8px;margin-bottom:8px;}";
  html += "button{width:100%;padding:11px;border:none;border-radius:8px;color:#fff;font-weight:bold;}";
  html += ".g{background:#0e8e2e;} .x{background:#666;} .d{background:#d60000;} .b{background:#2563eb;}";
  html += ".m{background:#ecfdf3;border:1px solid #bbf7d0;color:#065f46;border-radius:8px;padding:8px;font-size:13px;}";
  html += ".on{color:#16a34a;font-weight:bold;} .off{color:#dc2626;font-weight:bold;}";
  html += ".mini{font-size:12px;color:#555;word-break:break-word;}";
  html += "</style>";

  html += "<script>";
  html += "function copiarSSID(){var s=document.getElementById('ssid_list');var t=document.getElementById('ssid');if(s&&t&&s.value!=''){t.value=s.value;}}";
  html += "async function guardarWifi(){";
  html += "var ssid=document.getElementById('ssid').value;";
  html += "var pass=document.getElementById('pass').value;";
  html += "var body='ssid='+encodeURIComponent(ssid)+'&pass='+encodeURIComponent(pass);";
  html += "let r=await fetch('/guardar',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:body});";
  html += "alert(await r.text());";
  html += "location.reload();";
  html += "}";
  html += "async function probarConexion(){";
  html += "let r=await fetch('/conectar',{method:'POST'});";
  html += "alert(await r.text());";
  html += "location.reload();";
  html += "}";
  html += "async function activarRele(){";
  html += "var s=document.getElementById('segundos').value;";
  html += "let body='segundos='+encodeURIComponent(s);";
  html += "await fetch('/activar',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:body});";
  html += "location.reload();";
  html += "}";
  html += "async function reiniciarEquipo(){";
  html += "if(!confirm('Reiniciar dispositivo?')) return;";
  html += "await fetch('/reiniciar',{method:'POST'});";
  html += "alert('Reiniciando...');";
  html += "}";
  html += "async function compartirInfo(){";
  html += "let r=await fetch('/sharetext');";
  html += "let t=await r.text();";
  html += "if(navigator.share){";
  html += "try{await navigator.share({title:'WHATSEG',text:t});}catch(e){}";
  html += "}else{";
  html += "window.open('https://wa.me/?text='+encodeURIComponent(t),'_blank');";
  html += "}";
  html += "}";
  html += "</script>";

  html += "</head><body><div class='w'>";

  html += "<div class='c'><h1>WHAT<span>SEG</span></h1>";
  html += "<div class='s'>Panel interno</div>";
  html += "<div class='s'>AP: Whatseg / 192.168.4.1</div>";
  if (mensaje.length()) html += "<div class='m'>" + mensaje + "</div>";
  html += "</div>";

  html += "<div class='c'>";
  html += "<div class='r'><b>Estado WiFi:</b> " + wifiStatusText() + "</div>";
  html += "<div class='r'><b>SSID guardado:</b> " + savedSSID + "</div>";
  html += "<div class='r'><b>SSID conectado:</b> " + WiFi.SSID() + "</div>";
  html += "<div class='r'><b>IP local:</b> " + WiFi.localIP().toString() + "</div>";
  html += "<div class='r'><b>IP AP:</b> " + WiFi.softAPIP().toString() + "</div>";
  html += "<div class='r'><b>MAC:</b> " + WiFi.macAddress() + "</div>";
  html += "<div class='r'><b>RSSI:</b> " + rssiText() + "</div>";
  html += "<div class='r'><b>Estado MQTT:</b> ";
  html += mqttConectado ? "<span class='on'>Conectado</span>" : "<span class='off'>Desconectado</span>";
  html += "</div>";
  html += "<div class='r'><b>Relé:</b> ";
  html += relayActivo ? "<span class='on'>Encendido</span>" : "<span class='off'>Apagado</span>";
  html += "</div>";
  html += "<div class='r'><b>Uptime:</b> " + uptimeText() + "</div>";
  html += "</div>";

  html += "<div class='c'>";
  html += "<div class='r'><b>Información de integración</b></div>";
  html += "<div class='mini'>Device ID: " + String(device_id) + "</div>";
  html += "<div class='mini'>Broker MQTT: " + String(mqtt_server) + "</div>";
  html += "<div class='mini'>Puerto MQTT: " + String(mqtt_port) + "</div>";
  html += "<div class='mini'>Usuario MQTT: " + String(mqtt_user) + "</div>";
  html += "<div class='mini'>Topic base: " + base + "</div>";
  html += "<div class='mini'>Topic status: " + base + "/status</div>";
  html += "<div class='mini'>Topic event: " + base + "/event</div>";
  html += "<div class='mini'>Topic cmd: " + base + "/cmd</div>";
  html += "<div class='mini'>Comandos soportados: status, relay_on, relay_on:5, relay_off, restart</div>";
  html += "<br><button class='b' onclick='compartirInfo()'>Compartir</button>";
  html += "</div>";

  html += "<div class='c'>";
  html += "<label class='l'>Redes disponibles</label>";
  html += "<select id='ssid_list' onchange='copiarSSID()'>";
  html += availableNetworksOptions();
  html += "</select>";
  html += "<label class='l'>SSID</label>";
  html += "<input id='ssid' type='text' value='" + savedSSID + "'>";
  html += "<label class='l'>Contraseña</label>";
  html += "<input id='pass' type='password' value='" + savedPASS + "'>";
  html += "<button class='g' onclick='guardarWifi()'>Guardar WiFi</button>";
  html += "<br><br><button class='x' onclick='probarConexion()'>Conectar a WiFi</button>";
  html += "<br><br><button class='x' onclick='location.reload()'>Actualizar redes</button>";
  html += "</div>";

  html += "<div class='c'>";
  html += "<label class='l'>Tiempo del relé (segundos)</label>";
  html += "<input id='segundos' type='number' min='1' max='120' value='3'>";
  html += "<button class='g' onclick='activarRele()'>Activar relé</button>";
  html += "</div>";

  html += "<div class='c'><button class='d' onclick='reiniciarEquipo()'>Reiniciar dispositivo</button></div>";

  html += "</div></body></html>";
  return html;
}

// ---------------- Rutas ----------------
void handleRoot() {
  server.send(200, "text/html", page());
}

void handleGuardar() {
  String ssid = server.arg("ssid");
  String pass = server.arg("pass");
  ssid.trim();
  pass.trim();

  writeStringToEEPROM(0, ssid, 32);
  writeStringToEEPROM(32, pass, 64);
  EEPROM.commit();

  savedSSID = ssid;
  savedPASS = pass;

  server.send(200, "text/plain", "WiFi guardado correctamente.");
}

void handleConectar() {
  WiFi.disconnect();
  delay(500);
  conectarWifiGuardado();

  if (WiFi.status() == WL_CONNECTED) {
    server.send(200, "text/plain", "Equipo conectado a la red WiFi.");
  } else {
    server.send(200, "text/plain", "No se pudo conectar a la red WiFi.");
  }
}

void handleActivar() {
  int segundos = server.arg("segundos").toInt();
  if (segundos < 1) segundos = 1;
  if (segundos > 120) segundos = 120;

  setRele(true);
  relayActivo = true;
  relayOffAt = millis() + ((unsigned long)segundos * 1000UL);

  server.send(200, "text/plain", "OK");
}

void handleShareText() {
  server.send(200, "text/plain", buildShareText());
}

void handleReiniciar() {
  server.send(200, "text/plain", "Reiniciando...");
  delay(1000);
  ESP.restart();
}

// ---------------- Setup / Loop ----------------
void setup() {
  Serial.begin(SERIAL_BAUD);
  delay(1500);

  EEPROM.begin(EEPROM_SIZE);

#if !RELE_SERIAL
  pinMode(RELE_PIN, OUTPUT);
#endif
  setRele(false);

  pinMode(LED_WIFI, OUTPUT);
  digitalWrite(LED_WIFI, HIGH);

  WiFi.persistent(false);
  WiFi.disconnect(true);
  delay(1000);

  WiFi.mode(WIFI_AP_STA);
  delay(1000);

  bool apOk = WiFi.softAP("Whatseg", "12345678");

  Serial.println();
  Serial.println("=== WHATSEG + WIFI + MQTT ===");
  Serial.print("softAP ok: ");
  Serial.println(apOk ? "SI" : "NO");
  Serial.print("IP AP: ");
  Serial.println(WiFi.softAPIP());

  savedSSID = readStringFromEEPROM(0, 32);
  savedPASS = readStringFromEEPROM(32, 64);
  savedSSID.trim();
  savedPASS.trim();

  if (savedSSID.length() > 0) {
    Serial.println("Intentando conectar a WiFi guardado...");
    conectarWifiGuardado();
  } else {
    Serial.println("No hay WiFi guardado. Solo queda activo el AP Whatseg.");
  }

  // Configurar MQTT
  mqttClient.setServer(mqtt_server, mqtt_port);
  mqttClient.setCallback(mqttCallback);
  mqttClient.setKeepAlive(30);
  mqttClient.setSocketTimeout(10);

  server.on("/", HTTP_GET, handleRoot);
  server.on("/guardar", HTTP_POST, handleGuardar);
  server.on("/conectar", HTTP_POST, handleConectar);
  server.on("/activar", HTTP_POST, handleActivar);
  server.on("/sharetext", HTTP_GET, handleShareText);
  server.on("/reiniciar", HTTP_POST, handleReiniciar);

  server.begin();
  Serial.println("Servidor iniciado");
}

void loop() {
  server.handleClient();

  // Gestión MQTT
  if (WiFi.status() == WL_CONNECTED) {
    if (!mqttClient.connected()) {
      mqttConectado = false;
      mqttReconnect();
    } else {
      mqttClient.loop();
      // Heartbeat: mantiene la conexion viva y actualiza mqtt_last_seen en la DB
      if (millis() - mqttLastHeartbeat >= HEARTBEAT_INTERVAL) {
        mqttLastHeartbeat = millis();
        mqttClient.publish((topicBase() + "/status").c_str(), "online", false);
      }
    }
  }

  // Apagar relé cuando vence el tiempo
  if (relayActivo && relayOffAt > 0 && millis() >= relayOffAt) {
    setRele(false);
    relayActivo = false;
    relayOffAt = 0;
  }

  // LED de estado WiFi
  static unsigned long tBlink = 0;
  static bool ledState = false;

  if (relayActivo) {
    digitalWrite(LED_WIFI, LOW);   // rele activo: LED fijo encendido (activo en bajo)
  } else if (WiFi.status() == WL_CONNECTED) {
    digitalWrite(LED_WIFI, HIGH);
  } else {
    if (millis() - tBlink >= 500) {
      tBlink = millis();
      ledState = !ledState;
      digitalWrite(LED_WIFI, ledState ? LOW : HIGH);
    }
  }
}