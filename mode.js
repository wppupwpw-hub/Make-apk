// عميل خادم Mode Agent بنفس المسارات التي يستخدمها تطبيق الأندرويد
let jwt = '';

const post = (cfg, path, body, ms) => fetch(cfg.modeServer.replace(/\/+$/, '') + path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'User-Agent': 'ApkLive-Android/1.0', ...(jwt && { Authorization: 'Bearer ' + jwt }) },
  body: JSON.stringify(body),
  signal: AbortSignal.timeout(ms)
});

async function login(cfg) {
  jwt = '';
  const t = Date.now();
  const d = await (await post(cfg, '/accounts/api/restore', { password: cfg.modePassword }, 60000)).json();
  if (!d.ok || !d.account?.jwt) throw new Error(d.error || 'فشل الدخول إلى Mode Agent');
  jwt = d.account.jwt;
  cfg.jwt = jwt;
  cfg.saveSession?.(); // نحفظ الدخول ليبقى بعد إعادة التشغيل
  console.log('[وقت] تسجيل دخول جديد', ((Date.now() - t) / 1000).toFixed(1) + 'ث');
}

async function call(cfg, path, body, stream) {
  jwt ||= cfg.jwt || '';
  if (!jwt) await login(cfg);
  const env = { service: 'chat', method: 'POST', path, body, ...(stream && { stream: true }) };
  let r = await post(cfg, '/mode/api/call', env, 300000);
  if (r.status === 401) { await login(cfg); r = await post(cfg, '/mode/api/call', env, 300000); }
  if (!r.ok) throw new Error('Mode Agent HTTP ' + r.status);
  return r;
}

async function newConversation(cfg) {
  const d = await (await call(cfg, '/v1/conversations', {})).json();
  if (!d.data?.id) throw new Error('تعذر إنشاء محادثة');
  return d.data.id;
}

async function run(cfg, cid, text, extra = [], onFile) {
  const message = { id: require('crypto').randomUUID(), role: 'user', parts: [...extra, { type: 'text', text }] };
  const r = await call(cfg, '/v1/responses', { id: cid, message }, true);
  let buf = '', out = '';
  const files = [];
  const result = () => ({ text: out.trim(), files });
  const dec = new TextDecoder();
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      const s = line.replace(/^data:/, '').trim();
      if (s === '[DONE]') return result();
      let ev; try { ev = JSON.parse(s); } catch { continue; }
      if (ev.type === 'text-delta') out += ev.delta || '';
      if (ev.type === 'data-file-shared') {
        const d = ev.data || ev;
        if (d.artifactId) {
          const file = { url: `${cfg.modeServer.replace(/\/+$/, '')}/d/${cid}/${d.artifactId}`, name: d.filename || 'file' };
          file.sent = onFile?.(file); // يُرسل فوراً دون انتظار نهاية الرد
          files.push(file);
        }
      }
      if (ev.type === 'error') throw new Error(ev.errorText || 'خطأ من Mode Agent');
      if (ev.type === 'finish') return result();
    }
  }
  return result();
}

// إذا ذكر الوكيل اسم ملف دون أن يشاركه، نبحث عنه في ملفات المحادثة
async function ask(cfg, cid, text, extra, onFile) {
  const res = await run(cfg, cid, text, extra, onFile);
  const missing = [...new Set(res.text.match(/[\p{L}\p{N}_-]+\.(png|jpe?g|gif|webp|pdf|docx|xlsx|pptx|zip|apk|mp3|mp4)\b/giu) || [])]
    .filter(name => !res.files.some(f => f.name === name));
  if (!missing.length) return res;
  try {
    const r = await post(cfg, '/mode/api/files/list', { conversation_id: cid }, 60000);
    const d = await r.json();
    const list = d.files || d.data?.files || [];
    for (const name of missing) {
      const f = list.filter(x => (x.filename || x.name || '').split('/').pop() === name).pop();
      const id = f && (f.artifactId || f.id);
      if (id) res.files.push({ url: `${cfg.modeServer.replace(/\/+$/, '')}/d/${cid}/${id}`, name });
      else console.error('ملف مذكور وغير موجود في القائمة:', name);
    }
  } catch (e) { console.error('قائمة الملفات:', e.message); }
  return res;
}

// رفع ملف الزبون: upload-url ثم PUT ثم commit (مثل تطبيق الأندرويد)
async function upload(cfg, cid, name, mime, data) {
  const info = { conversationId: cid, filename: name, mimeType: mime, sizeBytes: data.length };
  const d = (await (await call(cfg, '/v1/artifacts/upload-url', info)).json()).data;
  if (!d?.uploadUrl) throw new Error('لم يرجع الخادم رابط رفع');
  const base = cfg.modeServer.replace(/\/+$/, '');
  const local = d.uploadUrl.startsWith('/');
  const put = await fetch(local ? base + d.uploadUrl : d.uploadUrl, {
    method: 'PUT', body: data, signal: AbortSignal.timeout(300000),
    headers: { 'Content-Type': mime, ...(local && { Authorization: 'Bearer ' + jwt }) }
  });
  if (!put.ok) throw new Error('فشل الرفع ' + put.status);
  const sha256Hex = require('crypto').createHash('sha256').update(data).digest('hex');
  const c = await (await call(cfg, '/v1/artifacts/commit', { ...info, artifactId: d.artifactId, storagePath: d.storagePath, sha256Hex })).json();
  return { type: 'file', artifactId: c.data?.artifactId || d.artifactId, mediaType: mime, filename: name };
}

// تنزيل ملف من الخادم بنفس تسجيل الدخول (الرابط وحده يطلب حساباً)
async function download(cfg, url) {
  const origin = new URL(cfg.modeServer).origin;
  const get = target => fetch(target, {
    // لا نرسل رمز الدخول إلا إلى خادم Mode Agent نفسه
    headers: { 'User-Agent': 'ApkLive-Android/1.0', ...(new URL(target).origin === origin && { Authorization: 'Bearer ' + jwt }) },
    signal: AbortSignal.timeout(120000)
  });
  jwt ||= cfg.jwt || '';
  if (!jwt) await login(cfg);
  const t = Date.now();
  const sec = () => ((Date.now() - t) / 1000).toFixed(1) + 'ث';
  let r = await get(url);
  console.log('[وقت] وصلت ترويسة التنزيل', sec(), 'الحالة', r.status, 'النوع', r.headers.get('content-type'), 'الطول', r.headers.get('content-length'), 'الترميز', r.headers.get('transfer-encoding'), 'تحويل', r.redirected);
  const denied = () => r.status === 401 || r.status === 403 || (r.headers.get('content-type') || '').includes('text/html');
  if (denied()) { await login(cfg); r = await get(url); }
  // بعض الخوادم ترجع JSON فيه رابط التنزيل الفعلي بدل الملف
  if (r.ok && !/\.json$/i.test(url) && (r.headers.get('content-type') || '').includes('application/json')) {
    const d = await r.json();
    const next = d.downloadUrl || d.url || d.data?.downloadUrl || d.data?.url;
    if (!next) throw new Error('الخادم أرجع JSON بدل الملف: ' + JSON.stringify(d).slice(0, 200));
    r = await get(new URL(next, url).href);
  }
  // صفحة تسجيل الدخول ليست هي الملف، فلا نرسلها للزبون
  const type = r.headers.get('content-type') || '';
  if (!r.ok || type.includes('text/html')) throw new Error('تنزيل ' + r.status + ' ' + type);
  const chunks = [];
  let size = 0;
  for await (const chunk of r.body) {
    if (!size) console.log('[وقت] أول جزء من الملف', sec());
    chunks.push(chunk);
    size += chunk.length;
    console.log('[وقت] وصل', size, 'بايت عند', sec());
  }
  console.log('[وقت] انتهى التنزيل', sec(), size, 'بايت');
  return Buffer.concat(chunks);
}

module.exports = { login, newConversation, ask, upload, download };
