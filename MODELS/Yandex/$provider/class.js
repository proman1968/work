export default {
    "icon": "ai:yandex",
    "label": "Yandex AI (Алиса)",
    "form": "system",
    "protocol": "yandex",
    "baseUrl": "https://llm.api.cloud.yandex.net/v1/chat/completions",
    "apiKey": "secret:yandex.json",
    "folderId": "secret:yandex.json",
    "METADATA": {
        "STATIC": [
            {
                "id": "folderId",
                "label": "Folder ID (Yandex Cloud)",
                "type": "String",
                "placeholder": "b1g..."
            }
        ]
    }
};
