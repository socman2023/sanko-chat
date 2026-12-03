# Общая инфраструктура чатов — критическая зависимость

03.12.2026: прежний Yandex Cloud Gateway удалён вместе с облаком при отключении CDN архива. Не использовать удалённый адрес как рабочий резерв. Прямые Worker и D1/KV/Vectorize не удалять.

Восстановление: отдельный сервис heroes-chat-gateway на HOSTKEY VPS 160993 (193.107.211.125, Debian 13), новый DNS-only A chat-api.kniazhich.ru, HTTPS /chat, Nginx и systemd. Статус: подготовлено, НЕ подтверждено развёртывание. Архив archive.kniazhich.ru использует тот же VPS, но отдельный vhost. Нельзя удалять VPS, DNS, Nginx или сертификаты без проверки всех зависимых проектов. Никаких секретов в GitHub.

Чаты: socman2023/oleshka-chat, socman2023/sanko-chat. Worker: oleshka-chat-api и sanko-chat-api. Основной маршрут — напрямую Cloudflare; резервный — HOSTKEY после сквозного теста. HMAC GATEWAY_SHARED_SECRET хранится только на сервере и в двух Worker. Нельзя менять URL рабочего резерва до проверки; одинаковые conversationId и deliveryKey во всех маршрутах. Лимиты Worker сохраняются. Перед удалением ресурса сверять данный реестр в обоих чатах и архиве.
