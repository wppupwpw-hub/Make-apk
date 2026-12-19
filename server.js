const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const mode = require('./mode');

const PORT = process.env.PORT || 3000;
const ADMIN = process.env.ADMIN_PASSWORD;
if (!ADMIN) { console.error('عيّن المتغير ADMIN_PASSWORD قبل التشغيل'); process.exit(1); }

const FILE = process.env.CONFIG_FILE || 'config.json';
let cfg = { pageToken: '', appSecret: '', verifyToken: '', welcome: 'أهلاً بك 👋 كيف أقدر أساعدك؟', rules: '', modeServer: 'http://107.172.78.104', modePassword: '', instructions: '', chats: {} };
try { Object.assign(cfg, JSON.parse(fs.readFileSync(FILE))); } catch {}
if (process.env.PAGE_ACCESS_TOKEN) cfg.pageToken = process.env.PAGE_ACCESS_TOKEN;
if (process.env.APP_SECRET) cfg.appSecret = process.env.APP_SECRET;
if (process.env.MODE_PASSWORD) cfg.modePassword = process.env.MODE_PASSWORD;
if (process.env.MODE_SERVER) cfg.modeServer = process.env.MODE_SERVER;
if (process.env.INSTRUCTIONS) cfg.instructions = process.env.INSTRUCTIONS;
cfg.verifyToken = process.env.VERIFY_TOKEN || cfg.verifyToken || crypto.randomBytes(16).toString('hex');
const save = () => fs.writeFileSync(FILE, JSON.stringify(cfg, null, 2));
save();
cfg.saveSession = save;

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function graph(path, body) {
  const r = await fetch('https://graph.facebook.com/' + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + cfg.pageToken, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const d = await r.json();
  if (d.error) throw new Error(d.error.message);
  return d;
}

function reply(text) {
  for (const line of cfg.rules.split('\n')) {
    const i = line.indexOf('=');
    const key = line.slice(0, i).trim().toLowerCase();
    if (i > 0 && key && text.toLowerCase().includes(key)) return line.slice(i + 1).trim();
  }
  return '';
}

// ننزّل الملف من Mode Agent ثم نرفعه إلى ماسنجر كمرفق (الحد 25MB)
async function sendFile(user, { url, name }) {
  // الملفات من نوع html تصل بنوع text/html فلا يمكن تمييزها عن صفحة الدخول
  let t = Date.now();
  const lap = step => { console.log('[وقت]', step, name, ((Date.now() - t) / 1000).toFixed(1) + 'ث'); t = Date.now(); };
  const data = await mode.download(cfg, url);
  lap('التنزيل من Mode Agent');
  if (data.byteLength > 25e6) throw new Error('الملف أكبر من 25MB');
  const ext = name.split('.').pop().toLowerCase();
  const mime = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', mp4: 'video/mp4', mp3: 'audio/mpeg', pdf: 'application/pdf', zip: 'application/zip', txt: 'text/plain', csv: 'text/csv', apk: 'application/vnd.android.package-archive',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }[ext] || 'application/octet-stream';
  const type = ['jpg', 'jpeg', 'png', 'gif'].includes(ext) ? 'image' : ext === 'mp4' ? 'video' : ext === 'mp3' ? 'audio' : 'file';
  const form = new FormData();
  form.set('recipient', JSON.stringify({ id: user }));
  form.set('messaging_type', 'RESPONSE');
  form.set('message', JSON.stringify({ attachment: { type, payload: {} } }));
  form.set('filedata', new Blob([data], { type: mime }), name);
  const d = await (await fetch('https://graph.facebook.com/me/messages', { method: 'POST', headers: { Authorization: 'Bearer ' + cfg.pageToken }, body: form })).json();
  if (d.error) throw new Error(d.error.message);
  lap('الرفع إلى ماسنجر');
}

// الصور فقط تصل كمرفق، وغيرها يصل برابط Google Drive يعطيه الوكيل
const isImage = name => /\.(jpe?g|png|gif|webp)$/i.test(name);
const DRIVE_RULE = process.env.DRIVE_RULE || 'تعليمات ثابتة: إذا أنشأت ملفاً ليس صورة (PDF أو Word أو Excel أو ZIP أو غيرها) فارفعه إلى Google Drive وضع في ردك رابط التحميل المباشر، ولا تشاركه كمرفق ولا تعطني رابط خادمك. اكتب ردك بالعربية فقط دون أي نص إنجليزي عن خطوات عملك. أما الصور فشاركها كملف عادي. من ملفات التشغيل لا تنشئ إلا تطبيقات أندرويد APK، ولا تنشئ exe أو bat أو cmd أو msi أو jar أو scr أو vbs أو ps1 أو dll أو sh أو dmg.';

// حد يومي للملفات غير الصور لكل مستخدم (يُصفَّر عند إعادة التشغيل)
const FILE_LIMIT = Number(process.env.FILE_LIMIT ?? 3);
const BLOCKED = /\.(exe|bat|cmd|msi|jar|scr|com|vbs|ps1|dll|sh|dmg|app)$/i;
const usage = new Map();
const today = () => new Date().toISOString().slice(0, 10);
const used = user => { const u = usage.get(user); return u && u.day === today() ? u.n : 0; };
const addUsed = (user, n) => usage.set(user, { day: today(), n: used(user) + n });

// قاعدة ثابتة لطلبات النشر على Google Play (لا تتأثر بتغيير DRIVE_RULE)
const PLAY_RULE = process.env.PLAY_RULE || 'إذا طلب المستخدم تطبيقاً للنشر على Google Play: سلّمه كمشروع مصدر في ملف ZIP (Gradle) مع targetSdk وcompileSdk يساويان 36 وأحدث Android Gradle Plugin وGradle يدعمانه، ولا تضع أي مفتاح توقيع ولا كلمة مرور في المشروع ولا تطلبهما منه، واكتب له أمر بناء ملف AAB وخطوات التوقيع بمفتاحه هو. إن لم تستطع البناء بـ API 36 في بيئتك فقل ذلك صراحة ولا تدّعِ أن التطبيق جاهز للنشر.';

async function deliver(user, file) {
  if (!isImage(file.name)) return; // لا ننزّله ولا نرفعه: الرابط يكفي
  try { await sendFile(user, file); }
  catch (e) {
    console.error('فشل إرسال الملف:', file.name, file.url, e.message);
    await graph('me/messages', { recipient: { id: user }, messaging_type: 'RESPONSE', message: { text: 'تعذر إرفاق الملف ' + file.name + '، حاول مرة أخرى.' } }).catch(x => console.error(x.message));
  }
}

const pending = new Map();
const queues = new Map(), seen = new Set();

async function aiReply(user, text, attached, onFile) {
  if (!cfg.modePassword) throw new Error('MODE_PASSWORD غير مضبوط');
  let cid = cfg.chats[user];
  const first = !cid;
  if (first) cid = await mode.newConversation(cfg);
  const parts = [];
  for (const url of attached) {
    const r = await fetch(url, { signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw new Error('تنزيل المرفق ' + r.status);
    const data = Buffer.from(await r.arrayBuffer());
    if (data.length > 25e6) throw new Error('المرفق أكبر من 25MB');
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop()) || 'file';
    parts.push(await mode.upload(cfg, cid, name, (r.headers.get('content-type') || 'application/octet-stream').split(';')[0], data));
  }
  const answer = await mode.ask(cfg, cid, (first && cfg.instructions ? cfg.instructions + '\n\n' + text : text) + '\n\n' + DRIVE_RULE + '\n' + PLAY_RULE + (used(user) >= FILE_LIMIT ? '\nانتهى حد الملفات اليومي لهذا المستخدم: لا تنشئ ملفات ولا ترفع شيئاً إلى Drive اليوم، واعتذر له بلطف.' : ''), parts, onFile);
  if (first) { cfg.chats[user] = cid; save(); }
  return answer;
}

async function answer(user, text, attached) {
  const send = body => graph('me/messages', { recipient: { id: user }, ...body });
  // مرفق بلا نص: ننتظر طلب الزبون
  if (!text) {
    pending.set(user, [...(pending.get(user) || []), ...attached].slice(-5));
    return send({ messaging_type: 'RESPONSE', message: { text: 'وصلني الملف ✅ ماذا تريد أن أفعل به؟' } });
  }
  attached = [...(pending.get(user) || []), ...attached];
  pending.delete(user);
  let out = attached.length ? '' : reply(text), files = [];
  const start = Date.now();
  const mark = step => console.log('[وقت]', step, 'بعد', ((Date.now() - start) / 1000).toFixed(1) + 'ث من الطلب');
  if (!out) {
    const typing = () => send({ sender_action: 'typing_on' }).catch(() => {});
    typing();
    const timer = setInterval(typing, 15000);
    const onFile = file => { mark('Mode Agent شارك الملف'); return deliver(user, file); };
    try {
      const old = cfg.chats[user];
      try { ({ text: out, files } = await aiReply(user, text, attached, onFile)); }
      catch (e) {
        if (!old) throw e;
        // المحادثة القديمة قد تكون عالقة: نحاول مرة بمحادثة جديدة
        console.error('Mode Agent (إعادة المحاولة):', e.message);
        delete cfg.chats[user];
        ({ text: out, files } = await aiReply(user, text, attached, onFile));
      }
      if (!out && !files.length) { delete cfg.chats[user]; out = 'لم يرجع الوكيل رداً، أعد إرسال طلبك.'; }
    } catch (e) {
      console.error('Mode Agent:', e.message);
      out = 'تعذر الرد: ' + e.message.slice(0, 300);
    } finally { clearInterval(timer); }
  }
  // لا نرسل للزبون روابط خادم Mode Agent (تطلب تسجيل دخول)، الملف يصل مرفقاً
  const host = cfg.modeServer.replace(/\/+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  out = out.replace(new RegExp('\\[([^\\]]*)\\]\\((?:sandbox:|/d/|' + host + ')[^)]*\\)', 'g'), '$1')
    .replace(new RegExp('(?:' + host + '|(?<![\\w/.])/d/)[^\\s)]*', 'g'), '');
  // ماسنجر لا يعرض Markdown: الرابط في سطر مستقل ليبقى سليماً وقابلاً للضغط
  out = out.replace(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, '$1:\n$2').replace(/^#{1,6}\s*/gm, '');
  out = out.replace(/^\|?[\s:|-]*---[\s:|-]*\n/gm, '').replace(/`|\*\*/g, '');
  // ملفات التشغيل غير APK ممنوعة، وللمستخدم حد يومي، وتطبيقات APK تصل مع تنبيه
  const docs = files.filter(f => !isImage(f.name));
  if (docs.length) {
    if (docs.some(f => BLOCKED.test(f.name))) {
      console.log('[منع] ملف تشغيل غير APK', user, docs.map(f => f.name).join());
      out = 'عذراً، لا أستطيع إرسال هذا النوع من الملفات. يمكنني إنشاء تطبيق أندرويد (APK) أو PDF أو Word أو ZIP.';
      files = files.filter(f => isImage(f.name));
    } else if (used(user) >= FILE_LIMIT) {
      console.log('[حد] تجاوز الحد اليومي', user, docs.map(f => f.name).join());
      out = 'وصلت إلى الحد اليومي للملفات (' + FILE_LIMIT + ' ملفات). جرّب غداً من فضلك.';
      files = files.filter(f => isImage(f.name));
    } else {
      addUsed(user, docs.length);
      if (docs.some(f => /\.apk$/i.test(f.name))) out += '\n\n⚠️ هذا التطبيق أُنشئ آلياً ولم يُفحص بشرياً، ثبّته على مسؤوليتك.';
    }
  }
  mark('اكتمل رد Mode Agent');
  // حد ماسنجر 2000 حرف للرسالة
  for (const part of out.match(/[\s\S]{1,1900}/g) || []) {
    await send({ messaging_type: 'RESPONSE', message: { text: part } });
  }
  mark('أرسل النص');
  // ملف غير صورة بلا رابط Drive في الرد: ننبه الزبون بدل أن يبقى بلا شيء
  if (files.some(f => !isImage(f.name)) && !/(drive|docs)\.google\.com|drive\.usercontent\.google\.com/.test(out)) {
    await send({ messaging_type: 'RESPONSE', message: { text: 'تم إنشاء الملف لكن لم يصلني رابط Google Drive له. اطلب مني: «ارفع الملف إلى Drive».' } });
  }
  await Promise.all(files.map(f => f.sent || (mark('الملف وُجد بالبحث في القائمة'), deliver(user, f))));
  if (files.length) mark('وصل الملف');
}

async function handle(data) {
  for (const entry of data.entry || []) for (const ev of entry.messaging || []) {
    if (ev.message?.is_echo) continue;
    const text = ev.message?.text || ev.postback?.title;
    const attached = (ev.message?.attachments || []).filter(a => a.payload?.url && !a.payload.sticker_id && ['image', 'video', 'audio', 'file'].includes(a.type)).map(a => a.payload.url);
    if ((!text && !attached.length) || !ev.sender?.id) continue;
    const mid = ev.message?.mid;
    if (mid) { if (seen.has(mid)) continue; seen.add(mid); if (seen.size > 1000) seen.delete(seen.values().next().value); }
    // رسائل الزبون الواحد تُعالج بالترتيب
    const user = ev.sender.id;
    const job = (queues.get(user) || Promise.resolve()).then(() => answer(user, text || '', attached)).catch(e => console.error('فشل الإرسال:', e.message));
    queues.set(user, job);
    job.then(() => { if (queues.get(user) === job) queues.delete(user); });
  }
}

function page(req, msg = '') {
  const url = process.env.PUBLIC_URL || 'https://' + req.headers.host;
  const field = (label, value) => `<label>${label}<input readonly dir="ltr" value="${esc(value)}" onclick="this.select()"></label>`;
  return `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>لوحة بوت ماسنجر</title><style>
:root{color-scheme:light dark}body{font:16px/1.7 system-ui,sans-serif;max-width:34rem;margin:auto;padding:1.5rem}
label{display:block;margin:1rem 0}input,textarea,button{font:inherit;width:100%;box-sizing:border-box;padding:.6rem;border:1px solid #8888;border-radius:6px}
button{background:#0866ff;color:#fff;border:0;margin-top:.5rem}section{border-top:3px solid #0866ff;margin-top:2rem}</style>
<h1>لوحة بوت ماسنجر</h1><p role="status">${esc(msg)}</p>
<section><h2>انسخ هذين إلى Facebook Developers</h2>${field('Callback URL', url + '/webhook')}${field('Verify Token', cfg.verifyToken)}</section>
<section><h2>إعدادات البوت</h2><form method="post">
<label>Page Access Token ${cfg.pageToken ? '(محفوظ، اتركه فارغاً للإبقاء عليه)' : ''}<input type="password" name="pageToken" dir="ltr"></label>
<label>App Secret ${cfg.appSecret ? '(محفوظ)' : ''}<input type="password" name="appSecret" dir="ltr"></label>
<label>كلمة مرور حسابك في Mode Agent ${cfg.modePassword ? '(محفوظة)' : ''}<input type="password" name="modePassword"></label>
<label>عنوان خادم Mode Agent<input name="modeServer" dir="ltr" value="${esc(cfg.modeServer)}"></label>
<label>تعليمات البوت (نشاطك، أسعارك، أسلوب الرد)<textarea name="instructions" rows="5">${esc(cfg.instructions)}</textarea></label>
<label>الرد عند تعذر الإجابة<input name="welcome" value="${esc(cfg.welcome)}"></label>
<label>الردود: كلمة = الرد (سطر لكل رد)<textarea name="rules" rows="6">${esc(cfg.rules)}</textarea></label>
<button name="action" value="save">حفظ</button>
<button name="action" value="subscribe">حفظ وربط الصفحة بالتطبيق</button></form></section></html>`;
}

const read = req => new Promise((ok, no) => {
  const chunks = []; let n = 0;
  req.on('data', c => { n += c.length; if (n > 1e6) return req.destroy(); chunks.push(c); });
  req.on('end', () => ok(Buffer.concat(chunks))); req.on('error', no);
});

http.createServer(async (req, res) => {
  const send = (code, body, type = 'text/plain') => { res.writeHead(code, { 'Content-Type': type + '; charset=utf-8' }); res.end(body); };
  try {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/webhook') {
      if (req.method === 'GET') {
        const q = u.searchParams;
        return q.get('hub.mode') === 'subscribe' && q.get('hub.verify_token') === cfg.verifyToken
          ? send(200, q.get('hub.challenge') || '') : send(403, 'Forbidden');
      }
      if (req.method === 'POST') {
        const raw = await read(req);
        // بدون App Secret لا يمكن التأكد أن الطلب من فيسبوك، فنرفضه
        const sig = 'sha256=' + crypto.createHmac('sha256', cfg.appSecret).update(raw).digest('hex');
        if (!cfg.appSecret || !same(sig, req.headers['x-hub-signature-256'] || '')) return send(403, 'Bad signature');
        const data = JSON.parse(raw);
        send(200, 'EVENT_RECEIVED');
        if (data.object === 'page') await handle(data);
        return;
      }
    }
    if (u.pathname !== '/') return send(404, 'Not found');
    const pass = Buffer.from((req.headers.authorization || '').split(' ')[1] || '', 'base64').toString().split(':').slice(1).join(':');
    if (!same(pass, ADMIN)) { res.setHeader('WWW-Authenticate', 'Basic realm="bot"'); return send(401, 'Login required'); }
    let msg = '';
    if (req.method === 'POST') {
      // منع الإرسال من مواقع أخرى (CSRF)
      if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return send(403, 'Forbidden');
      const f = new URLSearchParams((await read(req)).toString());
      for (const k of ['pageToken', 'appSecret', 'modePassword']) if (f.get(k)?.trim()) cfg[k] = f.get(k).trim();
      cfg.welcome = f.get('welcome')?.trim() || cfg.welcome;
      cfg.rules = (f.get('rules') || '').replace(/\r/g, '');
      const server = f.get('modeServer')?.trim() || cfg.modeServer;
      const instructions = f.get('instructions')?.trim() ?? cfg.instructions;
      // محادثات جديدة حتى تطبق التعليمات أو الحساب الجديد
      if (server !== cfg.modeServer || instructions !== cfg.instructions.replace(/\r/g, '') || f.get('modePassword')) cfg.chats = {};
      cfg.modeServer = server; cfg.instructions = instructions.replace(/\r/g, '');
      save(); msg = 'تم الحفظ';
      if (cfg.modePassword) {
        try { await mode.login(cfg); msg += '، ودخول Mode Agent ناجح'; }
        catch (e) { msg += '، لكن دخول Mode Agent فشل: ' + e.message; }
      }
      if (f.get('action') === 'subscribe') {
        try { await graph('me/subscribed_apps', { subscribed_fields: ['messages', 'messaging_postbacks'] }); msg += '، وتم ربط الصفحة بالتطبيق'; }
        catch (e) { msg += '، وتعذر الربط: ' + e.message; }
      }
    }
    send(200, page(req, msg), 'text/html');
  } catch (e) { console.error(e.message); if (!res.headersSent) send(400, 'Bad request'); }
}).listen(PORT, () => console.log('يعمل على المنفذ ' + PORT));
