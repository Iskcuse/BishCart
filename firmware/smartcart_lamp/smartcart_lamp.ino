/*
  SmartCart — лампа статуса + охрана насадки (ESP32 DevKit, Bluetooth LE)

  Телефон-терминал по Bluetooth присылает одну букву:
    'O' — не горит (покупка идёт, всё нормально)
    'Y' — жёлтый  (нужна проверка: 18+, риск ИИ или выборочная проверка)
    'G' — зелёный (оплачено)
    'R' — красный (оплата не прошла, нужен сотрудник) — мигает
    'A' — ТРЕВОГА (тележка вне геозоны / снимают насадку): красный+жёлтый мигают, пищит сирена
    'S' — короткая вспышка при скане товара

  Насадка сама сообщает телефону (уведомление BLE):
    'T' — крепление вскрыто (датчик разомкнут) — насадка САМА включает сирену, даже без телефона
    't' — крепление снова закрыто

  Подключение (каждый светодиод через резистор 220–330 Ом):
    D25 → резистор → длинная ножка КРАСНОГО светодиода, короткая ножка → GND
    D26 → резистор → длинная ножка ЖЁЛТОГО  светодиода, короткая ножка → GND
    D27 → резистор → длинная ножка ЗЕЛЁНОГО светодиода, короткая ножка → GND
    D32 → активный зуммер (+), минус зуммера → GND          (сирена; можно не ставить)
    D33 → геркон / концевик крепления → GND                  (датчик вскрытия; можно не ставить)
          Замкнут — насадка закреплена на тележке. Разомкнут — крепление сняли.
          Если датчика нет — оставьте D33 соединённым с GND проводом (или поставьте TAMPER_ENABLED 0).
  Синий светодиод на плате (D2): медленно мигает — ждёт телефон, горит — телефон подключён.

  Крепление насадки: хомут под спецключ (как у антикражных рамок). Снять насадку можно только
  ключом сотрудника — геркон стоит под замком, без ключа его не разомкнуть незаметно.

  Arduino IDE: Плата «ESP32 Dev Module» (пакет esp32 by Espressif), порт — COM/ttyUSB.
  Для проверки без телефона: Serial Monitor 115200, отправьте Y, G, R, A или O.
*/

#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>

#define PIN_RED     25
#define PIN_YELLOW  26
#define PIN_GREEN   27
#define PIN_BUZZER  32
#define PIN_TAMPER  33
#define PIN_BOARD   2
#define TAMPER_ENABLED 1

// Должны совпадать с js/config.js → lamp
#define SERVICE_UUID "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
#define CHAR_UUID    "6e400002-b5a3-f393-e0a9-e50e24dcca9e"   // телефон → насадка
#define NOTIFY_UUID  "6e400003-b5a3-f393-e0a9-e50e24dcca9e"   // насадка → телефон
#define DEVICE_NAME  "SmartCart-Lamp-7"   // номер тележки — для красоты

volatile char state = 'O';
volatile bool flashScan = false;
bool clientConnected = false;
bool tampered = false;
unsigned long tamperSince = 0;
BLEServer *server = nullptr;
BLECharacteristic *notifyCh = nullptr;

void showColor(bool r, bool y, bool g) {
  digitalWrite(PIN_RED, r);
  digitalWrite(PIN_YELLOW, y);
  digitalWrite(PIN_GREEN, g);
}

void notifyPhone(const char *msg) {
  if (notifyCh && clientConnected) { notifyCh->setValue((uint8_t *)msg, strlen(msg)); notifyCh->notify(); }
}

void applyCommand(char c) {
  if (c == 'S') { flashScan = true; return; }
  if (c == 'O' || c == 'Y' || c == 'G' || c == 'R' || c == 'A') {
    state = c;
    Serial.printf("Статус: %c\n", c);
  }
}

class ServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer *s) override {
    clientConnected = true;
    Serial.println("Телефон подключён");
  }
  void onDisconnect(BLEServer *s) override {
    clientConnected = false;
    Serial.println("Телефон отключился — снова ждём");
    delay(200);
    BLEDevice::startAdvertising();
  }
};

class CharCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *ch) override {
    // .c_str() работает и в старых (std::string), и в новых (String) версиях ядра ESP32
    String v = String(ch->getValue().c_str());
    for (size_t i = 0; i < v.length(); i++) applyCommand(v[i]);
  }
};

void bootAnimation() {
  for (int i = 0; i < 2; i++) {
    showColor(1, 0, 0); delay(150);
    showColor(0, 1, 0); delay(150);
    showColor(0, 0, 1); delay(150);
  }
  showColor(0, 0, 0);
  digitalWrite(PIN_BUZZER, HIGH); delay(40); digitalWrite(PIN_BUZZER, LOW);
}

void checkTamper(unsigned long t) {
#if TAMPER_ENABLED
  bool open = digitalRead(PIN_TAMPER) == HIGH;   // подтяжка вверх: разомкнут → HIGH
  if (open && !tampered) {
    if (!tamperSince) tamperSince = t;
    if (t - tamperSince > 300) {                 // антидребезг 0,3 с
      tampered = true;
      Serial.println("ВСКРЫТИЕ КРЕПЛЕНИЯ!");
      notifyPhone("T");
    }
  } else if (!open) {
    tamperSince = 0;
    if (tampered) { tampered = false; notifyPhone("t"); Serial.println("Крепление закрыто"); }
  }
#endif
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_RED, OUTPUT);
  pinMode(PIN_YELLOW, OUTPUT);
  pinMode(PIN_GREEN, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_BOARD, OUTPUT);
  pinMode(PIN_TAMPER, INPUT_PULLUP);
  bootAnimation();

  BLEDevice::init(DEVICE_NAME);
  server = BLEDevice::createServer();
  server->setCallbacks(new ServerCallbacks());
  BLEService *service = server->createService(SERVICE_UUID);
  BLECharacteristic *ch = service->createCharacteristic(
      CHAR_UUID,
      BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR);
  ch->setCallbacks(new CharCallbacks());
  notifyCh = service->createCharacteristic(NOTIFY_UUID, BLECharacteristic::PROPERTY_NOTIFY);
  notifyCh->addDescriptor(new BLE2902());
  service->start();

  BLEAdvertising *adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(SERVICE_UUID);
  adv->setScanResponse(true);
  BLEDevice::startAdvertising();
  Serial.println("SmartCart-лампа готова. Ждём телефон по Bluetooth…");
}

void loop() {
  // команды из Serial Monitor — для проверки без телефона
  while (Serial.available()) applyCommand(toupper(Serial.read()));

  unsigned long t = millis();
  checkTamper(t);

  if (flashScan) {               // быстрая вспышка при скане
    flashScan = false;
    showColor(0, 0, 1); delay(80);
    showColor(0, 0, 0); delay(60);
  }

  // вскрытие крепления — тревога сразу, даже если телефон разряжен или его унесли
  char s = tampered ? 'A' : state;
  bool siren = false;
  switch (s) {
    case 'Y': showColor(0, 1, 0); break;
    case 'G': showColor(0, 0, 1); break;
    case 'R': showColor((t / 300) % 2, 0, 0); break;                       // мигает красным
    case 'A': { bool ph = (t / 250) % 2; showColor(ph, !ph, 0); siren = (t / 500) % 2; break; }  // красный↔жёлтый + сирена
    default:  showColor(0, 0, 0); break;
  }
  digitalWrite(PIN_BUZZER, siren ? HIGH : LOW);

  // синий светодиод платы: горит — подключено, мигает — ждём
  digitalWrite(PIN_BOARD, clientConnected ? HIGH : ((t / 700) % 2));
  delay(20);
}
