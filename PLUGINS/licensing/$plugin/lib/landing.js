/**
 * Локальная страница оплаты песочницы ЮKassa для плагина licensing.
 * Публичный лендинг — это $handler-страница `landing/$plugin/handlers/pages/landing/$handler/class.js`
 * (без серверной склейки HTML).
 */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[ch]));
const jsonForScript = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

export function renderSandboxPaymentPage(order) {
    return /* html */`<!DOCTYPE html>
<html lang="ru">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>ЮKassa — оплата заказа ${esc(order.orderId)}</title>
    <style>
        body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 20px; font-family: Inter, -apple-system, "Segoe UI", Roboto, sans-serif; color: #eef4fb;
            background: radial-gradient(60vmax 40vmax at 70% 10%, rgba(124,58,237,.2), transparent 60%), #070a15; }
        .card { width: 100%; max-width: 480px; padding: 30px; border-radius: 22px; background: rgba(14,20,38,.9); border: 1px solid rgba(148,170,200,.2); box-shadow: 0 30px 80px -20px rgba(0,0,0,.7); }
        .head { display: flex; align-items: center; gap: 12px; margin-bottom: 18px; }
        .head img { width: 40px; height: 40px; }
        .k { font-size: 11px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; color: #c4b5fd; }
        .amount { font-size: 40px; font-weight: 800; letter-spacing: -.03em; margin: 8px 0 16px; }
        .row { display: flex; justify-content: space-between; gap: 16px; padding: 10px 0; border-bottom: 1px solid rgba(148,170,200,.12); font-size: 14px; }
        .row span { color: #8b9bb4; }
        .btn { width: 100%; padding: 15px; border-radius: 14px; border: 0; font: inherit; font-weight: 700; font-size: 15px; cursor: pointer; margin-top: 12px; }
        .pay { color: #fff; background: linear-gradient(135deg, #7c3aed, #a855f7); box-shadow: 0 12px 30px -10px rgba(124,58,237,.5); }
        .cancel { color: #b4c2d4; background: rgba(148,170,200,.1); }
        #msg { margin-top: 14px; font-weight: 600; color: #22c55e; min-height: 20px; }
    </style>
</head>
<body>
    <div class="card">
        <div class="head"><div><div class="k">ЮKassa · тестовая оплата</div><b>ODANT-WORK</b></div></div>
        <div class="k" style="color:#8b9bb4">Заказ ${esc(order.orderId)}</div>
        <div class="amount">${Number(order.amountRub).toLocaleString('ru-RU')} ₽</div>
        <div class="row"><span>Назначение</span><b>${esc(order.tierName || order.kind || 'Заказ')}</b></div>
        <div class="row"><span>Плательщик</span><b>${esc(order.customer?.name || '—')}</b></div>
        <div class="row"><span>ИНН</span><b>${esc(order.customer?.inn || '—')}</b></div>
        <div class="row"><span>Статус</span><b id="st">${esc(order.status)}</b></div>
        <button class="btn pay" onclick="confirmPay('payment.succeeded')">Оплатить</button>
        <button class="btn cancel" onclick="confirmPay('payment.canceled')">Отменить платёж</button>
        <div id="msg"></div>
    </div>
    <script>
        const ORDER = ${jsonForScript({ orderId: order.orderId, paymentId: order.paymentId, licenseId: order.licenseId, amount: Number(order.amountRub).toFixed(2) })};
        async function confirmPay(event) {
            const res = await fetch('/api/payments/yookassa/webhook', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    type: 'notification',
                    event,
                    object: {
                        id: ORDER.paymentId,
                        status: event === 'payment.succeeded' ? 'succeeded' : 'canceled',
                        amount: { value: ORDER.amount, currency: 'RUB' },
                        metadata: { orderId: ORDER.orderId, licenseId: ORDER.licenseId },
                    },
                }),
            });
            const data = await res.json();
            document.getElementById('st').textContent = data.status || event;
            document.getElementById('msg').innerHTML = data.status === 'paid'
                ? 'Оплата успешно проведена! Файлы лицензий выпущены в вашем Личном кабинете.<br><button class="btn cancel" style="margin-top:10px" onclick="if(window.opener){window.opener.postMessage({type:\\'odant:order-paid\\'},\\'*\\');window.close();}else{location.href=\\'https://license.odant.org/\\';}">Вернуться в Личный кабинет →</button>'
                : 'Платёж отменён.';
            if (data.status === 'paid' && window.opener) {
                try { window.opener.postMessage({ type: 'odant:order-paid', orderId: ORDER.orderId }, '*'); } catch {}
            }
        }
    </script>
</body>
</html>`;
}
