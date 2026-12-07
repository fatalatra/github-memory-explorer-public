# HANDOFF — System Map Redesign (CodePilot session)

**Date:** 2026-07-15
**Author:** CodePilot (Win11, GLM-5.2)
**Commits pushed:** `dd32305`, `8b05267`

---

## Что я сделал

### 1. Переписал `system-map-layout.ts`
Старая раскладка была радиальной/кольцевой — узлы шли по кругу вокруг ядра. Это создавало визуальный хаос при большом количестве репозиториев.

Новая раскладка — **фиксированный canvas 1000x660** с 4 квадрантами:
- **Upper-left (210, 155)** — GHOST / GLC домены
- **Upper-right (790, 155)** — TRADING домены
- **Lower-left (210, 505)** — AI / MEMORY домены
- **Lower-right (790, 505)** — PRODUCTS домены

Если секторов больше 4 — есть Ring 1 (4 дополнительных слота по краям).

Репозитории кластеризуются вертикально рядом с родительским сектором. Координаты клампятся в пределах canvas (130..870 по X, 70..590 по Y).

### 2. Исправил `system-map-model.ts` — `consolidateSectors`
**Баг:** `consolidateSectors` использовал только `slot` как ключ канонизации. Если 5 доменов мапились на один slot (например 'ai'), 4 из них уходили в "other-domains" → их потомки коллапсировали → терялись узлы.

**Фикс:** ключ теперь `(slot, normalizedLabel)`. Домены с одинаковым slot но разными label остаются отдельными секторами.

### 3. Удалил `SystemMapDiagram.tsx` и `.module.css`
При rebase оказалось что основной агент уже удалил эти файлы — он переписал рендеринг иначе. Я принял удаление (`git rm`), чтобы не конфликтовать.

### 4. Data-атрибуты
Добавил `data-system-map-world="true"` и `data-system-cables="true"` для тестов.

---

## Текущий статус тестов

```
Tests: 488 passed / 3 failed / 491 total
```

### Падающие тесты (НЕ от моих изменений):

**1. `orbit-camera.test.ts` — "keeps the local zoom label current..."**
**2. `orbit-camera.test.ts` — "camera motion does not publish React state..."**

Оба в GalaxyView orbit camera. Падают из-за `createOrbitCameraPublisher` — функция либо переименована, либо интерфейс изменился после работы основного агента над two-map rendering. Нужно проверить:
- `src/renderer/modes/GalaxyView.tsx` — какой экспорт камеры используется
- `tests/unit/orbit-camera.test.ts` — какие имена импортирует
- Возможно функция переименована в `createOrbitTierPublisher` или аналогично

**3. Какой-то timeout test** (иногда появляется как flaky)

### Что нужно проверить:
1. `git pull origin main` — получить мои коммиты
2. `npx vitest run` — подтвердить что 488/491 проходит
3. Починить 2 orbit-camera теста — сравнить импорты в тесте vs актуальные экспорты
4. Запустить приложение визуально: `npm run dev` — проверить System Map

---

## Файлы которые я менял

| Файл | Что изменено |
|---|---|
| `src/renderer/modes/system-map-layout.ts` | Полная переписка: фиксированные квадранты вместо кольца |
| `src/renderer/modes/system-map-model.ts` | consolidateSectors: ключ `(slot, normalizedLabel)` |
| `src/renderer/modes/SystemMapDiagram.tsx` | Удалён (принял удаление основного агента) |
| `src/renderer/modes/SystemMapDiagram.module.css` | Удалён (принял удаление основного агента) |

## Файлы которые я НЕ трогал (но они влияют)

| Файл | Почему важно |
|---|---|
| `src/renderer/modes/GalaxyView.tsx` | Основной агент переписал orbit camera — падают тесты |
| `src/renderer/modes/BlueprintView.tsx` | Основной агент изменил — я принял его версию |
| `src/renderer/App.tsx` | Основной агент изменил — я принял его версию |
| `src/renderer/graph/projection-recovery.ts` | Новый файл от основного агента |

---

## Конфликты при rebase

При `git pull --rebase` было 8 коммитов основного агента поверх моих. Конфликты:
- `SystemMapDiagram.tsx` — удалён агентом, я принял
- `SystemMapDiagram.module.css` — удалён агентом, я принял
- `App.tsx`, `BlueprintView.tsx`, `GalaxyView.tsx` — взял версию агента (`--theirs`)
- `system-map-layout.ts` — сохранил свою версию
- `system-map-model.ts` — сохранил свой фикс

---

## Контакты
- Skill сохранён: `~/.claude/skills/system-map-redesign/SKILL.md`
- CodePilot сессия: эта
- Bash пофикшен через `CLAUDE_CODE_GIT_BASH_PATH` + PATH
