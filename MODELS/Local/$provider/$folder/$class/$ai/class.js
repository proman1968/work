/**
 * Local — прототип моделей ($ai) единого локального провайдера /MODELS/Local.
 * Наследуется всеми локальными моделями через tilde (cross-type $provider → $ai).
 */
export default {
    icon: 'ai:ollama',
    description: 'Локальная модель ИИ',
    isLocal: true,
    protocol: 'local',
    functionCalling: true,
}
