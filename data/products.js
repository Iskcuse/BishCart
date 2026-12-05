// Товары для демо. Меняйте названия и цены под то, что принесёте на хакатон,
// затем перепечатайте QR на странице qr-generator.html.
//   id    — код товара (уникальный)
//   name  — название на чеке
//   price — цена в сомах (для весовых — за 1 кг)
//   cat   — категория (по ней работает реклама)
//   age18 — true, если нужен сотрудник (алкоголь, табак)
//   weight — true, если товар весовой (QR печатают весы)
//   emoji — иконка на экране
//   size  — сколько % дна корзины занимает 1 шт. (для весовых — 1 кг); нужно ИИ для сверки «корзина ↔ чек»
//   looks — как товар выглядит для нейросети (классы COCO): если пробит шоколад, а в корзину легла «bottle» — подозрение
window.SC_PRODUCTS = [
  { id: "p001", name: "Сок яблочный 1 л",        price: 120, cat: "juice",   emoji: "🧃", size: 4, looks: ["bottle","book","cup"] },
  { id: "p002", name: "Шоколад молочный 90 г",   price: 85,  cat: "sweets",  emoji: "🍫", size: 2, looks: ["book","cell phone","remote"] },
  { id: "p003", name: "Вода питьевая 1,5 л",     price: 40,  cat: "water",   emoji: "💧", size: 6, looks: ["bottle"] },
  { id: "p004", name: "Печенье овсяное 300 г",   price: 75,  cat: "cookies", emoji: "🍪", size: 4, looks: ["book","cake","donut"] },
  { id: "p005", name: "Пиво светлое 0,5 л",      price: 95,  cat: "beer",    emoji: "🍺", age18: true, size: 3, looks: ["bottle","cup"] },
  { id: "p006", name: "Чипсы со сметаной 120 г", price: 90,  cat: "snacks",  emoji: "🥔", size: 6, looks: ["book","handbag"] },
  { id: "p007", name: "Бананы",                  price: 160, cat: "fruit",   emoji: "🍌", weight: true, size: 6, looks: ["banana"] },
  { id: "p008", name: "Макароны 800 г",          price: 85,  cat: "pasta",   emoji: "🍝", size: 4, looks: ["book"] },
  { id: "p009", name: "Соус томатный 350 г",     price: 110, cat: "sauce",   emoji: "🥫", size: 3, looks: ["bottle","cup","vase"] },
  { id: "p010", name: "Молоко 3,2% 1 л",         price: 75,  cat: "milk",    emoji: "🥛", size: 4, looks: ["bottle","book","cup"] },
  { id: "p011", name: "Кофе растворимый 95 г",   price: 450, cat: "coffee",  emoji: "☕", size: 3, looks: ["cup","vase","bottle"] },
  { id: "p012", name: "Вино красное 0,75 л",     price: 650, cat: "wine",    emoji: "🍷", age18: true, size: 4, looks: ["bottle","wine glass"] },
  { id: "p013", name: "Яблоки",                  price: 120, cat: "fruit",   emoji: "🍎", weight: true, size: 6, looks: ["apple","orange"] }
];
