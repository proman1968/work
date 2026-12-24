import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

function read(rel) {
    return fs.readFileSync(path.join(ROOT, ...rel.split('/')), 'utf-8');
}

describe('лендинг, единая поддержка и иконки плагинов', () => {
    it('иконки всех корневых плагинов и лендинга существуют в SVG-спрайтах', () => {
        const pluginDirs = fs.readdirSync(path.join(ROOT, 'PLUGINS'), { withFileTypes: true })
            .filter(e => e.isDirectory() && !e.name.startsWith('$') && !e.name.startsWith('#'))
            .map(e => e.name);
        const refs = [];
        for (const slug of pluginDirs) {
            const file = path.join(ROOT, 'PLUGINS', slug, '$plugin', 'class.js');
            if (!fs.existsSync(file)) continue;
            const m = fs.readFileSync(file, 'utf-8').match(/\bicon\s*:\s*['"]([^'"]+)['"]/);
            if (m) refs.push({ name: `PLUGINS/${slug}`, icon: m[1] });
        }
        const landingHandler = read('PLUGINS/landing/$plugin/$folder/$class/$structure/$server/handlers/pages/landing/$handler/class.js');
        const lm = landingHandler.match(/\bicon\s*:\s*["']([^"']+)["']/);
        if (lm) refs.push({ name: 'pages/landing', icon: lm[1] });

        for (const { name, icon } of refs) {
            if (!icon.includes(':')) continue;
            const [set, symbol] = icon.split(':');
            const svgFile = path.join(ROOT, 'oda', 'tools', 'icons', 'lib', 'svg', `${set}.svg`);
            assert.ok(fs.existsSync(svgFile), `${name}: спрайт ${set}.svg существует`);
            const svg = fs.readFileSync(svgFile, 'utf-8');
            assert.ok(svg.includes(`id="${symbol}"`), `${name}: иконка ${icon} есть в ${set}.svg`);
        }
        assert.equal(/\bicon\s*:\s*['"]carbon:web-services['"]/.test(read('PLUGINS/landing/$plugin/class.js')), false);
        assert.match(read('PLUGINS/landing/$plugin/class.js'), /icon:\s*'carbon:application-web'/);
        assert.match(read('PLUGINS/Weather/$plugin/class.js'), /icon:\s*'carbon:cloudy'/);
    });

    it('«Поддержка WORK» — одна субформа «Обращения в поддержку» с созданием, ответом и экраном', () => {
        const base = '$server/$folder/$class/$structure/$user/handlers/pages/form/support';
        const container = read(`${base}/$handler/class.js`);
        assert.match(container, /label:\s*'Поддержка WORK'/);
        assert.match(container, /icon:\s*'odant:logo'/);
        assert.equal(fs.existsSync(path.join(ROOT, ...`${base}/tickets`.split('/'))), false, 'дублирующая субформа tickets удалена');
        const analytics = read(`${base}/analytics/$handler/class.js`);
        assert.match(analytics, /label:\s*'Обращения в поддержку'/);
        assert.match(analytics, /icon:\s*'odant:logo'/);
        assert.match(analytics, /\border:\s*10\b/);
        assert.match(analytics, /\+ Новое обращение/);
        assert.match(analytics, /<work-support-panel/);
        assert.match(analytics, /<work-support-remote-bar/);
        assert.match(analytics, /support_reply/);
        assert.match(analytics, /support_remote/);
        assert.doesNotMatch(analytics, /Открыть чат поддержки/);
        const removed = JSON.parse(read('$server/removed-paths.json'));
        assert.ok(removed.includes('$server/$folder/$class/$structure/$user/handlers/pages/form/support/tickets'));
    });

    it('консультант лендинга использует штатный item-consultant и .task в ЛК, без /api/agent/chat', () => {
        const handlerDir = 'PLUGINS/landing/$plugin/$folder/$class/$structure/$server/handlers/pages/landing/$handler';
        const cls = read(`${handlerDir}/class.js`);
        const page = read(`${handlerDir}/page.js`);
        assert.match(cls, /\/~\/lib\/consultant\/consultant\.js/);
        assert.match(cls, /id="aiGuestPane"/);
        assert.match(cls, /id="aiConsultantHost"/);
        assert.match(page, /item-consultant/);
        assert.match(page, /askAboutContext/);
        assert.match(page, /pendingAiQuestion/);
        assert.match(page, /openWorkAuthDialog\(\{ mode: 'login' \}\)/);
        assert.doesNotMatch(page, /\/api\/agent\/chat/);
        assert.doesNotMatch(page, /answerViaWorkAiAgent/);
        assert.ok(fs.existsSync(path.join(ROOT, 'PLUGINS', 'landing', '$plugin', '$folder', '$class', '$structure', '$user', 'ai', 'AGENT.md')));
        assert.ok(fs.existsSync(path.join(ROOT, 'PLUGINS', 'landing', '$plugin', '$folder', '$class', '$structure', '$user', 'ai', 'skills', 'odant-product', 'SKILL.md')));
        const router = read('PLUGINS/licensing/$plugin/lib/http-router.js');
        assert.doesNotMatch(router, /\/api\/agent\/chat/);
        assert.doesNotMatch(router, /answerViaWorkAiAgent/);
        const supportClass = read('PLUGINS/support/$plugin/class.js');
        assert.doesNotMatch(supportClass, /\/api\/agent/);
    });
});
