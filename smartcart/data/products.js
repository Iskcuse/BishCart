// Товары для демо. Меняйте названия и цены под то, что принесёте на хакатон,
// затем перепечатайте QR на странице qr-generator.html.
//   id    — код товара (уникальный)
//   name  — название на чеке
//   price — цена в сомах (для весовых — за 1 кг)
//   cat   — категория (по ней работает реклама)
//   age18 — true, если нужен сотрудник (алкоголь, табак)
//   weight — true, если товар весовой (QR печатают весы)
//   emoji — иконка на экране
window.SC_PRODUCTS = [
  { id: "p001", name: "Сок яблочный 1 л",        price: 120, cat: "juice",   emoji: "🧃" },
  { id: "p002", name: "Шоколад молочный 90 г",   price: 85,  cat: "sweets",  emoji: "🍫" },
  { id: "p003", name: "Вода питьевая 1,5 л",     price: 40,  cat: "water",   emoji: "💧" },
  { id: "p004", name: "Печенье овсяное 300 г",   price: 75,  cat: "cookies", emoji: "🍪" },
  { id: "p005", name: "Пиво светлое 0,5 л",      price: 95,  cat: "beer",    emoji: "🍺", age18: true },
  { id: "p006", name: "Чипсы со сметаной 120 г", price: 90,  cat: "snacks",  emoji: "🥔" },
  { id: "p007", name: "Бананы",                  price: 160, cat: "fruit",   emoji: "🍌", weight: true },
  { id: "p008", name: "Макароны 800 г",          price: 85,  cat: "pasta",   emoji: "🍝" },
  { id: "p009", name: "Соус томатный 350 г",     price: 110, cat: "sauce",   emoji: "🥫" },
  { id: "p010", name: "Молоко 3,2% 1 л",         price: 75,  cat: "milk",    emoji: "🥛" },
  { id: "p011", name: "Кофе растворимый 95 г",   price: 450, cat: "coffee",  emoji: "☕" },
  { id: "p012", name: "Вино красное 0,75 л",     price: 650, cat: "wine",    emoji: "🍷", age18: true },
  { id: "p013", name: "Яблоки",                  price: 120, cat: "fruit",   emoji: "🍎", weight: true }
];
