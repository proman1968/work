import { linkifyWork, parseWorkLinkHref } from '/~/lib/work-links.js';
import { isWorkFileItem } from '/$server/$folder/lib/modal-form.js';
import { openInExplorerTab } from '/$server/$folder/lib/open-tab.js';
import '/$server/$folder/lib/collapsible/collapsible.js';

function attachmentMediaKind(att, cached) {
    const kind = cached?.DATA?.mediaKind || cached?.mediaKind || att?.mediaKind || '';
    return String(kind).toLowerCase();
}

const AUTHOR_COLORS = [
    '#2563eb', '#7c3aed', '#059669', '#d97706', '#dc2626', '#0891b2', '#db2777', '#4f46e5',
];

function authorColorFor(id) {
    const s = String(id || '');
    let h = 0;
    for (let i = 0; i < s.length; i++)
        h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    return AUTHOR_COLORS[Math.abs(h) % AUTHOR_COLORS.length];
}

function extOfPath(p) {
    const base = String(p || '').split('/').pop() || '';
    const idx = base.lastIndexOf('.');
    return idx > -1 ? base.slice(idx + 1).toLowerCase() : '';
}

function fileUrlOf(p) {
    if (!p) return '';
    const norm = String(p).startsWith('/') ? String(p) : '/' + String(p);
    try {
        return encodeURI((globalThis.location?.origin || '') + norm);
    }
    catch {
        return norm;
    }
}

const TASK_FILLER_BODY_RE = /^(?:(?:да+|нет|ок|окей|ладно|хорошо|понял|понятно|конечно|разумеется|безусловно|без|проблем|привет|здравствуй(?:те)?|спасибо|благодарю|погнали|поехали|начинай|продолж\S*|попробую|давай(?:те)?|готов\S*|приступа\S*|может|быть|посмотрим|сделай|сделаю|помоги|помогу|вот|это|обсуждени[ея]|остановил(?:ся|ась)|дальше|ещ[её]|я|мы|сейчас|просто|начн[её]м|пожалуйста)[\s,!.:;—–-]*)+$/i;
const TASK_FILLER_REPLY_RE = /^(?:да+|ок|окей|ладно|хорошо|понял|понятно|конечно|разумеется|безусловно)[,!.:;\s]+(?:я\s+|мы\s+|давай(?:те)?\s+|вот\s+)?(?:продолж\S*|остановил\S*|приступа\S*|начн[её]м|готов\S*)(?:[\s,!.:;—–-]+(?:обсуждени[ея]|работ[уы]|разговор|диалог|дальше|сейчас))*[\s!.,:;?…😊👍]*$/i;

function cleanTaskCardTitle(raw) {
    return String(raw || '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/[\r\n]+/g, ' ')
        .replace(/^["'«»„“]+|["'«»„“.,:;!?]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
}

function isFillerTaskCardTitle(title) {
    const clean = cleanTaskCardTitle(title).replace(/[😊👍👌🙏🤖✅❌]+/g, '').trim();
    if (!clean)
        return true;
    return TASK_FILLER_BODY_RE.test(clean) || TASK_FILLER_REPLY_RE.test(clean);
}

function heuristicTaskCardTitle(text) {
    const firstLine = String(text || '').trim().split(/\r?\n/)[0] || '';
    const cleaned = firstLine
        .replace(/^(?:привет|здравствуй(?:те)?|пожалуйста|слушай|можешь|помоги|нужно|надо|сделай|давай)[,!.:;\s]+/i, '')
        .replace(/[`*_#<>[\]()]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const src = cleaned || firstLine.replace(/\s+/g, ' ').trim();
    if (!src)
        return '';
    const words = src.split(' ').filter(Boolean);
    const short = words.slice(0, 6).join(' ').slice(0, 56).replace(/[.,:;!?-]+$/, '').trim();
    return short.length >= 3 && !isFillerTaskCardTitle(short) ? short : '';
}

function resolveTaskCardTitle(data, fallback = '') {
    if (data && typeof data === 'object') {
        const title = cleanTaskCardTitle(data.title || '');
        if (title && !isFillerTaskCardTitle(title))
            return title;
        const name = cleanTaskCardTitle(data.name || '');
        if (name && !isFillerTaskCardTitle(name))
            return name;
        const items = Array.isArray(data.items) ? data.items : [];
        for (const it of items) {
            if (it?.type !== 'user' || !it.content)
                continue;
            const h = heuristicTaskCardTitle(String(it.content));
            if (h)
                return h;
        }
        if (data.prompt) {
            const h = heuristicTaskCardTitle(String(data.prompt));
            if (h)
                return h;
        }
        if (title)
            return title;
        if (name)
            return name;
    }
    return cleanTaskCardTitle(fallback) || '';
}

export default {
    imports: 'oda//button, oda//icon, oda//markdown//markdown-viewer, ~/lib//node-explorer.js',
}

ODA({is: 'chat-item',
    imports: 'oda//button, oda//icon, oda//markdown//markdown-viewer, ~/lib//node-explorer.js',
    template: /* html */`
        <style>
            :host {
                @apply --horizontal;
                min-height: 0;
                flex-shrink: 0;
                overflow: visible;
                border-radius: 4px;
                opacity: 0;
                transition: opacity .16s ease;
                box-sizing: border-box;
                max-width: 100%;
            }
            :host([visible]){
                opacity: 1;
            }
            :host([expanded]){
                position: fixed;
                z-index: 30;
                border-radius: 0px;
                top: 0px;
                left: 0px;
                right: 0px;
                bottom: 0px;
                max-height: none;
                overflow: auto;
                background: var(--content-background);
            }
            :host([expanded]) .card{
                border-radius: 0px;
            }
            :host([expanded]) .title{
                @apply --accent-invert;
            }
            :host(:not([expanded]):not([compact])) .card {
                max-height: var(--chat-card-max, none);
            }
            :host(:not([expanded]):not([compact])) .card.task-card {
                max-height: none;
                max-width: calc(100% - 76px);
                flex: 1 1 0%;
                min-width: 0;
            }
            :host(:not([expanded]):not([compact])) .card.wide-card {
                max-height: none;
                max-width: calc(100% - 38px);
                flex: 1 1 0%;
                min-width: 0;
            }
            :host([compact]) .card {
                cursor: pointer;
            }
            .title.task-title {
                cursor: pointer;
            }
            .card-actions {
                display: flex;
                align-items: center;
                gap: 2px;
                flex-shrink: 0;
            }
            .pin-btn {
                opacity: .62;
                border-radius: 50%;
            }
            .pin-btn:hover {
                opacity: 1;
            }
            .pin-btn[pinned] {
                opacity: 1;
                color: var(--accent-color);
            }

            .card {
                min-width: 70px;
                min-height: 0;
                max-height: 100%;
                overflow: hidden;
                border-radius: 10px;
                width: min-content;
            }
            .preview {
                min-height: 0;
                overflow: auto;
                width: stretch;
            }
            :host([compact]) {
                width: 100%;
                border-radius: 0;
                box-sizing: border-box;
            }
            :host([compact]) .card {
                width: 100%;
                border-radius: 0;
                border: 1px solid var(--border-color);
                box-shadow: none;
                box-sizing: border-box;
            }
            :host([compact]) .preview {
                max-height: 220px;
                border-top: 1px solid var(--border-color);
            }
            .card[raised] {
                border-radius: 0px !important;
            }
            .sender {
                position: sticky;
                bottom: 0px;
                border-radius: 50% !important;
            }
            .body {
                user-select: text;
                overflow: hidden;
            }
            .title {
                font-size: xx-small;
                min-height: 26px;
                flex-shrink: 0;
                transition: background-color .5s;
            }
            .title oda-button {
                scale: .8;
                border-radius: 50%;
            }
            .title oda-button:hover {
                @apply --hover;
            }
            item-node{
                padding: 2px 8px;
                font-size: x-small;
            }
            .file-time{
                @apply --no-flex;
                font-size: xx-small;
                opacity: .55;
                margin-left: 6px;
                white-space: nowrap;
                align-self: center;
            }

            /* --- Пузыри мессенджера --- */
            .avatar-slot {
                display: flex;
                flex-direction: column;
                justify-content: flex-end;
                width: 32px;
                flex-shrink: 0;
                margin-right: 6px;
            }
            .avatar-slot.hidden-avatar {
                visibility: hidden;
            }
            .bubble-row {
                display: flex;
                align-items: flex-end;
                gap: 6px;
                min-width: 0;
                flex: 0 1 auto;
                max-width: 100%;
                position: relative;
            }
            .bubble-row.own {
                flex-direction: row-reverse;
                max-width: 78%;
            }
            .bubble-row.peer.with-avatar {
                max-width: calc(100% - 38px);
            }
            .bubble-row.peer.no-actions {
                padding-right: 38px;
                box-sizing: border-box;
            }
            .bubble {
                position: relative;
                display: flex;
                flex-direction: column;
                gap: 4px;
                flex: 0 1 auto;
                min-width: min(68px, 100%);
                max-width: 100%;
                padding: 7px 11px 6px;
                box-sizing: border-box;
                border-radius: 15px;
                font-size: 14px;
                line-height: 1.42;
                color: var(--content-color);
                background: var(--content-background);
                border: 1px solid color-mix(in oklch, var(--border-color) 55%, transparent);
                box-shadow: var(--elevation-1);
                transition: background-color .15s ease, box-shadow .15s ease;
            }
            .bubble.own {
                background: color-mix(in oklch, var(--accent-color) 14%, var(--content-background));
                border-color: color-mix(in oklch, var(--accent-color) 26%, transparent);
            }
            .bubble.peer.grp-last {
                border-bottom-left-radius: 4px;
            }
            .bubble.peer:not(.grp-first) {
                border-top-left-radius: 6px;
            }
            .bubble.own.grp-last {
                border-bottom-right-radius: 4px;
            }
            .bubble.own:not(.grp-first) {
                border-top-right-radius: 6px;
            }
            .bubble.pending {
                opacity: .78;
            }
            .bubble.send-error {
                border-color: var(--error-color);
                background: color-mix(in oklch, var(--error-color) 8%, var(--content-background));
            }
            .bubble-author {
                font-size: 12px;
                font-weight: 700;
                line-height: 1.25;
                margin-bottom: 1px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .reply-quote {
                display: flex;
                flex-direction: column;
                gap: 1px;
                padding: 4px 8px;
                border-radius: 8px;
                border-left: 3px solid var(--accent-color);
                background: color-mix(in oklch, var(--accent-color) 9%, transparent);
                cursor: pointer;
                font-size: 12px;
                line-height: 1.3;
                max-width: 100%;
                box-sizing: border-box;
            }
            .reply-quote:hover {
                background: color-mix(in oklch, var(--accent-color) 15%, transparent);
            }
            .reply-quote-author {
                font-weight: 700;
                color: var(--accent-color);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .reply-quote-text {
                opacity: .8;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .bubble-atts {
                display: flex;
                flex-direction: column;
                gap: 6px;
                margin: 2px 0;
                min-width: 0;
            }
            .bubble-media {
                display: flex;
                flex-direction: column;
                gap: 6px;
                min-width: 0;
            }
            .bubble-files {
                display: flex;
                flex-wrap: wrap;
                align-items: flex-start;
                gap: 6px;
                min-width: 0;
            }
            .att-img {
                display: block;
                max-width: min(320px, 100%);
                max-height: 280px;
                border-radius: 10px;
                object-fit: cover;
                cursor: pointer;
                background: var(--subtle-background);
            }
            .att-video {
                display: block;
                max-width: min(340px, 100%);
                max-height: 240px;
                border-radius: 10px;
                background: #000;
            }
            .att-audio {
                width: min(280px, 100%);
                height: 36px;
            }
            .att-node {
                display: flex;
                align-items: center;
                gap: 4px;
                padding: 4px 6px;
                border-radius: 10px;
                background: color-mix(in oklch, var(--content-background) 75%, var(--subtle-background));
                border: 1px solid color-mix(in oklch, var(--border-color) 70%, transparent);
                cursor: pointer;
                flex: 0 1 auto;
                min-width: 0;
                max-width: 240px;
                box-sizing: border-box;
                overflow: hidden;
            }
            .att-node:hover {
                border-color: var(--accent-color);
            }
            .bubble-collapsible {
                --collapsible-fade-bg: var(--content-background);
                min-width: 0;
            }
            .bubble.own .bubble-collapsible {
                --collapsible-fade-bg: color-mix(in oklch, var(--accent-color) 14%, var(--content-background));
            }
            .preview-collapsible,
            .card-text-collapsible {
                min-width: 0;
                width: 100%;
            }
            .include-files {
                display: flex;
                flex-wrap: wrap;
                align-items: flex-start;
                gap: 6px;
                padding: 8px;
                min-width: 0;
            }
            .bubble-body-line {
                display: flex;
                flex-direction: column;
                min-width: 0;
            }
            .bubble-text {
                white-space: pre-wrap;
                word-break: break-word;
                user-select: text;
                min-width: 0;
            }
            .bubble-md {
                display: block;
                min-width: 0;
                max-width: 100%;
                overflow-x: auto;
                font-size: 14px;
                line-height: 1.45;
                user-select: text;
                --content-color: inherit;
            }
            .bubble-meta {
                display: inline-flex;
                align-items: center;
                justify-content: flex-end;
                gap: 4px;
                align-self: flex-end;
                margin-top: 1px;
                font-size: 11px;
                line-height: 1;
                opacity: .68;
                user-select: none;
                white-space: nowrap;
            }
            .bubble.own .bubble-meta {
                opacity: .78;
            }
            .card-meta {
                display: inline-flex;
                align-items: center;
                justify-content: flex-end;
                gap: 4px;
                align-self: flex-end;
                padding: 0 10px 6px;
                font-size: 11px;
                line-height: 1;
                opacity: .68;
                user-select: none;
                white-space: nowrap;
            }
            .edited-tag {
                font-style: italic;
                font-size: 10.5px;
            }
            .ticks {
                display: inline-flex;
                align-items: center;
                color: currentColor;
            }
            .ticks.read {
                color: var(--accent-color);
                opacity: 1;
            }
            .send-err-box {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 6px;
                margin-top: 2px;
                font-size: 12px;
                color: var(--error-color);
            }
            .send-err-btn {
                border: 1px solid currentColor;
                background: transparent;
                color: inherit;
                border-radius: 999px;
                padding: 2px 8px;
                font: inherit;
                font-size: 11px;
                font-weight: 600;
                cursor: pointer;
            }
            .send-err-btn:hover {
                background: color-mix(in oklch, var(--error-color) 12%, transparent);
            }
            .hover-actions {
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 2px;
                width: 32px;
                box-sizing: border-box;
                opacity: 0;
                pointer-events: none;
                transition: opacity .14s ease;
                flex-shrink: 0;
                align-self: flex-start;
                position: sticky;
                top: var(--chat-sticky-top, 8px);
                z-index: 1;
                background: color-mix(in oklch, var(--content-background) 92%, transparent);
                border: 1px solid color-mix(in oklch, var(--border-color) 60%, transparent);
                border-radius: 999px;
                padding: 3px 4px;
                box-shadow: 0 2px 6px var(--shadow-color);
            }
            .bubble-row:hover .hover-actions,
            .bubble-row:focus-within .hover-actions,
            .bubble-row.menu-open .hover-actions {
                opacity: 1;
                pointer-events: auto;
            }
            .hover-btn {
                border: none;
                background: transparent;
                color: var(--content-color);
                width: 22px;
                height: 22px;
                border-radius: 50%;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                cursor: pointer;
                padding: 0;
            }
            .hover-btn:hover {
                background: color-mix(in oklch, var(--accent-color) 14%, transparent);
                color: var(--accent-color);
            }
            @media (max-width: 768px) {
                .bubble-row.own {
                    max-width: 88%;
                }
            }
        </style>

        <!-- Режим пузыря мессенджера -->
        <div class="avatar-slot" ~if="isBubble && !isSender && !isDm && hasSenderAvatar" ~class="{'hidden-avatar': !groupLast}">
            <item-icon class="sender" icon-size="28" :$item="sender" :icon="isAgentSender ? 'bootstrap:robot' : ''" :title="isAgentSender ? agentSenderTitle : ''" :default="isAgentSender ? 'bootstrap:robot' : ''"></item-icon>
        </div>
        <div class="bubble-row" ~if="isBubble" ~class="{ own: isSender, peer: !isSender, 'with-avatar': !isSender && !isDm && hasSenderAvatar, 'no-actions': isPending || sendError, 'menu-open': _menuOpen }" ~style="cardLayoutStyle">
            <div class="bubble" ~class="{ own: isSender, peer: !isSender, 'grp-first': groupFirst, 'grp-last': groupLast, pending: isPending, 'send-error': Boolean(sendError) }" @contextmenu.prevent.stop="openMessageMenu($event)" @collapsible-collapse="onCollapsibleCollapse($event)">
                <div class="bubble-author" ~if="!isDm && !isSender && groupFirst && senderDisplayName" ~style="{ color: authorColor }">{{senderDisplayName}}</div>
                <div class="reply-quote" ~if="replyInfo" @tap.stop="scrollToReply($event)">
                    <div class="reply-quote-author">{{replyInfo.senderLabel || replyInfo.sender || 'Сообщение'}}</div>
                    <div class="reply-quote-text">{{replyInfo.preview}}</div>
                </div>
                <div class="bubble-atts" ~if="attachmentItems.length">
                    <div class="bubble-media" ~if="attachmentMedia.length">
                        <div ~for="attachmentMedia" style="display: contents;">
                            <img ~if="$for.item.isImage" class="att-img" loading="lazy" :src="$for.item.url" :alt="$for.item.name" @tap.stop="openAttachment($for.item, $event)" @contextmenu.prevent.stop="openAttachmentMenu($for.item, $event)">
                            <video ~if="$for.item.isVideo" class="att-video" controls preload="metadata" :src="$for.item.url" @contextmenu.prevent.stop="openAttachmentMenu($for.item, $event)"></video>
                            <audio ~if="$for.item.isAudio" class="att-audio" controls preload="metadata" :src="$for.item.url" @contextmenu.prevent.stop="openAttachmentMenu($for.item, $event)"></audio>
                        </div>
                    </div>
                    <!-- файлы в пузыре — компактные чипы item-node; скачать/меню — по ПКМ (openAttachmentMenu) -->
                    <div class="bubble-files" ~if="attachmentFiles.length">
                        <item-node class="att-node" ~for="attachmentFiles" :$item="$for.item.item" :label="$for.item.name" :icon="$for.item.icon" @tap.stop="openAttachment($for.item, $event)" @contextmenu.prevent.stop="openAttachmentMenu($for.item, $event)"></item-node>
                    </div>
                </div>
                <div class="bubble-body-line" ~if="logContent">
                    <oda-markdown-viewer ~if="isAgentSender" class="bubble-md" vertical :value="agentMarkdown" @md-link="_onAgentMdLink($event)"></oda-markdown-viewer>
                    <div ~if="!isAgentSender" class="bubble-text">{{logContent}}</div>
                </div>
                <div class="approval-box" ~if="log?.chatMessage?.kind === 'approval'" horizontal style="align-items: center; gap: 8px; padding: 4px 0 2px;">
                    <span ~if="approvalStatus === 'approved'" style="font-size: 12px; font-weight: 700; color: var(--success-color);">✓ Утверждено</span>
                    <span ~if="approvalStatus === 'rejected'" style="font-size: 12px; font-weight: 700; color: var(--error-color);">✕ Отклонено</span>
                    <oda-button ~if="approvalStatus === 'pending'" icon="icons:check" info-invert label="Утвердить" @down.stop @tap.stop="_resolveChatApproval('approve')" style="border-radius: 6px; padding: 3px 10px; scale: 1;"></oda-button>
                    <oda-button ~if="approvalStatus === 'pending'" icon="icons:close" label="Отклонить" @down.stop @tap.stop="_resolveChatApproval('reject')" style="border-radius: 6px; padding: 3px 10px; scale: 1;"></oda-button>
                </div>
                <!-- Эскалация/предложение (meta.escalation): решение босса Принять/Отклонить; черновик — без кнопок -->
                <div class="approval-box" ~if="escalationBoxVisible" horizontal style="align-items: center; gap: 8px; padding: 4px 0 2px; flex-wrap: wrap;">
                    <span ~if="escalationStatusLabel" :style="{ fontSize: '12px', fontWeight: 700, color: escalationStatusGood ? 'var(--success-color)' : 'var(--error-color)' }" :title="escalationOverride?.reason || ''">{{escalationStatusLabel}}</span>
                    <span ~if="escalationAdvisorText" style="font-size: 12px; color: var(--muted-color);">Advisor: {{escalationAdvisorText}}</span>
                    <span ~if="escalationRejectPending" style="font-size: 12px; color: var(--muted-color);">Причина отклонения — в панели ввода ниже</span>
                    <oda-button ~if="escalationDecidable" icon="icons:check" info-invert label="Принять" :disabled="escalationBusy" @down.stop @tap.stop="_decideEscalation('accept')" style="border-radius: 6px; padding: 3px 10px; scale: 1;"></oda-button>
                    <oda-button ~if="escalationDecidable" icon="icons:close" label="Отклонить" :disabled="escalationBusy" @down.stop @tap.stop="_askEscalationReject()" style="border-radius: 6px; padding: 3px 10px; scale: 1;"></oda-button>
                </div>
                <div class="send-err-box" ~if="sendError">
                    <span>Не отправлено</span>
                    <button type="button" class="send-err-btn" @tap.stop="_retryFailedSend($event)">Повторить</button>
                    <button type="button" class="send-err-btn" @tap.stop="_dismissFailedSend($event)">Убрать</button>
                </div>
                <div class="bubble-meta" ~if="shortTime || isSender">
                    <span class="edited-tag" ~if="isEdited">изм.</span>
                    <span class="msg-time" ~if="shortTime">{{shortTime}}</span>
                    <span ~if="isSender && sendError" class="ticks" style="color: var(--error-color);" :title="sendError">!</span>
                    <span ~if="isSender && !sendError && isPending" class="ticks" title="Отправляется…">
                        <oda-icon icon="icons:schedule" :icon-size="12"></oda-icon>
                    </span>
                    <span ~if="isSender && !sendError && !isPending && isReadByPeer" class="ticks read" title="Прочитано">
                        <svg width="16" height="11" viewBox="0 0 16 11" fill="none" aria-hidden="true"><path d="M1 5.5L4.2 8.7L10.5 2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M5.5 8.7L14.5 2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
                    </span>
                    <span ~if="isSender && !sendError && !isPending && !isReadByPeer && cmId > 0" class="ticks sent" title="Отправлено">
                        <svg width="12" height="11" viewBox="0 0 12 11" fill="none" aria-hidden="true"><path d="M1 5.5L4.2 8.7L10.5 2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
                    </span>
                </div>
            </div>
            <div class="hover-actions" ~if="!isSender && !isPending && !sendError">
                <button type="button" class="hover-btn" title="Ответить" @down.stop @tap.stop="_replyAction($event)">
                    <oda-icon icon="icons:reply" :icon-size="15"></oda-icon>
                </button>
                <button type="button" class="hover-btn" title="Действия" @down.stop @tap.stop="openMessageMenu($event)">
                    <oda-icon icon="icons:more-vert" :icon-size="15"></oda-icon>
                </button>
            </div>
        </div>

        <!-- Режим карточки (задачи .task, звонки, операции, missingTargetPath, compact, history, expanded) -->
        <div class="avatar-slot" ~if="!isBubble && !compact && !expanded && isTask">
            <item-icon class="sender" icon-size="28" icon="bootstrap:robot" :title="agentSenderTitle" default="bootstrap:robot"></item-icon>
        </div>
        <div class="card" ~if="!isBubble" ~class="{ 'task-card': isTask && !compact && !expanded, 'wide-card': previewWide && !isTask && !compact && !expanded }" shadow :flex="expanded || compact" vertical ~style="cardLayoutStyle" @tap="onCardTap($event)" @collapsible-collapse="onCollapsibleCollapse($event)">
            <div class="title" ~class="{ 'task-title': (isTask || (!isCall && !isOperationLog && Boolean($file))) && !compact && !expanded }" no-flex light horizontal ~if="!(expanded && bodyHeader)" style="justify-content: space-between; align-items: center;" @tap="_onTitleTap($event)">
                <item-node :icon-size :$item="activeCardFile" :label="fileLabel" :hide-icon="!!missingTargetPath" hide-history-time>
                    <span class="file-time" ~if="history && !compact && fileTime">{{fileTime}}</span>
                </item-node>
                <div class="card-actions" no-flex>
                    <oda-button ~if="isTask && !compact && !expanded && !missingTargetPath" class="pin-btn" :pinned="isTaskPinned" :icon="isTaskPinned ? 'carbon:pin-filled' : 'carbon:pin'" :icon-size="16" :title="isTaskPinned ? 'Открепить задачу' : 'Закрепить задачу'" @down.stop @tap.stop="toggleTaskPin($event)"></oda-button>
                    <oda-button ~if="!compact && !isOperationLog && !missingTargetPath && (hasPreview || _expandedFile)" :icon-size :icon="expanderIcon" :error="expanded" @down.stop @tap.stop="expanded = !expanded"></oda-button>
                </div>
            </div>
            <div class="preview missing-file-box" ~if="!expanded && missingTargetPath" horizontal style="align-items: center; justify-content: space-between; gap: 12px; padding: 8px 12px;">
                <div horizontal style="align-items: center; gap: 8px; min-width: 0; color: var(--error-color);">
                    <oda-icon icon="icons:warning" :icon-size="18" style="flex-shrink: 0;"></oda-icon>
                    <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" :title="missingTargetPath">
                        Такого файла нет: <b>{{missingTargetLabel}}</b>
                    </span>
                </div>
                <oda-button ~if="isAdminRole" class="delete-log-btn" error-invert icon="icons:delete" :icon-size="16" label="Удалить лог" title="Удалить запись лога об отсутствующем файле" @down.stop @tap.stop="deleteMissingLog($event)" style="border-radius: 6px; padding: 3px 10px; scale: 1; flex-shrink: 0;"></oda-button>
            </div>
            <work-collapsible class="preview-collapsible" ~if="!compact && !expanded && !missingTargetPath && hasPreview && $file" :disabled="!chatCollapsible" :max-height="120">
                <div class="preview" ~is="previewTag" flex :$item="$file" :log="log" :log-content="logContent" style="user-select: text;" @expand-card.stop="expanded = true"></div>
            </work-collapsible>
            <div class="preview" ~if="!compact && !expanded && !missingTargetPath && !$file && !hasTargetFilePath && logContent" flex style="padding: 6px 12px; user-select: text;">
                <oda-markdown-viewer ~if="isAgentSender" class="bubble-md" vertical :value="agentMarkdown" @md-link="_onAgentMdLink($event)"></oda-markdown-viewer>
                <div ~if="!isAgentSender" style="white-space: pre-wrap;">{{logContent}}</div>
            </div>
            <div class="approval-box" ~if="!compact && !expanded && log?.chatMessage?.kind === 'approval'" horizontal style="align-items: center; gap: 8px; padding: 4px 12px 8px;">
                <span ~if="approvalStatus === 'approved'" style="font-size: 12px; font-weight: 700; color: var(--success-color);">✓ Утверждено</span>
                <span ~if="approvalStatus === 'rejected'" style="font-size: 12px; font-weight: 700; color: var(--error-color);">✕ Отклонено</span>
                <oda-button ~if="approvalStatus === 'pending'" icon="icons:check" info-invert label="Утвердить" @down.stop @tap.stop="_resolveChatApproval('approve')" style="border-radius: 6px; padding: 3px 10px; scale: 1;"></oda-button>
                <oda-button ~if="approvalStatus === 'pending'" icon="icons:close" label="Отклонить" @down.stop @tap.stop="_resolveChatApproval('reject')" style="border-radius: 6px; padding: 3px 10px; scale: 1;"></oda-button>
            </div>
            <div class="approval-box" ~if="!compact && !expanded && escalationBoxVisible" horizontal style="align-items: center; gap: 8px; padding: 4px 12px 8px; flex-wrap: wrap;">
                <span ~if="escalationStatusLabel" :style="{ fontSize: '12px', fontWeight: 700, color: escalationStatusGood ? 'var(--success-color)' : 'var(--error-color)' }" :title="escalationOverride?.reason || ''">{{escalationStatusLabel}}</span>
                <span ~if="escalationAdvisorText" style="font-size: 12px; color: var(--muted-color);">Advisor: {{escalationAdvisorText}}</span>
                <span ~if="escalationRejectPending" style="font-size: 12px; color: var(--muted-color);">Причина отклонения — в панели ввода ниже</span>
                <oda-button ~if="escalationDecidable" icon="icons:check" info-invert label="Принять" :disabled="escalationBusy" @down.stop @tap.stop="_decideEscalation('accept')" style="border-radius: 6px; padding: 3px 10px; scale: 1;"></oda-button>
                <oda-button ~if="escalationDecidable" icon="icons:close" label="Отклонить" :disabled="escalationBusy" @down.stop @tap.stop="_askEscalationReject()" style="border-radius: 6px; padding: 3px 10px; scale: 1;"></oda-button>
            </div>
            <div header class="include-files" ~if="!expanded && !missingTargetPath && includeFiles?.length">
                <item-node class="att-node" ~for="includeFiles" :$item="$for.item" @tap.stop="openIncludeFile($for.item, $event)" @contextmenu.prevent.stop="openIncludeFileMenu($for.item, $event)"></item-node>
            </div>
            <div class="body" flex vertical ~if="expanded && !missingTargetPath">
                <div ~is="formTag" flex modal :$item="activeCardFile" @own-header="bodyHeader = true" @close-view="expanded = false"></div>
            </div>
            <div class="card-meta" ~if="!compact && !expanded && !history && shortTime">
                <span class="msg-time">{{shortTime}}</span>
            </div>
        </div>
    `,
    isDm: false,
    _menuOpen: false,
    groupFirst: true,
    groupLast: true,
    peerLastReadId: 0,
    _expandedFile: null,
    get activeCardFile() {
        return this._expandedFile || this.$file;
    },
    get isCall() {
        const ext = String(this.ext || this.log?.ext || this.$file?.ext || '').toLowerCase();
        return ext === 'call';
    },
    get isBubble() {
        if (this.compact || this.expanded || this.history || this.isTask || this.isCall || this.isOperationLog || this.missingTargetPath || this.chatPreviewActive)
            return false;
        if (this.singleFileAttachment)
            return false;
        return true;
    },
    /** Одиночное вложение без текста — показывается карточкой файла, а не пузырём. */
    get singleFileAttachment() {
        if (String(this.logContent || '').trim())
            return null;
        if (this.log?.chatMessage?.kind === 'approval')
            return null;
        const list = this.attachmentItems;
        return list.length === 1 ? list[0] : null;
    },
    get cmId() {
        return Number(this.log?.chatMessage?.id) || 0;
    },
    get isPending() {
        return Boolean(this.log?.chatMessage?.meta?.pending);
    },
    get sendError() {
        return String(this.log?.chatMessage?.meta?.sendError || '');
    },
    get isEdited() {
        return Boolean(this.log?.chatMessage?.meta?.editedAt);
    },
    get hasLinkedTask() {
        const cm = this.log?.chatMessage;
        return Boolean(cm?.taskPath || cm?.meta?.taskPath);
    },
    get isReadByPeer() {
        if (this.hasLinkedTask)
            return true;
        return Boolean(this.cmId > 0 && Number(this.peerLastReadId) >= this.cmId);
    },
    get authorColor() {
        return authorColorFor(this.senderId || this.log?.sender || 'user');
    },
    get senderDisplayName() {
        if (this.isAgentSender)
            return this.agentSenderTitle;
        const resolved = this._resolvedSenderObj;
        if (resolved)
            return resolved.DATA?.label || resolved.label || resolved.id || this.senderId || '';
        return this.log?.chatMessage?.senderLabel || this.senderId || this.log?.sender || '';
    },
    flashHighlight() {
        const b = this.$?.('.bubble') || this.$?.('.card');
        if (!b) return;
        b.style.transition = 'box-shadow .25s ease';
        b.style.boxShadow = '0 0 0 3px var(--accent-color)';
        setTimeout(() => {
            if (b) b.style.boxShadow = '';
        }, 1400);
    },
    get replyInfo() {
        const rp = this.log?.chatMessage?.meta?.replyPreview;
        if (!rp || (!rp.id && !rp.content))
            return null;
        const preview = String(rp.content || '').trim() || (rp.attachmentsCount ? `Вложение (${rp.attachmentsCount})` : 'Сообщение');
        let senderLabel = rp.senderLabel || '';
        if (!senderLabel && rp.sender) {
            if (rp.sender === '$twin')
                senderLabel = 'Цифровой двойник';
            else if (rp.sender === WORK.uid)
                senderLabel = WORK.USER?.DATA?.label || WORK.USER?.label || WORK.uid;
            else
                senderLabel = rp.sender;
        }
        return { ...rp, senderLabel, preview };
    },
    get shortTime() {
        const fmt = (ms) => {
            if (!Number.isFinite(ms) || ms <= 0)
                return '';
            const d = new Date(ms);
            if (isNaN(d))
                return '';
            return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        };
        const direct = +(this.log?.time || this.log?.chatMessage?.created || 0);
        if (direct > 0)
            return fmt(direct);
        if (this.compact || this.expanded || this.history)
            return '';
        return Promise.resolve(this.itemBody).then(body => {
            const bms = +(body?.time || body?.created || this.log?.time || 0);
            return fmt(bms);
        });
    },
    get attachmentItems() {
        const list = [];
        const seen = new Set();
        const add = (path, name = '', att = null) => {
            const raw = String(path || '').trim();
            if (!raw || raw.endsWith('.logs') || raw.endsWith('.task') || raw.endsWith('.call'))
                return;
            const norm = raw.startsWith('/') ? raw : '/' + raw;
            if (seen.has(norm))
                return;
            seen.add(norm);
            const fname = name || norm.split('/').pop() || 'file';
            const ext = extOfPath(norm);
            const cached = this._attCache?.[norm] || null;
            const kind = attachmentMediaKind(att, cached);
            list.push({
                path: norm,
                name: cached?.DATA?.label || cached?.label || fname,
                ext,
                icon: cached?.icon || cached?.DATA?.icon || 'icons:insert-drive-file',
                mediaKind: kind,
                isImage: kind === 'image',
                isVideo: kind === 'video',
                isAudio: kind === 'audio',
                url: cached?.url || fileUrlOf(norm),
                item: cached,
            });
            if (!cached && !this._attLoading?.[norm] && typeof WORK?.get_item === 'function') {
                (this._attLoading ??= {})[norm] = true;
                WORK.get_item(norm, 'info').then(it => {
                    if (it && (it.path || it.id || it.type)) {
                        (this._attCache ??= {})[norm] = it;
                        this.invalidate?.('attachmentItems', 'attachmentMedia', 'attachmentFiles');
                        this.render?.();
                    }
                }).catch(() => {});
            }
        };
        for (const a of (this.log?.chatMessage?.attachments || [])) {
            if (a?.path) add(a.path, a.name, a);
        }
        const inc = this.log?.includes;
        if (Array.isArray(inc)) {
            for (const p of inc) add(p);
        }
        else if (typeof inc === 'string' && inc.trim()) {
            const s = inc.trim();
            let parsed = [s];
            if (s[0] === '[') {
                try { const arr = JSON.parse(s); if (Array.isArray(arr)) parsed = arr; } catch {}
            }
            else if (s.includes(',/')) parsed = s.split(',');
            for (const p of parsed) add(p);
        }
        if (this.hasTargetFilePath && this.log?.path)
            add(this.log.path);
        return list;
    },
    get attachmentMedia() {
        return this.attachmentItems.filter(it => it.isImage || it.isVideo || it.isAudio);
    },
    get attachmentFiles() {
        return this.attachmentItems.filter(it => !it.isImage && !it.isVideo && !it.isAudio);
    },
    async _ensureAttItem(att) {
        if (att?.item) return att.item;
        if (!att?.path || typeof WORK?.get_item !== 'function') return null;
        const it = await WORK.get_item(att.path, 'info').catch(() => null);
        if (it) {
            (this._attCache ??= {})[att.path] = it;
            att.item = it;
        }
        return it;
    },
    async openAttachment(att, e) {
        e?.stopPropagation?.();
        const item = await this._ensureAttItem(att);
        if (!item) {
            if (att?.url) window.open(att.url, '_blank');
            return;
        }
        await openInExplorerTab(item);
    },
    async downloadAttachment(att, e) {
        e?.stopPropagation?.();
        const item = await this._ensureAttItem(att);
        if (item && typeof item.download === 'function') {
            item.download();
            return;
        }
        if (att?.url) {
            const a = document.createElement('a');
            a.href = att.url + (att.url.includes('?') ? '&' : '?') + 'download=1';
            a.download = att.name || 'file';
            a.click();
        }
    },
    async openIncludeFile(item, e) {
        e?.stopPropagation?.();
        const it = await Promise.resolve(item).catch(() => null);
        if (it)
            await openInExplorerTab(it);
    },
    async openIncludeFileMenu(item, e) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        const it = await Promise.resolve(item).catch(() => null);
        if (!it)
            return;
        await this.openAttachmentMenu({
            path: it.path || it.short || '',
            name: it.label || it.id || '',
            url: it.url || '',
            item: it,
        }, e);
    },
    async openAttachmentMenu(att, e) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        const item = await this._ensureAttItem(att);
        const tools = [
            { label: 'Открыть', icon: 'icons:open-in-new', execute: () => this.openAttachment(att) },
            { label: 'Скачать', icon: 'icons:file-download', execute: () => this.downloadAttachment(att) },
        ];
        if (item && typeof item.execute === 'function') {
            tools.push({ label: 'Открыть в отдельной вкладке', icon: 'icons:launch', execute: () => item.execute() });
        }
        if (typeof WORK?.showMenu === 'function') {
            this._menuOpen = true;
            try {
                await WORK.showMenu({
                    ...(item ? { $item: item, mode: 'both' } : { mode: 'tools' }),
                    customTools: tools,
                }, e);
            } catch { /* отмена меню */ }
            finally {
                this._menuOpen = false;
            }
        }
    },
    _messageActionDetail() {
        return {
            message: this.log?.chatMessage || null,
            log: this.log,
            senderId: this.senderId || this.log?.sender || '',
            senderLabel: this.senderDisplayName || (this.isSender ? (WORK.USER?.DATA?.label || WORK.USER?.label || 'Вы') : 'Собеседник'),
            content: this.logContent || '',
            attachments: this.attachmentItems || [],
        };
    },
    _replyAction(e) {
        e?.stopPropagation?.();
        this.dispatchEvent(new CustomEvent('chat-reply', {
            bubbles: true,
            composed: true,
            detail: this._messageActionDetail(),
        }));
    },
    async openMessageMenu(e) {
        const sel = typeof window?.getSelection === 'function' ? String(window.getSelection() || '').trim() : '';
        if (e?.type === 'contextmenu' && sel)
            return; // при выделении текста не мешаем стандартному копированию
        e?.preventDefault?.();
        e?.stopPropagation?.();
        const cm = this.log?.chatMessage;
        const tools = [];
        if (cm?.id) {
            tools.push({
                label: 'Ответить',
                icon: 'icons:reply',
                execute: () => this._replyAction(),
            });
        }
        if (this.logContent) {
            tools.push({
                label: 'Копировать текст',
                icon: 'icons:content-copy',
                execute: async () => {
                    try {
                        await navigator.clipboard?.writeText?.(this.logContent);
                        ODA.showMessage?.('Скопировано');
                    } catch { /* ignore */ }
                },
            });
        }
        if (cm?.id && this.isSender && (!cm.kind || ['text', 'dm', 'twin'].includes(cm.kind)) && !this.isPending && !this.sendError) {
            tools.push({
                label: 'Редактировать',
                icon: 'icons:edit',
                execute: () => this.dispatchEvent(new CustomEvent('chat-edit', {
                    bubbles: true,
                    composed: true,
                    detail: this._messageActionDetail(),
                })),
            });
        }
        if (cm?.id && this.isSender) {
            tools.push({
                label: 'Удалить',
                icon: 'icons:delete',
                execute: () => this.dispatchEvent(new CustomEvent('chat-delete', {
                    bubbles: true,
                    composed: true,
                    detail: this._messageActionDetail(),
                })),
            });
        }
        if (tools.length && typeof WORK?.showMenu === 'function') {
            this._menuOpen = true;
            try {
                await WORK.showMenu({ mode: 'tools', customTools: tools }, e);
            } catch { /* отмена меню */ }
            finally {
                this._menuOpen = false;
            }
        }
    },
    scrollToReply(e) {
        e?.stopPropagation?.();
        const id = Number(this.replyInfo?.id || this.log?.chatMessage?.replyTo || 0);
        if (!id) return;
        this.dispatchEvent(new CustomEvent('chat-scroll-to-message', {
            bubbles: true,
            composed: true,
            detail: { messageId: id },
        }));
    },
    _retryFailedSend(e) {
        e?.stopPropagation?.();
        this.dispatchEvent(new CustomEvent('chat-retry-send', {
            bubbles: true,
            composed: true,
            detail: this._messageActionDetail(),
        }));
    },
    _dismissFailedSend(e) {
        e?.stopPropagation?.();
        this.dispatchEvent(new CustomEvent('chat-dismiss-send', {
            bubbles: true,
            composed: true,
            detail: this._messageActionDetail(),
        }));
    },
    get formTag() {
        return Promise.resolve(this.activeCardFile).then(async file => {
            if (!file)
                return 'item-node';
            if (!customElements.get('work-form')) {
                const formHandler = await file.get_item('/~/handlers/pages/form').catch(() => null);
                await formHandler?.importView?.('work-form');
                if (!customElements.get('work-form'))
                    await import('/$server/$folder/handlers/pages/form/$handler/class.js');
            }
            if (customElements.get('work-form')) {
                this.bodyHeader = true;
                return 'work-form';
            }
            return 'item-node';
        });
    },
    get includeFiles() {
        // карточка задачи показывает все файлы сама (превью .task: вложения + созданное агентом) — вложения записи журнала не дублируем
        if (String(this.$file?.ext || '').toLowerCase() === 'task')
            return [];
        // вложения сообщения чата уже показаны в пузыре/карточке файла
        if (this.log?.chatMessage)
            return [];
        const raw = this.log?.includes;
        let paths = raw;
        if (!Array.isArray(paths)) {
            if (typeof raw !== 'string' || !raw.trim())
                return [];
            const s = raw.trim();
            if (s[0] === '[') {
                try {
                    const parsed = JSON.parse(s);
                    paths = Array.isArray(parsed) ? parsed : [s];
                } catch {
                    paths = s.includes(',/') ? s.split(',') : [s];
                }
            } else
                paths = s.includes(',/') ? s.split(',') : [s];
        }
        if (!paths.length)
            return [];
        return Promise.all(paths.map(p => {
            p = String(p ?? '').trim();
            if (!p)
                return null;
            return WORK.get_item(p.startsWith('/') ? p : '/' + p, 'info');
        })).then(items => items.filter(Boolean));
    },
    /** Развёрнутое представление со своей шапкой (событие own-header) — своя полоса title не нужна; закрытие — close-view. */
    bodyHeader: false,
    get expanderIcon(){
        return this.expanded?'icons:close':'box:i-expand';
    },
    expanded: {
        $attr: true,
        $def: false,
        set(n) {
            try {
                this.dispatchEvent(new CustomEvent('chat-item-expanded', {
                    bubbles: true,
                    composed: true,
                    detail: { expanded: Boolean(n), card: this },
                }));
            }
            catch { /* ignore */ }
            if (n) {
                const root = this.parentElement?.parentElement?.parentElement || this.getRootNode?.()?.host;
                const allCards = root?.$$ ? root.$$('chat-item') : (this.parentElement?.querySelectorAll?.('chat-item') || []);
                for (const other of allCards) {
                    if (other && other !== this && other.expanded)
                        other.expanded = false;
                }
                return;
            }
            this._expandedFile = null;
            if (!this._rebindClosing) {
                let p = this.parentElement || this.host || this.getRootNode?.()?.host;
                while (p && p.localName !== 'chat-day')
                    p = p.parentElement || p.host || p.getRootNode?.()?.host;
                const myId = this._currentItemIdentity || '';
                if (p && p._expandedTaskKey && myId === 'task:' + p._expandedTaskKey)
                    p._expandedTaskKey = '';
            }
            this.bodyHeader = false;
            this._resetBodyCache();
        },
    },
    get isAgentSender() {
        if (this.isTask)
            return true;
        if (this.log?.sender === '$twin' || this.log?.chatMessage?.sender === '$twin')
            return true;
        if (this.log?.sender === 'WORK')
            return true;
        const act = String(this.log?.actor || '');
        if (act === 'AI' || act.startsWith('/MODELS/'))
            return true;
        if (Array.isArray(this.log?.receivers) && this.log?.receivers.length === 1 && this.log.receivers[0] === this.log?.sender && !this.log?.path)
            return true;
        return false;
    },
    get agentSenderTitle() {
        if (this.log?.sender === '$twin' || this.log?.chatMessage?.sender === '$twin') {
            const nl = this.log?.chatMessage?.nodeLabel;
            return nl ? `Цифровой двойник «${nl}»` : 'Цифровой двойник узла';
        }
        if (this.log?.sender === 'WORK')
            return 'Система WORK';
        const act = String(this.log?.actor || '');
        if (this.log?.actorLabel)
            return String(this.log.actorLabel);
        if (act.startsWith('/MODELS/'))
            return 'ИИ-агент (' + act.split('/').pop() + ')';
        return 'ИИ-агент WORK';
    },
    get approvalStatus() {
        return this.log?.chatMessage?.meta?.status || 'pending';
    },
    /** Эскалация/предложение в записи ленты (logs kind 'order' → meta.escalation): решение босса (§6 прогрева). */
    get escalation() {
        const e = this.log?.meta?.escalation || this.log?.chatMessage?.meta?.escalation;
        return e && typeof e === 'object' && e.dedupKey ? e : null;
    },
    get escalationStatus() {
        return this.escalationOverride?.status || this.escalation?.status || 'open';
    },
    /** Кнопки — только созревшее (ready) и открытое предложение; черновик (draft) — обычное сообщение без кнопок. */
    get escalationDecidable() {
        return !!this.escalation && this.escalation.maturity === 'ready' && this.escalationStatus === 'open' && !this.escalationRejectPending;
    },
    get escalationStatusLabel() {
        const s = this.escalationStatus;
        return s === 'approved' ? '✓ Принято' : s === 'rejected' ? '✕ Отклонено' : s === 'resolved' ? '✓ Решено' : '';
    },
    get escalationStatusGood() {
        return ['approved', 'resolved'].includes(this.escalationStatus);
    },
    /** Advisor-предложение в карточке: что предлагается построить/передать (узел, роль, автоматизация, навык) и куда. */
    get escalationAdvisorText() {
        const a = this.escalation?.advisor;
        if (!a || typeof a !== 'object')
            return '';
        const kind = { node: 'новый узел', role: 'новая роль', automation: 'автоматизация', skill: 'навык', process: 'процесс' }[a.type] || a.type || '';
        const title = String(a.title || a.skillId || '').trim();
        const skill = a.skillId && String(a.title || '').trim() && String(a.title || '').trim() !== a.skillId ? ' (' + a.skillId + ')' : '';
        const target = String(a.targetPath || '').trim();
        return [title + skill, kind, target ? '→ ' + target : ''].filter(Boolean).join(' · ');
    },
    get escalationBoxVisible() {
        return !!this.escalation && (this.escalationDecidable || this.escalationRejectPending || !!this.escalationStatusLabel);
    },
    /** Локальное подтверждение решения (до прихода обновлённой записи по каналу). */
    escalationOverride: null,
    escalationRejectPending: false,
    escalationBusy: false,
    /** Решение босса по эскалации: тот же канал, что у действий ленты (item.fetch → agent_escalation_decide). */
    async _decideEscalation(decision, reason = '') {
        const e = this.escalation;
        if (!e?.dedupKey || this.escalationBusy)
            return false;
        const owner = this._resolveFeedOwner();
        if (!owner?.fetch)
            return false;
        this.escalationBusy = true;
        try {
            const res = await owner.fetch('agent_escalation_decide', {}, JSON.stringify({ dedupKey: e.dedupKey, decision, reason }));
            if (res?.ok) {
                this.escalationOverride = { status: res.status || (decision === 'accept' ? 'approved' : 'rejected'), reason: String(reason || '') };
                this.escalationRejectPending = false;
                return true;
            }
            ODA.showMessage?.(res?.error || 'Не удалось сохранить решение по эскалации');
            return false;
        }
        catch (err) {
            ODA.showMessage?.('Не удалось сохранить решение: ' + (err?.message || err));
            return false;
        }
        finally {
            this.escalationBusy = false;
        }
    },
    /** Отклонение — причина обязательна: ввод в промпт-панели чата (принцип одного поля ввода), не в карточке. */
    _askEscalationReject() {
        const e = this.escalation;
        if (!e?.dedupKey || this.escalationRejectPending)
            return;
        this.escalationRejectPending = true;
        const evt = new CustomEvent('chat-escalation-reject', {
            bubbles: true,
            composed: true,
            cancelable: true,
            detail: {
                dedupKey: e.dedupKey,
                title: String(this.log?.content || '').split('\n')[0].slice(0, 160),
                submit: reason => this._decideEscalation('reject', reason),
                cancel: () => { this.escalationRejectPending = false; },
            },
        });
        this.dispatchEvent(evt);
        if (!evt.defaultPrevented) {
            // нет панели ввода (карточка вне чата) — решение без причины невозможно
            this.escalationRejectPending = false;
            ODA.showMessage?.('Отклонение с причиной доступно в чате с панелью ввода');
        }
    },
    async _resolveChatApproval(action) {
        const cm = this.log?.chatMessage;
        if (!cm?.id || !cm?.threadId)
            return;
        const owner = this._resolveFeedOwner();
        if (!owner?.fetch)
            return;
        try {
            const res = await owner.fetch('chat_action', { threadId: cm.threadId, messageId: cm.id, action });
            if (res?.meta) {
                this.log = {
                    ...this.log,
                    chatMessage: { ...cm, meta: res.meta },
                };
                this.render?.();
            }
        }
        catch (err) {
            console.warn('[chat-item] chat_action:', err);
        }
    },
    get isSender(){
        if (this.isAgentSender)
            return false;
        return this.senderId === WORK.uid;
    },
    get isTask() {
        const ext = String(this.ext || this.log?.ext || this.$file?.ext || '').toLowerCase();
        if (ext === 'task')
            return true;
        const p = String(this.log?.path || this.$item?.path || this.$item?.id || '');
        return p.endsWith('.task');
    },
    get isOperationLog() {
        const ext = String(this.log?.ext || '').toLowerCase();
        return ext === 'operation' || ext === 'object';
    },
    /**
     * Раскладка на ленте чата:
     * - исходящие от текущего пользователя (isSender && !isTask) — справа, без правого отступа;
     * - входящие от других пользователей / двойника (!isSender && !isTask) — слева, с отступом 38px справа;
     * - задачи ИИ (isTask) — топик ответа ИИ, прижатый влево с аватаром отправителя и таким же отступом 38px справа.
     */
    get cardLayoutStyle() {
        if (this.expanded || this.compact) {
            return { order: 1 };
        }
        if (this.isTask) {
            return {
                order: 1,
                marginLeft: '0px',
                marginRight: '38px',
                flex: '1 1 0%',
                minWidth: '0',
                maxWidth: 'calc(100% - 76px)',
                boxSizing: 'border-box',
            };
        }
        if (this.previewWide) {
            return {
                order: 1,
                marginLeft: '0px',
                marginRight: '38px',
                flex: '1 1 0%',
                minWidth: '0',
                maxWidth: 'calc(100% - 38px)',
                boxSizing: 'border-box',
            };
        }
        if (this.isSender) {
            if (this.isBubble) {
                return {
                    order: 1,
                    marginLeft: 'auto',
                    marginRight: '0px',
                };
            }
            return {
                order: 1,
                marginLeft: 'auto',
                marginRight: '0px',
                maxWidth: '78%',
            };
        }
        if (this.isBubble) {
            return {
                order: 1,
                marginLeft: '0px',
                marginRight: 'auto',
            };
        }
        return {
            order: 1,
            marginLeft: '0px',
            marginRight: '38px',
            maxWidth: 'calc(100% - 38px)',
        };
    },
    _liveTaskTitle: '',
    _taskPinnedOverride: null,
    get taskPathKey() {
        const raw = String(this.log?.path || this.$file?.short || this.$file?.path || this.$item?.short || this.$item?.path || '').trim();
        if (!raw) return '';
        const clean = raw.replace(/\/~\/handlers\/.*$/, '');
        return clean.startsWith('/') ? clean : '/' + clean;
    },
    get isTaskPinned() {
        if (this._taskPinnedOverride !== null)
            return Boolean(this._taskPinnedOverride);
        const key = this.taskPathKey;
        if (!key) return false;
        const set = this.$pdp?.pinnedTaskSet;
        if (set && typeof set.has === 'function')
            return set.has(key);
        return false;
    },
    async toggleTaskPin(e) {
        e?.stopPropagation?.();
        const taskPath = this.taskPathKey;
        if (!taskPath) return;
        const nextPinned = !this.isTaskPinned;
        const title = typeof this.fileLabel === 'string' ? this.fileLabel : (await Promise.resolve(this.fileLabel).catch(() => '')) || '';
        this._taskPinnedOverride = nextPinned;
        this.invalidate?.('isTaskPinned');
        const owner = this._resolveFeedOwner?.();
        try {
            if (owner?.fetch) {
                await owner.fetch('chat_task_pin', {}, JSON.stringify({ taskPath, pinned: nextPinned, title }));
            }
            this.dispatchEvent(new CustomEvent('chat-task-pin', {
                bubbles: true,
                composed: true,
                detail: { taskPath, pinned: nextPinned, title },
            }));
        }
        catch (err) {
            this._taskPinnedOverride = null;
            this.invalidate?.('isTaskPinned');
            console.warn('[chat-item] chat_task_pin:', err);
        }
    },
    async _onTitleTap(e) {
        if (this.compact || this.missingTargetPath || this.isOperationLog)
            return;
        if (e?.target?.closest?.('oda-button, button'))
            return;
        if (this.isTask) {
            e?.stopPropagation?.();
            let taskFile = await Promise.resolve(this.activeCardFile || this.$file).catch(() => null);
            if (!taskFile)
                taskFile = this.$item;
            if (taskFile)
                await openInExplorerTab(taskFile);
            return;
        }
        if (this.expanded)
            return;
        const file = await Promise.resolve(this.$file).catch(() => null);
        if (file && isWorkFileItem(file)) {
            e?.stopPropagation?.();
            await openInExplorerTab(file);
        }
    },
    async onCardTap(e) {
        if (e?.target?.closest?.('oda-button, button, a, input, textarea'))
            return;
        if (this.compact && !this.missingTargetPath) {
            e?.stopPropagation?.();
            const file = await Promise.resolve(this.$file || this.$item).catch(() => null);
            if (file)
                await openInExplorerTab(file);
            return;
        }
        if (!this.isOperationLog || !this.log)
            return;
        e?.stopPropagation?.();
        const rawPath = String(this.log.path || '');
        const classPath = this.log.classPath || rawPath.split('/').slice(0, -1).join('/');
        const objectId = this.log.objectId || rawPath.split('/').pop();
        if (!classPath || !objectId)
            return;
        const clsItem = await WORK.get_item(classPath).catch(() => null);
        if (!clsItem)
            return;
        const wf = document.querySelector?.('pages-form')?.$?.('work-form') || this.domHost?.domHost;
        if (wf && typeof wf.openInForm === 'function')
            await wf.openInForm(clsItem, { view: 'objects/object', id: objectId });
        else if (typeof window.top?.execute === 'function')
            window.top.execute(clsItem, { view: 'objects/object', id: objectId });
    },
    colorMode: {
        $def: 'light',
        set(n) {
            const targets = [this.$('.card'), this.$('.body')].filter(Boolean);
            if (this._color) {
                for (const el of targets)
                    el.removeAttribute(this._color);
            }
            this._color = n || '';
            if (this._color) {
                for (const el of targets)
                    el.setAttribute(this._color, '');
            }
        }
    },
    attached() {
        this.async(() => {
            this.colorMode = this._color || 'light';
        });
        this._watchLog();
        this._revealIfReady();
        const wGlobal = globalThis.WORK;
        if (!this._onChatEvents && wGlobal) {
            wGlobal.chatEvents ??= new EventTarget();
            this._onChatEvents = (ev) => {
                const d = ev?.detail || {};
                const myPath = this.taskPathKey;
                if (!myPath) return;
                if (ev.type === 'task.title' && d.title) {
                    const p = String(d.path || '').trim();
                    if (p && (p === myPath || myPath.endsWith('/' + p.split('/').pop()) && p.split('/').pop() === myPath.split('/').pop())) {
                        const clean = cleanTaskCardTitle(d.title);
                        if (clean && !isFillerTaskCardTitle(clean)) {
                            this._liveTaskTitle = clean;
                            this.invalidate?.('fileLabel');
                            this.render?.();
                        }
                    }
                }
                else if (ev.type === 'chat:task_pins' && d.taskPath) {
                    const tp = String(d.taskPath).trim();
                    if (tp === myPath || tp.split('/').pop() === myPath.split('/').pop()) {
                        this._taskPinnedOverride = Boolean(d.pinned);
                        this.invalidate?.('isTaskPinned');
                    }
                }
            };
            wGlobal.chatEvents.addEventListener('task.title', this._onChatEvents);
            wGlobal.chatEvents.addEventListener('chat:task_pins', this._onChatEvents);
        }
    },
    history: {
        $attr: true,
        $def: false,
        set(n) {
            if (n)
                this.applyHistoryFile();
        }
    },
    compact: {
        $attr: true,
        $def: false,
    },
    visible:{
        $def: false,
        $attr: true,
    },
    previewIsReady: false,
    senderIsReady: false,
    _senderFromRef(ref) {
        if (!ref) return '';
        const path = ref.path;
        if (path) {
            const parsed = CORE.$file.parseHistoryEntryPath(path);
            if (parsed?.userId) return parsed.userId;
        }
        const id = ref.id || (path ? String(path).split('/').pop() : '') || '';
        const extDot = id.lastIndexOf('.');
        const name = extDot > 0 ? id.slice(0, extDot) : id;
        const nameParts = name.split('.');
        if (nameParts.length > 1 && /^\d+$/.test(nameParts[0]))
            return nameParts.slice(1).join('.');
        return '';
    },
    _applySenderFromRef(ref) {
        const uid = this._senderFromRef(ref);
        if (uid)
            this.senderId = uid;
        else if (!ref)
            this._markSenderReady();
    },
    _markSenderReady() {
        this.senderIsReady = true;
        this._revealIfReady();
    },
    _revealIfReady() {
        if (this.senderIsReady)
            this.visible = true;
    },
    previewTag: 'item-node',
    hasPreview: false,
    chatPreviewActive: false,
    chatCollapsible: false,
    previewWide: false,
    missingTargetPath: '',
    get hasTargetFilePath() {
        const p = String(this.log?.path || '').trim();
        const ext = String(this.log?.ext || '').toLowerCase();
        return Boolean(p && !p.endsWith('.logs') && ext !== 'operation' && ext !== 'object');
    },
    get missingTargetLabel() {
        const p = String(this.missingTargetPath || '').trim();
        if (!p)
            return '';
        return p.split('/').filter(Boolean).pop() || p;
    },
    _resolveFeedOwner() {
        let p = this.parentElement || this.host || this.getRootNode?.()?.host;
        while (p) {
            const candidate = p.$item;
            if (candidate && candidate !== this.$item && typeof candidate.fetch === 'function')
                return candidate;
            p = p.parentElement || p.host || p.getRootNode?.()?.host;
        }
        const wf = typeof document !== 'undefined' ? document.querySelector?.('pages-form')?.$?.('work-form') : null;
        if (wf?.currentItem && typeof wf.currentItem.fetch === 'function')
            return wf.currentItem;
        if (typeof window !== 'undefined' && window.$context && typeof window.$context.fetch === 'function')
            return window.$context;
        return globalThis.WORK;
    },
    get isAdminRole() {
        if (globalThis.WORK?.DEV_MODE)
            return true;
        const owner = this._resolveFeedOwner();
        if (owner?.type === '$user')
            return true;
        if (this.log?.sender && globalThis.WORK?.uid && this.log.sender === globalThis.WORK.uid)
            return true;
        const pdpRole = owner?.role;
        if (pdpRole)
            return pdpRole === 'BOSS';
        const wf = typeof document !== 'undefined' ? document.querySelector?.('pages-form')?.$?.('work-form') : null;
        if (wf?.activeRole)
            return wf.activeRole === 'BOSS';
        return true;
    },
    async deleteMissingLog(e) {
        e?.stopPropagation?.();
        e?.preventDefault?.();
        const owner = this._resolveFeedOwner();
        if (!owner || typeof owner.fetch !== 'function')
            return;
        const payload = {
            stubPath: this.log?.logsFilePath || this.$item?.path || '',
            path: this.missingTargetPath || this.log?.path || '',
            time: this.log?.time || 0,
            sender: this.log?.sender || '',
        };
        try {
            await owner.fetch('delete_log_entry', { ...payload, role: 'BOSS' });
            let p = this.parentElement || this.host || this.getRootNode?.()?.host;
            while (p && p.localName !== 'chat-day')
                p = p.parentElement || p.host || p.getRootNode?.()?.host;
            this.style.display = 'none';
            if (p && Array.isArray(p.logItems)) {
                const curId = this.$item?.id;
                const targetPath = this.missingTargetPath || this.log?.path || '';
                if (curId && p._wrappedById instanceof Map)
                    p._wrappedById.delete(curId);
                p.logItems = p.logItems.filter(it => {
                    if (it === this.$item)
                        return false;
                    if (curId && it?.id === curId)
                        return false;
                    if (targetPath && (it?.path === targetPath || it?.logRow?.path === targetPath))
                        return false;
                    return true;
                });
                p.invalidate?.('logs');
                p.render?.();
            }
            this.remove?.();
        }
        catch (err) {
            console.warn('[chat-item] delete_log_entry:', err);
        }
    },
    _bodyCacheKeys: ['itemBody', 'fileLabel', 'fileTime', 'shortTime', 'sender', 'senderDisplayName', 'log', 'logContent', 'agentMarkdown', 'isAgentSender', 'previewWide', 'chatPreviewActive', 'chatCollapsible', 'hideAvatar', 'attachmentItems', 'attachmentMedia', 'attachmentFiles', 'replyInfo', 'isBubble', 'hasLinkedTask', 'isReadByPeer'],
    _resetBodyCache() {
        this.invalidate(...this._bodyCacheKeys);
    },
    log: null,
    get logContent() {
        const raw = String(this.log?.content ?? '');
        if (!/secret:[a-z0-9._-]+#[a-z0-9_-]+/i.test(raw))
            return raw;
        const labels = { password: 'Пароль', token: 'Токен', api_key: 'API-' + 'ключ', client_secret: 'Секрет клиента', access_token: 'Токен доступа', secret: 'Секрет', private_key: 'Ключ', cookie: 'Cookie', passphrase: 'Парольная фраза' };
        return raw.replace(/secret:[a-z0-9._-]+#([a-z0-9_-]+)/gi, (_m, field) => '🔒 ' + (labels[String(field).toLowerCase()] || 'Секрет') + ' скрыт в #system');
    },
    get agentMarkdown() {
        return this.isAgentSender ? linkifyWork(this.logContent) : '';
    },
    async _onAgentMdLink(e) {
        const { href, ctrl } = e?.detail || {};
        const target = !ctrl && parseWorkLinkHref(href);
        if (!target)
            return;
        const { path, nav } = target;
        e.preventDefault();
        const m = path.match(/^(.*)\/\.([^/]+)\/history\/[^/]+\/[^/]+$/);
        const targetPath = m ? m[1] + '/' + m[2] : path;
        let item = await WORK.get_item(targetPath).catch(() => null);
        if (Array.isArray(item))
            item = item.at(-1) || null;
        if (!item && targetPath !== path) {
            item = await WORK.get_item(path).catch(() => null);
            if (Array.isArray(item))
                item = item.at(-1) || null;
        }
        if (!item)
            return;
        if (isWorkFileItem(item)) {
            await openInExplorerTab(item, nav || undefined);
            return;
        }
        const exec = window.top?.execute || window.execute;
        if (typeof exec === 'function')
            exec(item, nav || undefined);
    },
    get fileTime() {
        if (this.compact)
            return '';
        return Promise.resolve(this.itemBody).then(body => {
            const ms = +(body?.time || this.log?.time);
            if (!Number.isFinite(ms) || ms <= 0)
                return '';
            const d = new Date(ms);
            if (isNaN(d))
                return '';
            const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            const dd = String(d.getDate()).padStart(2, '0');
            const mm = String(d.getMonth() + 1).padStart(2, '0');
            return dd + '.' + mm + ' ' + time;
        });
    },
    get ext() {
        if (this._includeFile?.ext)
            return this._includeFile.ext;
        const path = this.log?.path || this._includeFile?.path || '';
        const id = String(path).split('/').pop() || '';
        const idx = id.lastIndexOf('.');
        return idx > -1 ? id.slice(idx + 1) : '';
    },
    async buildHistoryBody($file) {
        $file = await Promise.resolve($file);
        if (!$file?.path)
            return null;
        const parsed = CORE.$file.parseHistoryEntryPath($file.path) || {};
        return {
            path: $file.path,
            time: +parsed.timestamp || 0,
            sender: parsed.userId || '',
            type: '$file',
            ext: this.ext,
        };
    },
    isHistoryFile($file = this._includeFile) {
        return !!$file?.path?.includes('/history/');
    },
    async applyHistoryFile() {
        if (!this.history || !this._includeFile)
            return null;
        const body = await this.buildHistoryBody(this._includeFile);
        if (!body)
            return null;
        this._historyBody = body;
        if (body.sender)
            this.senderId = body.sender;
        else
            this._markSenderReady();
        this.log = body;
        this.previewIsReady = true;
        this.render();
        return body;
    },
    get itemBody() {
        if (this.log?.time)
            return Promise.resolve(this.log);
        if (this.history && this._includeFile) {
            if (this._historyBody)
                return Promise.resolve(this._historyBody);
            return this.applyHistoryFile().catch(e => {
                console.warn('[chat-item] history', e);
                return null;
            });
        }
        return Promise.resolve(this.$item).then(item => {
            if (!item)
                return null;
            if (typeof item.load !== 'function')
                return null;
            return item.load().then(raw => {
                const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
                if (!data.path && item.path && item.ext !== 'logs')
                    data.path = item.path;
                // сам .task-файл (карточка принята в ленту напрямую): время — из имени файла <мс>.<uid>.task, created или mtime
                if (!data.time && item.ext === 'task') {
                    const ts = parseInt(String(item.id || '').split('.')[0], 10);
                    if (ts > 0)
                        data.time = ts;
                    else if (data.created > 0)
                        data.time = +data.created;
                }
                if (data.sender && !this.senderIsReady)
                    this.senderId = data.sender;
                else if (!this.senderIsReady)
                    this._markSenderReady();
                this.previewIsReady = true;
                this.log = data;
                this.render();
                return data;
            }).catch(e => {
                console.warn('[chat-item] load', e);
                return null;
            });
        });
    },
    get fileLabel() {
        if (this._expandedFile?.path)
            return this._labelForItem(this._expandedFile.path, this._expandedFile);
        if (this._liveTaskTitle && this.isTask)
            return this._liveTaskTitle;
        if (this._includeFile?.path)
            return this._labelForItem(this._includeFile.path, this._includeFile);
        const single = this.singleFileAttachment;
        if (single)
            return single.name || String(single.path || '').split('/').pop() || '';
        return Promise.resolve(this.itemBody).then(body => this._labelForLog(body));
    },
    _labelForItem(path, file) {
        if (String(path || '').includes('/history/'))
            return CORE.historyEntryLabel(path);
        const ext = String(file?.ext || this.ext || '').toLowerCase();
        if (this.compact && !['task', 'ics', 'eml'].includes(ext))
            return file?.DATA?.label || file?.id || String(path || '').split('/').pop() || '';
        return this._nameFromDataFile(file);
    },
    async _labelForLog(body) {
        if (!body)
            return '';
        if (body.chatMessage) {
            if (body.chatMessage.kind === 'approval')
                return 'Запрос подтверждения';
            return body.chatMessage.sender === '$twin' ? (body.chatMessage.nodeLabel ? `Двойник «${body.chatMessage.nodeLabel}»` : 'Цифровой двойник') : '';
        }
        if (String(body.path || '').includes('/history/'))
            return CORE.historyEntryLabel(body.path);
        const isTaskItem = this.isTask || String(body.ext || '').toLowerCase() === 'task' || String(body.path || '').endsWith('.task');
        if (isTaskItem) {
            const liveFileTitle = await this._nameFromDataFile(await this.$file);
            if (liveFileTitle && liveFileTitle !== 'task')
                return liveFileTitle;
        }
        try {
            const raw = body.content;
            const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (isTaskItem) {
                const resolved = resolveTaskCardTitle(data, '');
                if (resolved)
                    return resolved;
            }
            if (data?.title || data?.name)
                return data.title || data.name;
        } catch { /* content не JSON точки */ }
        return (await this._nameFromDataFile(await this.$file)) || body.ext || '';
    },
    async _nameFromDataFile(file) {
        const ext = String(file?.ext || '').toLowerCase();
        if (!['task', 'ics', 'eml'].includes(ext))
            return file?.DATA?.label || file?.id || file?.ext || '';
        if (!file?.load)
            return file?.ext || '';
        try {
            const raw = await file.load();
            const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (ext === 'task') {
                const resolved = resolveTaskCardTitle(data, '');
                if (resolved)
                    return resolved;
            }
            if (data?.title || data?.name)
                return data.title || data.name;
        } catch { /* не JSON */ }
        return file.ext || '';
    },
    async loadPreview($file) {
        if (!$file) {
            this.hasPreview = !this.compact;
            this.chatPreviewActive = false;
            this.chatCollapsible = false;
            this.previewWide = false;
            this.previewIsReady = true;
            this.render();
            return;
        }
        if (this.compact) {
            this.hasPreview = false;
            this.chatPreviewActive = false;
            this.chatCollapsible = false;
            this.previewWide = false;
            this.previewTag = 'item-node';
            this.previousElementSibling?.invalidate?.('hideAvatar');
            this.previewIsReady = true;
            this.render();
            return;
        }
        let meta = null;
        try {
            meta = typeof CORE?.$file?.previewMeta === 'function'
                ? await CORE.$file.previewMeta($file)
                : {};
        }
        catch { /* нет метаданных предпросмотра */ }
        const chatPreview = Boolean(meta?.chatPreview);
        this.previewWide = chatPreview && Boolean(meta?.chatWide);
        this.chatCollapsible = chatPreview && Boolean(meta?.chatCollapsible);
        if (!chatPreview) {
            this.hasPreview = false;
            this.chatPreviewActive = false;
            this.chatCollapsible = false;
            this.previewWide = false;
            this.previewTag = 'item-node';
            this.previousElementSibling?.invalidate?.('hideAvatar');
            this.previewIsReady = true;
            this.render();
            return;
        }
        try {
            this.hasPreview = await CORE.$file.loadPreview($file);
            this.chatPreviewActive = Boolean(this.hasPreview);
            if (this.hasPreview)
                this.previewTag = typeof CORE?.$file?.previewTag === 'function'
                    ? CORE.$file.previewTag($file)
                    : ($file?.ext || 'file') + '-preview';
            else
                this.previewTag = 'item-node';
        }
        catch (e) {
            console.warn('[chat-item] loadPreview error:', e.message);
            this.hasPreview = false;
            this.chatPreviewActive = false;
            this.previewTag = 'item-node';
        }
        finally {
            // соседа DOM реактивность не видит — hideAvatar предыдущей карточки сбрасываем явно
            this.previousElementSibling?.invalidate?.('hideAvatar');
            this.previewIsReady = true;
            this.render();
        }
    },
    onCollapsibleCollapse() {
        const card = this.$('.card') || this.$('.bubble');
        if (!card)
            return;
        const rect = card.getBoundingClientRect();
        let node = card;
        let scroller = null;
        while (node && !scroller) {
            let parent = node.parentElement;
            if (!parent && node.getRootNode?.()?.host)
                parent = node.getRootNode().host;
            if (!parent)
                break;
            const style = getComputedStyle(parent);
            if (/(auto|scroll)/.test(style.overflowY) && parent.scrollHeight > parent.clientHeight + 1)
                scroller = parent;
            node = parent;
        }
        const top = scroller ? scroller.getBoundingClientRect().top : 0;
        if (rect.top < top - 1)
            card.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    },
    $file: {
        get() {
            if (this._includeFile)
                return this._includeFile;
            if (this.history || (!this.$item && !this.log?.path && !this.log?.chatMessage))
                return null;
            // Если $item уже является самим файлом .task (принят через adoptTask), используем его напрямую без ожидания itemBody
            if (this.$item && !this.$item.logRow && (this.$item.ext === 'task' || String(this.$item.id || '').endsWith('.task'))) {
                const taskFile = this.$item;
                this.missingTargetPath = '';
                return this.loadPreview(taskFile).then(() => taskFile);
            }
            return Promise.resolve(this.itemBody).then(async body => {
                if (body?.chatMessage) {
                    const att = this.singleFileAttachment;
                    if (!att)
                        return null;
                    let file = att.item;
                    if (!file && typeof WORK?.get_item === 'function') {
                        try {
                            file = await WORK.get_item(att.path, 'info');
                        }
                        catch {
                            file = null;
                        }
                        if (file) {
                            (this._attCache ??= {})[att.path] = file;
                            att.item = file;
                        }
                    }
                    if (!file || (typeof file === 'object' && !file.path && !file.id && !file.type)) {
                        this.missingTargetPath = String(att.path);
                        this.hasPreview = false;
                        this.previewIsReady = true;
                        this.render();
                        return null;
                    }
                    this.missingTargetPath = '';
                    await this.loadPreview(file);
                    return file;
                }
                if (!body?.path || String(body.path).endsWith('.logs') || body?.ext === 'operation' || body?.ext === 'object') {
                    if (body?.ext === 'operation' || body?.ext === 'object')
                        this.hasPreview = true;
                    return null;
                }
                let $file = null;
                try {
                    $file = await WORK.get_item(body.path, 'info');
                }
                catch {
                    $file = null;
                }
                if (!$file || (typeof $file === 'object' && !$file.path && !$file.id && !$file.type)) {
                    this.missingTargetPath = String(body.path);
                    this.hasPreview = false;
                    this.previewIsReady = true;
                    this.render();
                    return null;
                }
                this.missingTargetPath = '';
                if ($file && !$file.id && $file.path) {
                    $file.DATA ??= {};
                    $file.DATA.id = $file.path.split('/').pop();
                }
                await this.loadPreview($file);
                return $file;
            })
        },
        set($file) {
            const run = async (file) => {
                if (file && this._includeFile === file && (this.previewIsReady || this._loadingIncludeFile === file))
                    return;
                this._loadingIncludeFile = file;
                this._includeFile = file;
                this._historyBody = null;
                this._resetBodyCache();
                if (this[R]?.cache)
                    this[R].cache.$file = file;
                this.previewIsReady = false;
                this.senderIsReady = false;
                this._applySenderFromRef(file);
                await this.loadPreview(file);
                if (this.history) {
                    await this.applyHistoryFile();
                }
                else if (this.log?.time) {
                    this.previewIsReady = true;
                    this.render();
                }
                if (this[R]?.cache && this._includeFile === file)
                    this[R].cache.$file = file;
            };
            if ($file != null && typeof $file.then === 'function')
                $file.then(run).catch(() => {});
            else
                run($file).catch(() => {});
        }
    },
    _identityOfItem(item) {
        if (!item)
            return '';
        const targetPath = String(item.logRow?.path || item.DATA?.logRow?.path || item.path || '');
        const taskMatch = targetPath.match(/([^/\\]+\.task)$/i) || String(item.id || '').match(/([^/\\]+\.task)$/i);
        if (taskMatch)
            return 'task:' + taskMatch[1];
        const logsTask = String(item.id || '').replace(/\.logs$/i, '.task');
        if (logsTask.endsWith('.task') && (item.logRow?.ext === 'task' || item.DATA?.logRow?.ext === 'task'))
            return 'task:' + logsTask;
        return String(item.path || item.id || '');
    },
    $item: {
        $def: null,
        set(n) {
            const nextKey = n ? String(n.path || n.id || '') : '';
            const nextIdentity = this._identityOfItem(n);
            if (this._currentItemIdentity && nextIdentity !== this._currentItemIdentity && this.expanded) {
                this._rebindClosing = true;
                try {
                    this.expanded = false;
                }
                finally {
                    this._rebindClosing = false;
                }
            }
            this._currentItemIdentity = nextIdentity;
            if (nextKey && this._currentItemKey === nextKey && this.log) {
                const nextRow = n?.logRow || n?.DATA?.logRow;
                if (nextRow && typeof nextRow === 'object' && typeof nextRow.then !== 'function') {
                    this.log = { ...nextRow };
                    this.invalidate('sender', 'isAgentSender', 'isTask', 'isCall', 'fileLabel', 'fileTime', 'shortTime', 'logContent', 'attachmentItems', 'attachmentMedia', 'attachmentFiles', 'replyInfo', 'isPending', 'sendError', 'isEdited', 'hasLinkedTask', 'isReadByPeer', 'cmId', 'isBubble');
                    this.render?.();
                }
                return;
            }
            this._currentItemKey = nextKey;
            this.missingTargetPath = '';
            this._liveTaskTitle = '';
            this._taskPinnedOverride = null;
            this._attCache = null;
            this._attLoading = null;
            this._resolvedSenderObj = null;
            this._hasResolvedSender = false;
            this._resetBodyCache();
            this.previewIsReady = false;
            this.senderIsReady = false;
            this._includeFile = null;
            this.log = null;
            this._unwatchLog();
            this._applySenderFromRef(n);
            const logRow = n?.logRow || n?.DATA?.logRow;
            if (logRow && typeof logRow === 'object' && typeof logRow.then !== 'function') {
                const data = { ...logRow };
                this.log = data;
                this.invalidate('sender', 'isAgentSender', 'isTask', 'isCall', 'fileLabel', 'fileTime', 'shortTime', 'logContent', 'attachmentItems', 'attachmentMedia', 'attachmentFiles', 'replyInfo', 'isPending', 'sendError', 'isEdited', 'isReadByPeer', 'cmId', 'isBubble');
                if (data.sender && !this.senderIsReady)
                    this.senderId = data.sender;
                else if (!this.senderIsReady)
                    this._markSenderReady();
                this.previewIsReady = true;
                this.render();
                return;
            }
            if (n?.listen && n?.id?.endsWith?.('.logs')) {
                const applyLog = raw => {
                    const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
                    if (!data?.time)
                        return;
                    this.log = { ...data };
                    this.invalidate('sender', 'isAgentSender', 'isTask', 'isCall', 'fileLabel', 'fileTime', 'shortTime', 'logContent', 'attachmentItems', 'attachmentMedia', 'attachmentFiles', 'replyInfo', 'isPending', 'sendError', 'isEdited', 'hasLinkedTask', 'isReadByPeer', 'cmId', 'isBubble');
                    if (data.sender && !this.senderIsReady)
                        this.senderId = data.sender;
                    else if (!this.senderIsReady)
                        this._markSenderReady();
                    this.render();
                };
                if (typeof n.load === 'function') {
                    n.load().then(applyLog).catch(() => {});
                }
                this._watched = { item: n, fn: () => n.load().then(applyLog).catch(() => {}) };
                this._watchLog();
            }
        }
    },
    /** Подписка на изменения записи: ровно одна, снимается при смене элемента и уходе из DOM. */
    _watchLog() {
        const w = this._watched;
        if (w && !w.on) {
            w.item.listen('changed', w.fn);
            w.on = true;
        }
    },
    _unwatchLog() {
        const w = this._watched;
        if (w?.on)
            w.item.unlisten('changed', w.fn);
        this._watched = null;
    },
    detached() {
        if (this._onChatEvents && WORK?.chatEvents) {
            WORK.chatEvents.removeEventListener('task.title', this._onChatEvents);
            WORK.chatEvents.removeEventListener('chat:task_pins', this._onChatEvents);
            this._onChatEvents = null;
        }
        const w = this._watched;
        if (w?.on) {
            w.item.unlisten('changed', w.fn);
            w.on = false;
        }
        try {
            this.dispatchEvent(new CustomEvent('chat-item-expanded', {
                bubbles: true,
                composed: true,
                detail: { expanded: false, card: this },
            }));
        }
        catch { /* ignore */ }
    },
    senderId: {
        $type: String,
        set(n) {
            this.senderIsReady = true;
            this._revealIfReady();
        }
    },
    _hasResolvedSender: false,
    get hasSenderAvatar() {
        return Boolean(this.isAgentSender || this._hasResolvedSender);
    },
    get sender() {
        return Promise.resolve(this.itemBody).then(async body => {
            if (this.isAgentSender) {
                this._hasResolvedSender = false;
                if (!this.senderIsReady)
                    this._markSenderReady();
                return null;
            }
            if (!body?.sender) {
                this._hasResolvedSender = false;
                if (!this.senderIsReady)
                    this._markSenderReady();
                return null;
            }
            let users = await WORK.users;
            const found = users.find(u => u.id === body.sender) || null;
            this._resolvedSenderObj = found;
            this._hasResolvedSender = Boolean(found);
            this.senderId = body.sender;
            this.invalidate?.('hasSenderAvatar', 'senderDisplayName');
            this.render?.();
            return found;
        })
    },
    get hideAvatar() {
        return this.isTask;
    },
})
