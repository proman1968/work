import * as fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { rootSystemPath, resolveRootMetaDir } from './system-dir.js';

const BOOT_DIR = path.resolve('.');

function mailCandidatesForRoot(root) {
    const out = [
        rootSystemPath(root, 'mail.json'),
        rootSystemPath(root, 'email.json'),
    ];
    const meta = resolveRootMetaDir(root);
    if (meta)
        out.push(path.join(meta, '#secret', 'email.json'));
    const prevMail = path.join(root, '#system', 'mail.json');
    const prevEmail = path.join(root, '#system', 'email.json');
    if (!out.includes(prevMail)) out.push(prevMail);
    if (!out.includes(prevEmail)) out.push(prevEmail);
    return out;
}

let cachedKey = '';
let cachedTransport = null;
let cachedFromUser = '';

function extractSmtpConfig(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    // 1. Прямой формат #system/mail.json ({ host, port, secure, auth: { user, pass } })
    if (typeof raw.host === 'string' && raw.host.trim()) {
        return {
            transportOpts: raw,
            fromUser: raw.auth?.user || raw.from || 'noreply@localhost',
        };
    }
    // 2. Формат Почты WORK ($server/#secret/email.json: { mailboxes: { addr: { smtp, auth } } })
    if (raw.mailboxes && typeof raw.mailboxes === 'object') {
        for (const [addr, box] of Object.entries(raw.mailboxes)) {
            const host = String(box?.smtp?.host || '').trim();
            if (!host)
                continue;
            const user = String(box?.auth?.user || addr || '').trim();
            const pass = String(box?.auth?.pass || '');
            return {
                transportOpts: {
                    host,
                    port: Number(box.smtp.port) || 465,
                    secure: box.smtp.secure !== false,
                    auth: user ? { user, pass } : undefined,
                },
                fromUser: user || addr || 'noreply@localhost',
            };
        }
    }
    return null;
}

/**
 * Динамически получить настроенный SMTP-транспорт (перечитывает #system/mail.json
 * или почтовый ящик корня WORK из $server/#secret/email.json при изменении файла без рестарта сервера).
 */
export function getMailer() {
    if (process.env.WORK_NO_MAIL === '1')
        return null;

    const cwd = path.resolve('.');
    const roots = cwd === BOOT_DIR ? [cwd] : [cwd, BOOT_DIR];

    for (const root of roots) {
        for (const filePath of mailCandidatesForRoot(root)) {
            try {
                if (!fs.existsSync(filePath))
                    continue;
                const stat = fs.statSync(filePath);
                if (!stat.isFile())
                    continue;
                const key = `${filePath}:${Math.trunc(stat.mtimeMs)}:${stat.size}`;
                if (key === cachedKey && cachedTransport) {
                    return { transport: cachedTransport, fromUser: cachedFromUser, source: filePath };
                }
                const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
                const cfg = extractSmtpConfig(parsed);
                if (!cfg)
                    continue;
                cachedTransport = nodemailer.createTransport(cfg.transportOpts);
                cachedFromUser = cfg.fromUser;
                cachedKey = key;
                return { transport: cachedTransport, fromUser: cachedFromUser, source: filePath };
            }
            catch (e) {
                if (e?.code !== 'ENOENT')
                    console.warn('[mail]', filePath, e?.message || e);
            }
        }
    }
    cachedKey = '';
    cachedTransport = null;
    cachedFromUser = '';
    return null;
}

export const mailer = getMailer()?.transport || null;

/** Текущий файл настроек почты и маскированные значения (без пароля) для формы «Система → Почта». */
export function getMaskedMailSettings() {
    const cwd = path.resolve('.');
    const roots = cwd === BOOT_DIR ? [cwd] : [cwd, BOOT_DIR];
    for (const root of roots) {
        for (const filePath of mailCandidatesForRoot(root)) {
            try {
                if (!fs.existsSync(filePath))
                    continue;
                const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
                const cfg = extractSmtpConfig(raw);
                if (!cfg)
                    continue;
                const opts = cfg.transportOpts || {};
                return {
                    ok: true,
                    host: String(opts.host || ''),
                    port: Number(opts.port || 465),
                    secure: opts.secure !== false,
                    user: String(opts.auth?.user || ''),
                    passSet: Boolean(opts.auth?.pass),
                    source: filePath,
                };
            }
            catch { /* ignore */ }
        }
    }
    return { ok: true, host: '', port: 465, secure: true, user: '', passSet: false, source: '' };
}

/** Записать #system/mail.json (прямой формат SMTP); пустой/маскированный пароль не затирает сохранённый. */
export function writeMailConfig(patch = {}) {
    const cwd = path.resolve('.');
    const current = getMaskedMailSettings();
    const target = current.source && path.basename(current.source) === 'mail.json'
        ? current.source
        : rootSystemPath(cwd, 'mail.json');
    let raw = {};
    try {
        if (fs.existsSync(target))
            raw = JSON.parse(fs.readFileSync(target, 'utf-8')) || {};
    }
    catch { raw = {}; }
    if (typeof raw.host !== 'string')
        raw = {};
    const pass = String(patch.pass ?? '');
    const keepPass = !pass || /^[\*•]+$/.test(pass);
    const next = {
        ...raw,
        host: String(patch.host ?? raw.host ?? '').trim(),
        port: Number(patch.port ?? raw.port ?? 465) || 465,
        secure: patch.secure !== undefined ? Boolean(patch.secure) : (raw.secure !== false),
        auth: {
            user: String(patch.user ?? raw.auth?.user ?? '').trim(),
            pass: keepPass ? String(raw.auth?.pass || '') : pass,
        },
    };
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(next, null, 2), 'utf-8');
    return getMaskedMailSettings();
}
