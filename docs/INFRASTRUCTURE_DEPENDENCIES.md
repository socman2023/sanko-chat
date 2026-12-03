# Critical shared chat infrastructure

03.12.2026: owner confirmed the previous Yandex Cloud infrastructure was deleted during archive cleanup. Restore the tested Yandex Cloud architecture; HOSTKEY proposal cancelled by owner. Do not use archive domains or servers for chat transport.

Production chat sites:
- https://socman2023.github.io/oleshka-chat/
- https://socman2023.github.io/sanko-chat/

Primary route: direct existing Cloudflare Workers. Backup: Yandex API Gateway -> private Cloud Functions heroes-chat-gateway (tested version 0.3.0) -> HMAC-signed existing Worker gateway routes. Same conversationId and deliveryKey on both routes. Both chats verified working from Russian user networks on 30.11.2026 before deletion. 03.12.2026: restored backup gateway https://d5d9l6jdevcr81g7r5na.k1mxzkh0.apigw.yandexcloud.net/chat. Health, CORS and signed result checks passed for both Workers. Frontend endpoint updated in both main branches; browser and Russian network checks launched. Old endpoint is obsolete. Direct route and Worker databases remain unchanged.

Restored service account heroes-gateway-invoker, role functions.functionInvoker, API Gateway heroes-chat-public, Node.js 22, index.handler, 128MB, 10s, private function, GATEWAY_PUBLIC_ENABLED=true, payload format 0.1, ingress secret in operationContext. Shared HMAC secret must match both Workers; no secrets in GitHub or browser. Update both frontend URLs together only after health, private-access and signed result checks. New folder ID: b1gi9j4kqe7f1kjegn1l. Record actual new function and service account IDs when available. Re-run browser failover and Russian network tests.

Before deleting any cloud/account/service, check every project repository's infrastructure dependencies. Deleting archive CDN must never delete chat resources. Archive hosting and chat routing are distinct.
