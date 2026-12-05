// Настройки SmartCart. Всё, что можно менять без программирования, — здесь.
window.SC_CONFIG = {
  storeName: "Глобус · демо",

  // PIN сотрудника (подтверждение 18+, снятие сигналов ИИ, сброс тележки)
  staffPin: "1234",

  // ИИ-контроль корзины
  ai: {
    enabled: true,
    // сколько секунд после скана «новый предмет в корзине» считается нормальным
    scanGraceSec: 10,
    // сколько секунд дать покупателю досканировать товар после сигнала, прежде чем сигнал станет «для охраны»
    fixWindowSec: 15,
    // чувствительность детектора изменений: доля изменившихся пикселей (0.03 = 3%)
    minChange: 0.03,
    // если изменилось больше этой доли кадра — это тряска/движение тележки, а не товар
    maxChange: 0.55
  },

  // Bluetooth-лампа на ESP32 (UUID должны совпадать с прошивкой)
  lamp: {
    namePrefix: "SmartCart",
    service: "6e400001-b5a3-f393-e0a9-e50e24dcca9e",
    characteristic: "6e400002-b5a3-f393-e0a9-e50e24dcca9e"
  },

  // Firebase Realtime Database — для панели магазина и экрана охранника в реальном времени.
  // Как получить: README → «Firebase за 5 минут». Пока null — всё работает локально.
  firebase: null
  /* пример:
  firebase: {
    apiKey: "AIza...",
    authDomain: "smartcart-demo.firebaseapp.com",
    databaseURL: "https://smartcart-demo-default-rtdb.europe-west1.firebasedatabase.app",
    projectId: "smartcart-demo",
    appId: "1:...:web:..."
  }
  */
};
