require('dotenv').config()

const TelegramBot = require('node-telegram-bot-api')
const Database = require('better-sqlite3')

const BOT_TOKEN = process.env.BOT_TOKEN
const ADMIN_CHAT_ID_RAW = process.env.ADMIN_CHAT_ID

if (!BOT_TOKEN) {
  throw new Error('Не найден BOT_TOKEN в файле .env')
}

if (!ADMIN_CHAT_ID_RAW) {
  throw new Error('Не найден ADMIN_CHAT_ID в файле .env')
}

const ADMIN_CHAT_ID = Number(ADMIN_CHAT_ID_RAW)

if (Number.isNaN(ADMIN_CHAT_ID)) {
  throw new Error('ADMIN_CHAT_ID должен быть числом')
}

const bot = new TelegramBot(BOT_TOKEN, {
  polling: {
    interval: 300,
    autoStart: false,
    params: {
      timeout: 10,
    },
  },
})

const db = new Database('barber_bot.db')

// =========================
// GLOBAL ERRORS
// =========================
process.on('uncaughtException', (err) => {
  console.error('UNCAUGHT EXCEPTION:')
  console.error(err)
})

process.on('unhandledRejection', (reason) => {
  console.error('UNHANDLED REJECTION:')
  console.error(reason)
})

bot.on('polling_error', (err) => {
  console.error('POLLING ERROR:')
  console.error(err)
})

bot.on('webhook_error', (err) => {
  console.error('WEBHOOK ERROR:')
  console.error(err)
})

// =========================
// DB INIT
// =========================
function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS slots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      service TEXT NOT NULL,
      slot_time TEXT NOT NULL,
      is_booked INTEGER DEFAULT 0
    )
  `)

  db.exec(`
    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      service TEXT NOT NULL,
      slot_time TEXT NOT NULL,
      client_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      username TEXT,
      user_id INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `)

  const slotsCount = db.prepare(`SELECT COUNT(*) AS count FROM slots`).get()

  if (slotsCount.count === 0) {
    const insertSlot = db.prepare(`
      INSERT INTO slots (service, slot_time)
      VALUES (?, ?)
    `)

    const demoSlots = [
      ['Стрижка', '19 марта, 12:00'],
      ['Стрижка', '19 марта, 14:00'],
      ['Стрижка', '20 марта, 16:00'],
      ['Борода', '19 марта, 13:00'],
      ['Борода', '20 марта, 15:00'],
      ['Комплекс (стрижка + борода)', '19 марта, 17:00'],
      ['Комплекс (стрижка + борода)', '20 марта, 18:00'],
    ]

    const insertMany = db.transaction((slots) => {
      for (const [service, slotTime] of slots) {
        insertSlot.run(service, slotTime)
      }
    })

    insertMany(demoSlots)
    console.log('Демо-слоты добавлены в базу')
  } else {
    console.log('База уже содержит слоты')
  }
}

// =========================
// DATA
// =========================
const SERVICES = {
  'Стрижка': 'Стрижка — 1500 ₽',
  'Борода': 'Оформление бороды — 800 ₽',
  'Комплекс (стрижка + борода)': 'Комплекс — 2000 ₽',
}

const EXAMPLES_TEXT = `
<b>Примеры работ</b>

— Fade / Mid fade
— Классическая мужская стрижка
— Crop
— Undercut
— Оформление бороды

Сюда позже можно добавить:
• Instagram
• Telegram-канал
• сайт / портфолио
`

const REVIEWS_TEXT = `
<b>Отзывы</b>

⭐️⭐️⭐️⭐️⭐️
"Очень аккуратно, быстро и без лишней суеты"

⭐️⭐️⭐️⭐️⭐️
"Отличная форма бороды, всё как просил"

⭐️⭐️⭐️⭐️⭐️
"Удобно, что можно записаться прямо через Telegram"
`

const ABOUT_TEXT = `
<b>Барбер | Москва</b>

⏰ График: 10:00–21:00
📍 Адрес: ул. Примерная, 10
✂️ Мужские стрижки, борода, комплекс
`

const FEEDBACK_TEXT = `
<b>Обратная связь</b>

Если есть вопросы по записи, напишите:
@your_username

Или нажмите «Записаться», чтобы выбрать свободное окно.
`

// =========================
// STATE
// =========================
const userStates = new Map()

function getUserState(userId) {
  return userStates.get(userId) || { step: 'idle' }
}

function setUserState(userId, data) {
  userStates.set(userId, {
    ...getUserState(userId),
    ...data,
  })
}

function clearUserState(userId) {
  userStates.delete(userId)
}

// =========================
// DB HELPERS
// =========================
function getAvailableSlotsByService(service) {
  return db
    .prepare(`
      SELECT slot_time
      FROM slots
      WHERE service = ? AND is_booked = 0
      ORDER BY id
    `)
    .all(service)
    .map((row) => row.slot_time)
}

function bookSlot(service, slotTime) {
  const slot = db
    .prepare(`
      SELECT id
      FROM slots
      WHERE service = ? AND slot_time = ? AND is_booked = 0
    `)
    .get(service, slotTime)

  if (!slot) {
    return false
  }

  db.prepare(`
    UPDATE slots
    SET is_booked = 1
    WHERE id = ?
  `).run(slot.id)

  return true
}

function saveBooking({ service, slotTime, clientName, phone, username, userId }) {
  db.prepare(`
    INSERT INTO bookings (
      service, slot_time, client_name, phone, username, user_id
    )
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(service, slotTime, clientName, phone, username, userId)
}

// =========================
// KEYBOARDS
// =========================
function mainMenuKeyboard() {
  return {
    reply_markup: {
      keyboard: [
        ['✂️ Записаться', '💸 Цены'],
        ['📸 Примеры работ', '⭐ Отзывы'],
        ['📍 О мастере', '💬 Обратная связь'],
      ],
      resize_keyboard: true,
    },
  }
}

function servicesKeyboard() {
  return {
    reply_markup: {
      keyboard: [
        ['Стрижка'],
        ['Борода'],
        ['Комплекс (стрижка + борода)'],
        ['⬅️ Назад в меню'],
      ],
      resize_keyboard: true,
    },
  }
}

function slotsKeyboard(slots) {
  const rows = slots.map((slot) => [slot])
  rows.push(['⬅️ К выбору услуги'])

  return {
    reply_markup: {
      keyboard: rows,
      resize_keyboard: true,
    },
  }
}

function cancelKeyboard() {
  return {
    reply_markup: {
      keyboard: [['❌ Отменить']],
      resize_keyboard: true,
    },
  }
}

function confirmKeyboard() {
  return {
    reply_markup: {
      keyboard: [['✅ Подтвердить запись'], ['❌ Отменить']],
      resize_keyboard: true,
    },
  }
}

function phoneKeyboard() {
  return {
    reply_markup: {
      keyboard: [
        [{ text: '📱 Отправить номер', request_contact: true }],
        ['❌ Отменить'],
      ],
      resize_keyboard: true,
    },
  }
}

// =========================
// HELPERS
// =========================
async function sendHtml(chatId, text, extra = {}) {
  return bot.sendMessage(chatId, text, {
    parse_mode: 'HTML',
    ...extra,
  })
}

function logMessage(msg) {
  const username = msg.from?.username ? `@${msg.from.username}` : 'без username'
  console.log(`MSG from ${username} (${msg.from?.id}):`, msg.text || '[non-text]')
}

// =========================
// COMMANDS
// =========================
bot.onText(/^\/start$/, async (msg) => {
  try {
    logMessage(msg)

    const chatId = msg.chat.id
    const userId = msg.from.id

    clearUserState(userId)

    await bot.sendMessage(
      chatId,
      'Привет! Это бот для записи к барберу.\n\nВыбери нужный раздел:',
      mainMenuKeyboard()
    )
  } catch (err) {
    console.error('Ошибка в /start:')
    console.error(err)
  }
})

// =========================
// CONTACT HANDLER
// =========================
bot.on('contact', async (msg) => {
  try {
    const chatId = msg.chat.id
    const userId = msg.from.id
    const state = getUserState(userId)

    console.log(`CONTACT from ${msg.from.username || 'без username'} (${userId}): ${msg.contact.phone_number}`)

    if (state.step !== 'entering_phone') {
      await bot.sendMessage(
        chatId,
        'Сначала начни запись через кнопку «✂️ Записаться».',
        mainMenuKeyboard()
      )
      return
    }

    const phone = msg.contact.phone_number

    setUserState(userId, {
      phone,
      step: 'confirming',
    })

    const updatedState = getUserState(userId)

    const text = `
<b>Проверь запись:</b>

Услуга: <b>${updatedState.service}</b>
Время: <b>${updatedState.slotTime}</b>
Имя: <b>${updatedState.clientName}</b>
Телефон: <b>${updatedState.phone}</b>

Если всё верно — нажми «Подтвердить запись».
`

    await sendHtml(chatId, text, confirmKeyboard())
  } catch (err) {
    console.error('Ошибка в contact handler:')
    console.error(err)
  }
})

// =========================
// MAIN TEXT HANDLER
// =========================
bot.on('message', async (msg) => {
  try {
    const chatId = msg.chat.id
    const userId = msg.from.id

    if (msg.contact) {
      return
    }

    if (!msg.text) {
      return
    }

    logMessage(msg)

    const text = msg.text
    const state = getUserState(userId)

    if (text === '/start') {
      return
    }

    if (text === '📍 О мастере') {
      await sendHtml(chatId, ABOUT_TEXT)
      return
    }

    if (text === '💬 Обратная связь') {
      await sendHtml(chatId, FEEDBACK_TEXT)
      return
    }

    if (text === '💸 Цены') {
      let pricesText = '<b>Цены</b>\n\n'
      for (const value of Object.values(SERVICES)) {
        pricesText += `• ${value}\n`
      }

      await sendHtml(chatId, pricesText)
      return
    }

    if (text === '📸 Примеры работ') {
      await sendHtml(chatId, EXAMPLES_TEXT)
      return
    }

    if (text === '⭐ Отзывы') {
      await sendHtml(chatId, REVIEWS_TEXT)
      return
    }

    if (text === '✂️ Записаться') {
      setUserState(userId, {
        step: 'choosing_service',
        service: null,
        slotTime: null,
        clientName: null,
        phone: null,
      })

      await bot.sendMessage(chatId, 'Выбери услугу:', servicesKeyboard())
      return
    }

    if (text === '⬅️ Назад в меню') {
      clearUserState(userId)
      await bot.sendMessage(chatId, 'Главное меню:', mainMenuKeyboard())
      return
    }

    if (text === '⬅️ К выбору услуги') {
      setUserState(userId, {
        step: 'choosing_service',
        slotTime: null,
      })

      await bot.sendMessage(chatId, 'Выбери услугу:', servicesKeyboard())
      return
    }

    if (text === '❌ Отменить') {
      clearUserState(userId)
      await bot.sendMessage(chatId, 'Запись отменена.', mainMenuKeyboard())
      return
    }

    if (state.step === 'choosing_service') {
      if (!SERVICES[text]) {
        await bot.sendMessage(chatId, 'Выбери услугу кнопкой ниже.', servicesKeyboard())
        return
      }

      const slots = getAvailableSlotsByService(text)

      if (!slots.length) {
        await bot.sendMessage(
          chatId,
          'На эту услугу пока нет свободных окон. Выбери другую услугу.',
          servicesKeyboard()
        )
        return
      }

      setUserState(userId, {
        service: text,
        step: 'choosing_slot',
      })

      await bot.sendMessage(chatId, 'Выбери свободное окно:', slotsKeyboard(slots))
      return
    }

    if (state.step === 'choosing_slot') {
      const slots = getAvailableSlotsByService(state.service)

      if (!slots.includes(text)) {
        await bot.sendMessage(
          chatId,
          'Пожалуйста, выбери свободное окно кнопкой ниже.',
          slotsKeyboard(slots)
        )
        return
      }

      setUserState(userId, {
        slotTime: text,
        step: 'entering_name',
      })

      await bot.sendMessage(chatId, 'Напиши своё имя:', cancelKeyboard())
      return
    }

    if (state.step === 'entering_name') {
      const name = text.trim()

      if (name.length < 2) {
        await bot.sendMessage(
          chatId,
          'Имя слишком короткое. Введи имя ещё раз.',
          cancelKeyboard()
        )
        return
      }

      setUserState(userId, {
        clientName: name,
        step: 'entering_phone',
      })

      await bot.sendMessage(
        chatId,
        'Отправь номер телефона кнопкой ниже или введи его вручную:',
        phoneKeyboard()
      )
      return
    }

    if (state.step === 'entering_phone') {
      const phone = text.trim()

      if (phone.length < 7) {
        await bot.sendMessage(
          chatId,
          'Похоже, номер введён некорректно. Попробуй ещё раз.',
          phoneKeyboard()
        )
        return
      }

      setUserState(userId, {
        phone,
        step: 'confirming',
      })

      const updatedState = getUserState(userId)

      const confirmText = `
<b>Проверь запись:</b>

Услуга: <b>${updatedState.service}</b>
Время: <b>${updatedState.slotTime}</b>
Имя: <b>${updatedState.clientName}</b>
Телефон: <b>${updatedState.phone}</b>

Если всё верно — нажми «Подтвердить запись».
`

      await sendHtml(chatId, confirmText, confirmKeyboard())
      return
    }

    if (state.step === 'confirming') {
      if (text !== '✅ Подтвердить запись') {
        await bot.sendMessage(
          chatId,
          'Нажми «Подтвердить запись» или «Отменить».',
          confirmKeyboard()
        )
        return
      }

      const success = bookSlot(state.service, state.slotTime)

      if (!success) {
        clearUserState(userId)
        await bot.sendMessage(
          chatId,
          'К сожалению, это окно уже занято. Попробуй выбрать другое.',
          mainMenuKeyboard()
        )
        return
      }

      saveBooking({
        service: state.service,
        slotTime: state.slotTime,
        clientName: state.clientName,
        phone: state.phone,
        username: msg.from.username || null,
        userId: msg.from.id,
      })

      const username = msg.from.username ? `@${msg.from.username}` : 'без username'

      const adminText = `
<b>Новая заявка</b>

Услуга: <b>${state.service}</b>
Время: <b>${state.slotTime}</b>
Имя: <b>${state.clientName}</b>
Телефон: <b>${state.phone}</b>
Telegram: <b>${username}</b>
User ID: <code>${msg.from.id}</code>
`

      try {
        await sendHtml(ADMIN_CHAT_ID, adminText)
      } catch (err) {
        console.error('Не удалось отправить сообщение админу:')
        console.error(err)

        await bot.sendMessage(
          chatId,
          'Заявка создана, но не удалось отправить уведомление админу. Проверь ADMIN_CHAT_ID.',
          mainMenuKeyboard()
        )

        clearUserState(userId)
        return
      }

      clearUserState(userId)

      await bot.sendMessage(
        chatId,
        '✅ Заявка отправлена мастеру.\n\nС тобой свяжутся для подтверждения записи.',
        mainMenuKeyboard()
      )
      return
    }

    await bot.sendMessage(chatId, 'Выбери действие из меню ниже.', mainMenuKeyboard())
  } catch (err) {
    console.error('Ошибка в message handler:')
    console.error(err)
  }
})

// =========================
// START
// =========================
async function startBot() {
  try {
    console.log('1. initDb start')
    initDb()
    console.log('2. initDb done')

    console.log('3. deleteWebhook start')
    await bot.deleteWebHook()
    console.log('4. deleteWebhook done')

    console.log('5. startPolling start')
    await bot.startPolling()
    console.log('6. startPolling done')

    console.log('Бот запущен')
  } catch (err) {
    console.error('Ошибка при запуске бота:')
    console.error(err)
  }
}

startBot()

process.once('SIGINT', async () => {
  console.log('Остановка бота (SIGINT)')
  await bot.stopPolling()
  process.exit(0)
})

process.once('SIGTERM', async () => {
  console.log('Остановка бота (SIGTERM)')
  await bot.stopPolling()
  process.exit(0)
})