# ai — экспертиза и настройки ИИ на `$class`

## 1. Что это

Пакет данных ИИ класса: инструкция эксперта (`AGENT.md`), дефолты (`config.js`), субагенты (`agents/`), навыки (`skills/`) и MCP (`mcp.json`). Наследуется через `~`: базовый пакет (`/$server/$folder/$class/ai`) задаёт общие правила безопасности и канон, а каждый тип и узел (`$structure`, `$module`, `$data` и их наследники) уточняет своё.

REST-вход `prompt` и диалоговый чат (`form/chat`) объявлены на `$structure` (`$server/$folder/$class/$structure/ai/prompt`).

## 2. Единый мировой стандарт

- `AGENT.md` — YAML frontmatter (`name`, `description`, `model?`, `effort?`, `maxTurns?`, `tools?`, `replace?`, `enabled?`) + Markdown-инструкция (слои дописываются; `replace: true` заменяет накопленное).
- `skills/<id>/SKILL.md` — стандарт **Agent Skills** (папочный формат; ближний слой перекрывает по `<id>`, `enabled: false` отключает).
- `agents/<id>.md` — субагенты в стандарте Claude/OpenCode (`name`, `description`, `tools`, `call?`, `requires?`, `model?`, `effort?`, `maxTurns?`).
- `mcp.json` — стандарт `{ "mcpServers": { ... } }` с WORK-ссылками на секреты (`secret:file#key`); слои сливаются по имени сервера (`disabled: true` отключает).
- `config.js` — `{ model, fallbackModels?, subagentModel?, compactModel?, limits?, private?, imageModel?, maxTurns?, ttsModel?, sttModel?, voice?, dot?, hooks?, audit? }`.
- `triggers/` — события на сохранение файлов/документов (`$structure`, `BOSS`).

## 3. Раскладка по слоям

- `$server/$folder/$class/ai/` — базовый `AGENT.md` и дефолтный `config.js`.
- `$server/ai/` — серверные субагенты (`it-admin`, `developer`) и навыки (`lan-inventory`, `node-connect`, `backup-check`, `printer-setup`, `ai-trigger`) — только для корневого узла WORK.
- `$server/$folder/$class/$structure/ai/` — оркестратор структуры, общие субагенты (`explore`, `general`, `secretary`, `auditor`, `analyst`, `reviewer`, `web`, `operator`, `negotiator`), структурные навыки и REST `prompt`.
- `$server/$folder/$class/$structure/$project/ai/` — проектные субагенты (`org-architect`, `builder`, `schema-validator`) и навыки учёта/моделирования.
- `$server/$folder/$class/$data/ai/` — базовый эксперт класса данных и навыки работы с данными (`import-table`, `data-quality`).
- `MODULES/.../ai/` — собственные эксперты, навыки и `mcp.json` модулей (например, `MODULES/Коннекторы/1C`, `MODULES/Коннекторы/Telegram`).
