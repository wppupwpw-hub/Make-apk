# بوت ماسنجر
## التشغيل
محلياً: `ADMIN_PASSWORD=كلمة_قوية node server.js` (Node 18 أو أحدث، بدون مكتبات)
على استضافة (Render / Railway / VPS): أمر التشغيل `npm start` مع المتغير `ADMIN_PASSWORD`.
فيسبوك يشترط رابط HTTPS عام. للتجربة من جهازك استخدم ngrok أو Cloudflare Tunnel.

إذا كانت الاستضافة تمسح الملفات عند إعادة التشغيل، عيّن أيضاً:
`PAGE_ACCESS_TOKEN` و `APP_SECRET` و `VERIFY_TOKEN`

## الربط
1. افتح رابط الخادم وسجّل الدخول (أي اسم مستخدم + كلمة ADMIN_PASSWORD).
2. من developers.facebook.com أنشئ تطبيقاً وأضف Messenger.
3. الصق Page Access Token و App Secret (من App settings ثم Basic) واضغط حفظ.
4. في إعدادات Webhooks بالتطبيق الصق Callback URL و Verify Token ثم Verify and save، واشترك في messages و messaging_postbacks.
5. اضغط «حفظ وربط الصفحة بالتطبيق».
6. جرّب بإرسال رسالة للصفحة من حساب له دور في التطبيق. للرد على عامة الناس تحتاج موافقة Meta على pages_messaging (Advanced Access) ونشر التطبيق.

## الرد بالذكاء الاصطناعي (Mode Agent)
في لوحة التحكم أدخل كلمة مرور حسابك الحالي في التطبيق وتعليمات البوت ثم احفظ.
الكلمات المفتاحية (إن وجدت) لها الأولوية، وما عداها يجيب عنه Mode Agent.
يمكن أيضاً تعيين `MODE_PASSWORD` و `MODE_SERVER` كمتغيرات بيئة.

تنبيه: العنوان الافتراضي يستخدم http، فكلمة المرور ورسائل الزبائن تنتقل دون تشفير. استخدم https إن توفر لخادمك.
