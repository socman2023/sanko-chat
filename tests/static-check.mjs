import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
const html=read('index.html'), app=read('assets/app.js');
const delivery=read('assets/delivery.js');
const config=read('assets/config.js'), worker=read('worker/src/index.js');
const wrangler=read('wrangler.toml');
assert(html.includes('./assets/config.js') && html.includes('./assets/app.js'));
assert(html.includes('sanko-portrait.jpg'));
assert(!html.includes('statusline'));
assert(!html.includes('Тестовый чат Санко'));
assert(!app.includes('сообщения передаются на отдельный сервер'));
assert(config.includes("apiUrl: 'https://sanko-chat-api.boysinger2008.workers.dev/api/chat'"));
assert(!config.includes('oleshka-chat-api'));
assert(app.includes("sanko-native-chat-v1"));
assert(app.includes("const PREVIEW = !API"));
assert(!app.includes("'Ну, здрав будь. Как у тебя дела?'"),
  'Old literary Russian greeting must not be served to Sanko visitors');
assert(!app.includes("'Привет. Говори, я слушаю.'"),
  'Remove generic ChatGPT-style greeting');
assert(app.includes("'Здрав будь! Шо хотел спросить?'"),
  'Opening needs a recognizable Sanko voice');
assert(app.includes("'Здрав будь. Шо у тебя нового?'"),
  'Opening must not invent recent events');


assert(app.includes("body.textContent = text"));

assert(delivery.includes("data=await r.json()")&&delivery.includes("invalid_response"),
  'HTML and invalid JSON are handled in shared delivery client');
assert(app.includes("!m.deliveryFailed"),'Only confirmed turns reach Gemini');
assert(!app.includes("addNotice("),'Delivery faults must not enter character history');
assert(!/Связь прервалась|Проверить получение ответа|повторной генерации|идентификатором/.test(app),'No delivery jargon in chat');
assert(app.includes("scheduleRecovery()")&&app.includes("window.addEventListener('online'"),'Automatic silent recovery');
assert(app.includes("pendingDelivery=HeroDelivery.newPending(conversationId,question)"));
assert(app.includes("HeroDelivery.recover(API,p,{onPhase,signal:operation.signal})"));
assert(delivery.includes("quota_exhausted"));
assert(!app.includes("userNode.remove()"));
assert(app.includes("HeroDelivery.ack(API,p)"));

assert(!app.includes('innerHTML'));
assert(worker.includes('env.CURRENT_CONTEXT') && worker.includes('env.KNOWLEDGE'));
assert(wrangler.includes('name = "sanko-chat-api"'));
assert(wrangler.includes('database_name = "heroes-chat-sanko"'));
assert(wrangler.includes('index_name = "heroes-knowledge"'));
assert(wrangler.includes('binding = "CURRENT_CONTEXT"'));
console.log('Sanko live chat UI static assertions passed.');

assert(app.includes('abandonPending(true)')&&app.includes('abandonPending(false)'),'A stalled turn never locks a new question or chat');
