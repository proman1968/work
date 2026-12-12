export default {
    "icon": "ai:gigachat",
    "description": "Модель провайдера GigaChat (Сбер)",
    "protocol": "gigachat",
    "baseUrl": "https://gigachat.devices.sberbank.ru/api/v1/chat/completions",
    "functionCalling": true,
    "authUrl": "https://ngw.devices.sberbank.ru:9443/api/v2/oauth",
    "token": "secret:gigachat.json",
    "scope": "GIGACHAT_API_PERS",
    "METADATA": {
        "STATIC": [
            {
                "id": "token",
                "label": "Token (GigaChat OAuth)",
                "type": "Password",
                "isSecret": true,
                "placeholder": "Authorization key (GigaChat OAuth)"
            },
            {
                "id": "authUrl",
                "label": "URL авторизации (OAuth)",
                "type": "Url",
                "placeholder": "https://ngw.devices.sberbank.ru:9443/api/v2/oauth"
            },
            {
                "id": "scope",
                "label": "Scope (GigaChat)",
                "type": "String",
                "list": ["GIGACHAT_API_PERS", "GIGACHAT_API_B2B", "GIGACHAT_API_CORP"],
                "placeholder": "GIGACHAT_API_PERS"
            }
        ]
    }
};
