/**
 * Первый запуск и кроссплатформенный автозапуск: доктор окружения (рекомендуемый вид по ОС и правам),
 * launchd LaunchAgent для macOS, признак настроенного автозапуска (#system/autostart.json),
 * консент-логика первого запуска (явный тип/отказ), engines.node >= 22.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    buildLaunchdPlist, buildWindowsRunValue, doctorPlan, isAutostartConfigured, maybeFirstRunAutostart, normalizeAutostartType,
} from '../scripts/autostart.mjs';

let tmp;

describe('автозапуск при первом запуске: кроссплатформенный механизм', () => {
    before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-first-run-')); });
    after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });

    it('buildLaunchdPlist: LaunchAgent с RunAtLoad/KeepAlive, watchdog --boot и env', () => {
        const plist = buildLaunchdPlist({
            nodePath: '/usr/local/bin/node',
            watchdogScript: '/opt/work/scripts/watchdog.mjs',
            workRoot: '/opt/work',
            updateIntervalMinutes: 30,
            logPath: '/opt/work/$server/#system/work-launchd.log',
        });
        assert.match(plist, /<string>org\.odant\.work<\/string>/, 'Label');
        assert.match(plist, /<string>\/usr\/local\/bin\/node<\/string>/);
        assert.match(plist, /<string>\/opt\/work\/scripts\/watchdog\.mjs<\/string>/);
        assert.match(plist, /<string>--boot<\/string>/);
        assert.match(plist, /<string>--root=\/opt\/work<\/string>/);
        assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
        assert.match(plist, /<key>KeepAlive<\/key>\s*<true\/>/);
        assert.match(plist, /<key>WORK_NO_BROWSER<\/key>\s*<string>1<\/string>/);
        assert.match(plist, /<key>WORK_UPDATE_INTERVAL_MINUTES<\/key>\s*<string>30<\/string>/);
        assert.ok(plist.startsWith('<?xml'), 'валидный plist-заголовок');
        const withQuote = buildLaunchdPlist({ nodePath: '/a&b', workRoot: '/x<y', watchdogScript: '/w' });
        assert.ok(withQuote.includes('/a&amp;b') && withQuote.includes('/x&lt;y'), 'XML-экранирование путей');
    });

    it('doctorPlan: рекомендует вид автозапуска по ОС и правам, Node < 22 — ошибка доктора', () => {
        const winUser = doctorPlan({ platform: 'win32', nodeVersion: '22.16.0', has: (c) => c === 'schtasks' });
        assert.equal(winUser.supported, true);
        assert.equal(winUser.defaultType, 'onlogon', 'Windows без админа — ONLOGON');
        assert.match(winUser.label, /ONLOGON/);
        assert.ok(winUser.checks.find(c => c.name === 'node').ok);

        const winNoSch = doctorPlan({ platform: 'win32', nodeVersion: '22.16.0', has: () => false });
        assert.equal(winNoSch.supported, true, 'Windows всегда поддержан: без schtasks — HKCU Run');
        assert.equal(winNoSch.defaultType, 'run', 'без schtasks — HKCU Run без админа');

        const oldNode = doctorPlan({ platform: 'win32', nodeVersion: '20.11.0', has: (c) => c === 'schtasks' });
        const node = oldNode.checks.find(c => c.name === 'node');
        assert.equal(node.ok, false);
        assert.match(node.hint, />= 22/);

        const linUser = doctorPlan({ platform: 'linux', nodeVersion: '22.16.0', has: (c) => c === 'crontab', hasSystemd: true });
        assert.equal(linUser.defaultType, 'systemd-user', 'Linux без root — пользовательский systemd');
        const linRoot = doctorPlan({ platform: 'linux', nodeVersion: '22.16.0', has: (c) => c === 'crontab', hasSystemd: true, isAdmin: true });
        assert.equal(linRoot.defaultType, 'systemd-system');
        const linCron = doctorPlan({ platform: 'linux', nodeVersion: '22.16.0', has: (c) => c === 'crontab', hasSystemd: false });
        assert.equal(linCron.defaultType, 'cron', 'без systemd — fallback cron');

        const mac = doctorPlan({ platform: 'darwin', nodeVersion: '22.16.0', has: (c) => c === 'launchctl' || c === 'crontab' });
        assert.equal(mac.defaultType, 'launchd', 'macOS — LaunchAgent');
        const macCron = doctorPlan({ platform: 'darwin', nodeVersion: '22.16.0', has: (c) => c === 'crontab' });
        assert.equal(macCron.defaultType, 'cron', 'macOS без launchctl — cron');

        const other = doctorPlan({ platform: 'freebsd', nodeVersion: '22.16.0' });
        assert.equal(other.supported, false);
    });

    it('isAutostartConfigured/#system/autostart.json: явный выбор "none" тоже считается настроенным', async () => {
        assert.equal(isAutostartConfigured(tmp), false);
        const res = await maybeFirstRunAutostart({
            workRoot: tmp,
            cliArgs: ['--autostart-type=none'],
            interactive: false,
            env: {},
        });
        assert.equal(res.skipped, 'none');
        assert.equal(isAutostartConfigured(tmp), true);
        const cfgFile = path.join(tmp, '#system', 'autostart.json');
        assert.equal(JSON.parse(fs.readFileSync(cfgFile, 'utf8')).type, 'none');
        const again = await maybeFirstRunAutostart({ workRoot: tmp, cliArgs: [], interactive: true, env: {} });
        assert.equal(again.skipped, 'configured', 'повторно не спрашивает');
    });

    it('maybeFirstRunAutostart: WORK_NO_FIRST_RUN/WORK_TEST отключают, --no-autostart фиксирует отказ', async () => {
        const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'work-first-run-'));
        try {
            assert.equal((await maybeFirstRunAutostart({ workRoot: fresh, env: { WORK_NO_FIRST_RUN: '1' } })).skipped, 'env');
            assert.equal((await maybeFirstRunAutostart({ workRoot: fresh, env: { WORK_TEST: '1' } })).skipped, 'env');
            assert.equal(isAutostartConfigured(fresh), false);
            const declined = await maybeFirstRunAutostart({ workRoot: fresh, cliArgs: ['--no-autostart'], interactive: false, env: {} });
            assert.equal(declined.skipped, 'flag');
            assert.equal(JSON.parse(fs.readFileSync(path.join(fresh, '#system', 'autostart.json'), 'utf8')).type, 'none');
        }
        finally {
            try { fs.rmSync(fresh, { recursive: true, force: true }); } catch { /* ignore */ }
        }
    });

    it('normalizeAutostartType: допустимые виды по платформам, опечатка — ошибка (а не молчаливый дефолт)', () => {
        assert.equal(normalizeAutostartType('', 'win32'), '');
        assert.equal(normalizeAutostartType('ONLOGON', 'win32'), 'onlogon');
        assert.equal(normalizeAutostartType('service', 'win32'), 'service');
        assert.equal(normalizeAutostartType('run', 'win32'), 'run', 'HKCU Run — безадминный fallback');
        assert.equal(normalizeAutostartType('cron', 'linux'), 'cron');
        assert.equal(normalizeAutostartType('systemd-user', 'linux'), 'systemd-user');
        assert.equal(normalizeAutostartType('launchd', 'darwin'), 'launchd');
        assert.equal(normalizeAutostartType('none', 'darwin'), 'none');
        assert.throws(() => normalizeAutostartType('cron', 'win32'), /Неизвестный вид автозапуска/);
        assert.throws(() => normalizeAutostartType('service', 'linux'), /Неизвестный вид автозапуска/);
    });

    it('buildWindowsRunValue: команда HKCU Run — watchdog --boot с абсолютными путями и root', () => {
        const v = buildWindowsRunValue('C:\\Program Files\\nodejs\\node.exe', 'C:\\WORK\\scripts\\watchdog.mjs', 'C:\\WORK');
        assert.equal(v, '"C:\\Program Files\\nodejs\\node.exe" "C:\\WORK\\scripts\\watchdog.mjs" --boot "--root=C:\\WORK"');
    });

    it('package.json: engines.node >= 22 зафиксирован', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
        assert.equal(pkg.engines?.node, '>=22');
    });
});
