/*
  SmartCart — лампа статуса тележки (ESP32 DevKit, Bluetooth LE)

  Телефон-терминал по Bluetooth присылает одну букву:
    'O' — не горит (покупка идёт, всё нормально)
    'Y' — жёлтый  (нужна проверка: 18+ или сигнал ИИ)
    'G' — зелёный (оплачено)
    'R' — красный (оплата не прошла, нужен сотрудник) — мигает
    'S' — короткая вспышка при скане товара

  Подключение (каждый светодиод через резистор 220–330 Ом):
    D25 → резистор → длинная ножка КРАСНОГО светодиода, короткая ножка → GND
    D26 → резистор → длинная ножка ЖЁЛТОГО  светодиода, короткая ножка → GND
    D27 → резистор → длинная ножка ЗЕЛЁНОГО светодиода, короткая ножка → GND
  Синий светодиод на плате (D2): медленно мигает — ждёт телефон, горит — телефон подключён.

  Arduino IDE: Плата «ESP32 Dev Module» (пакет esp32 by Espressif), порт — COM/ttyUSB.
  Для проверки без телефона: Serial Monitor 115200, отправьте Y, G, R или O.
*/

#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>

#define PIN_RED     25
#define PIN_YELLOW  26
#define PIN_GREEN   27
#define PIN_BOARD   2

// Должны совпадать с js/config.js → lamp
#define SERVICE_UUID "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
#define CHAR_UUID    "6e400002-b5a3-f393-e0a9-e50e24dcca9e"
#define DEVICE_NAME  "SmartCart-Lamp-7"   // номер тележки — для красоты

volatile char state = 'O';
volatile bool flashScan = false;
bool clientConnected = false;
BLEServer *server = nullptr;

void showColor(bool r, bool y, bool g) {
  digitalWrite(PIN_RED, r);
  digitalWrite(PIN_YELLOW, y);
  digitalWrite(PIN_GREEN, g);
}

void applyCommand(char c) {
  if (c == 'S') { flashScan = true; return; }
  if (c == 'O' || c == 'Y' || c == 'G' || c == 'R') {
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
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_RED, OUTPUT);
  pinMode(PIN_YELLOW, OUTPUT);
  pinMode(PIN_GREEN, OUTPUT);
  pinMode(PIN_BOARD, OUTPUT);
  bootAnimation();

  BLEDevice::init(DEVICE_NAME);
  server = BLEDevice::createServer();
  server->setCallbacks(new ServerCallbacks());
  BLEService *service = server->createService(SERVICE_UUID);
  BLECharacteristic *ch = service->createCharacteristic(
      CHAR_UUID,
      BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR);
  ch->setCallbacks(new CharCallbacks());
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

  if (flashScan) {               // быстрая вспышка при скане
    flashScan = false;
    showColor(0, 0, 1); delay(80);
    showColor(0, 0, 0); delay(60);
  }

  switch (state) {
    case 'Y': showColor(0, 1, 0); break;
    case 'G': showColor(0, 0, 1); break;
    case 'R': showColor((t / 300) % 2, 0, 0); break;   // мигает красным
    default:  showColor(0, 0, 0); break;
  }

  // синий светодиод платы: горит — подключено, мигает — ждём
  digitalWrite(PIN_BOARD, clientConnected ? HIGH : ((t / 700) % 2));
  delay(20);
}
