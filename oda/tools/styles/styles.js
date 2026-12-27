/**
 * Глобальные стили ODA: тема, mixins, атрибуты layout/цвета.
 * Документация и паттерны разметки — ./README.md
 */
let style = /*css*/`

:root {
    --main-color: indigo;
}
:root, [role-theme] {
    --main-color-invert: oklch(from var(--main-color) 1 .15 h);
    --header-1: oklch(from var(--main-color) 0.8 .07 h);
    --header-2: oklch(from var(--main-color) 0.4 .07 h);
    --header-background: light-dark(var(--header-1), var(--header-2));
    --header-color: light-dark(var(--header-2), var(--header-1));

    --content-1: oklch(from var(--main-color) 1 .02 h);
    --content-2: oklch(from var(--main-color) 0.2 .02 h);
    --content-background: light-dark(var(--content-1), var(--content-2));
    --content-color: light-dark(var(--content-2), var(--content-1));

    --dark-1: oklch(from var(--main-color) .6 .05 h);
    --dark-2: oklch(from var(--main-color) .8 .05 h);
    --dark-background: light-dark(var(--dark-1), var(--dark-2));
    --dark-color: light-dark(var(--dark-2), var(--dark-1));

    --light-1: oklch(from var(--main-color) .95 .05 h);
    --light-2: oklch(from var(--main-color) .5 .05 h);
    --light-background: light-dark(var(--light-1), var(--light-2));
    --light-color: light-dark(var(--light-2), var(--light-1));

    --body-1: oklch(from var(--main-color) 1 .02 h);
    --body-2: oklch(from var(--main-color) 0.2 .02 h);
    --body-background: light-dark(transparent, transparent);
    --body-color: light-dark(var(--body-2), var(--body-1));

    --section-1: oklch(from var(--main-color) .8 .02 h);
    --section-2: oklch(from var(--main-color) 0.2 .02 h);
    --section-background: light-dark(var(--section-1), var(--section-2));
    --section-color: light-dark(var(--section-2), var(--section-1));



    --layout-1: oklch(from var(--main-color) 1 .02 h);
    --layout-2: oklch(from var(--main-color) 0.2 .02 h);
    --layout-background: light-dark(var(--layout-1), var(--layout-2));
    --layout-color: light-dark(var(--layout-2), var(--layout-1));


    --info-1: oklch(from var(--main-color) 1 .02 h);
    --info-2: oklch(from var(--main-color) 0.6 .2 h);
    --info-background: light-dark(var(--info-1), var(--info-2));
    --info-color: light-dark(var(--info-2), var(--info-1));


    --accent-color: light-dark(var(--main-color), var(--main-color-invert));

    --accent-back: light-dark(var(--main-color-invert), var(--main-color));

    /* фокус — от акцента темы (раньше литерал blue) */
    --focused-color: var(--accent-color);

    --bar-background: var(--content-background);
    --stroke-color: light-dark(transparent, transparent);

    /* рамка — от цвета текста темы (раньше чёрная/белая) */
    --border-color: color-mix(in oklch, var(--content-color) 20%, transparent);

    --shadow-color: light-dark(oklch(from var(--main-color) .2 .03 h / .2), oklch(0 0 0 / .5));

    /* статусы — фиксированные тона (зелёный/красный/оранжевый), яркость по схеме */
    --success-color: light-dark(oklch(.5 .14 150), oklch(.85 .12 150));
    --success-background: light-dark(oklch(.96 .04 150), oklch(.38 .09 150));

    --error-color: light-dark(oklch(.52 .2 27), oklch(.85 .11 27));
    --error-background: light-dark(oklch(.96 .03 27), oklch(.4 .13 27));

    --warning-color: light-dark(oklch(.55 .14 65), oklch(.88 .12 80));
    --warning-background: light-dark(oklch(.96 .05 85), oklch(.42 .09 65));

    --disabled-color: color-mix(in oklch, var(--content-color) 40%, transparent);

    --selected-color: var(--content-color);
    --selected-background: color-mix(in oklch, var(--accent-color) 16%, var(--content-background));
    --selected-filter: none;
    --pointer-color: light-dark(var(--main-color), var(--main-color-invert));


}

/* Современные токены: радиусы, приглушённый текст, тонкие поверхности и рамки — всё от --main-color/ролей */
:root, [role-theme] {
    --radius-s: 8px;
    --radius-m: 12px;
    --radius-l: 20px;
    --space-s: 4px;
    --space-m: 8px;
    --space-l: 16px;
    --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace;
    --muted-color: color-mix(in oklch, var(--content-color) 58%, transparent);
    --subtle-background: color-mix(in oklch, var(--content-color) 4%, var(--content-background));
    --subtle-border: color-mix(in oklch, var(--content-color) 14%, transparent);
    --code-background: color-mix(in oklch, var(--content-color) 7%, var(--content-background));
    --accent-soft: color-mix(in oklch, var(--accent-color) 12%, var(--content-background));
    --success-soft: color-mix(in oklch, var(--success-color) 14%, var(--content-background));
    --error-soft: color-mix(in oklch, var(--error-color) 12%, var(--content-background));
    --warning-soft: color-mix(in oklch, var(--warning-color) 16%, var(--content-background));

    /* work-dot (персонаж агента): ваш голос — акцент темы, речь агента — тот же цвет, повёрнутый по кругу оттенков */
    --dot-user-color: light-dark(oklch(from var(--accent-color) .62 .2 h), oklch(from var(--accent-color) .74 .17 h));
    --dot-agent-color: light-dark(oklch(from var(--accent-color) .76 .16 calc(h + 130)), oklch(from var(--accent-color) .8 .15 calc(h + 130)));
    --dot-calm-color: light-dark(color-mix(in oklch, var(--dot-user-color) 38%, var(--content-background)), oklch(from var(--dot-user-color) .5 .09 h));
    --dot-muted-color: light-dark(color-mix(in oklch, var(--content-color) 22%, var(--content-background)), oklch(.42 .015 280));
    --dot-warn-color: light-dark(oklch(.87 .13 98), oklch(.82 .12 98));
    --dot-error-color: color-mix(in oklch, var(--error-color) 62%, white);
    --dot-ink: oklch(.26 .03 280);
    --dot-ink-calm: light-dark(oklch(.26 .03 280), oklch(.96 .02 280));
}
/* Шкалы и контролы: единые скругления, отступы, шрифт, высота полей, фокус, тени, анимация */
:root, [role-theme] {
    color-scheme: light dark;
    accent-color: var(--accent-color);
    caret-color: var(--accent-color);

    --radius-xs: 3px;
    --radius-xl: 24px;
    --radius-round: 999px;
    --space-xs: 2px;
    --space-xl: 24px;

    --font-size-xs: x-small;
    --font-size-s: small;
    --font-size-m: medium;
    --font-size-l: large;
    --line-height: 1.4;

    --control-height: 2.25em;
    --control-padding: var(--space-s) var(--space-m);
    --control-radius: 8px;
    --control-background: var(--content-background);
    --control-color: var(--content-color);
    --control-border-color: var(--subtle-border);
    --control-border-hover: color-mix(in oklch, var(--content-color) 32%, transparent);
    --control-border-focus: var(--accent-color);

    --focus-ring-width: 2px;
    --focus-ring-offset: 1px;
    --focus-ring-color: color-mix(in oklch, var(--accent-color) 70%, transparent);

    --elevation-1: 0 1px 2px var(--shadow-color);
    --elevation-2: 0 2px 6px var(--shadow-color), 0 1px 2px var(--shadow-color);
    --elevation-3: 0 12px 32px -12px var(--shadow-color), 0 2px 8px -2px var(--shadow-color);

    --duration-fast: 120ms;
    --duration: 200ms;
    --easing: cubic-bezier(.2, 0, 0, 1);

    /* Адаптивные отступы PWA (вырезы экрана / жестовая полоса iOS и Android) и единые размеры диалогов */
    --safe-top: env(safe-area-inset-top, 0px);
    --safe-right: env(safe-area-inset-right, 0px);
    --safe-bottom: env(safe-area-inset-bottom, 0px);
    --safe-left: env(safe-area-inset-left, 0px);
    --dialog-max-h: calc(100dvh - 24px - var(--safe-top) - var(--safe-bottom));
    --dialog-max-w: calc(100vw - 24px - var(--safe-left) - var(--safe-right));
}
/* Единые поверхности, слои, состояния — всё от ролей темы (без литералов в компонентах) */
:root {
    /* Градация поверхностей (слои интерфейса): карточки, панели, приподнятые элементы */
    --surface-0: var(--content-background);
    --surface-1: color-mix(in oklch, var(--content-color) 3%, var(--content-background));
    --surface-2: color-mix(in oklch, var(--content-color) 6%, var(--content-background));
    --surface-3: color-mix(in oklch, var(--content-color) 10%, var(--content-background));
    --info-soft: color-mix(in oklch, var(--info-color) 12%, var(--content-background));
    /* Z-index шкала (единые слои вместо разрозненных 1000/100/2/1) */
    --z-dropdown: 1000;
    --z-sticky: 1020;
    --z-modal: 1050;
    --z-popover: 1070;
    --z-toast: 1090;
    /* Ховер/актив — токены вместо filter:brightness (корректно в обеих темах) */
    --hover-background: color-mix(in oklch, var(--content-color) 6%, transparent);
    --active-background: color-mix(in oklch, var(--content-color) 12%, transparent);
}
:root {
    /* Единый трёхсекционный flex-каркас для диалогов и модальных окон (шапка / скролл-тело / закреплённый футер) */
    --dialog-card: {
        display: flex;
        flex-direction: column;
        max-width: var(--dialog-max-w);
        max-height: var(--dialog-max-h);
        min-height: 0;
        min-width: 0;
        box-sizing: border-box;
        background-color: var(--content-background);
        color: var(--content-color);
        border: 1px solid var(--subtle-border);
        border-radius: var(--radius-m);
        box-shadow: var(--elevation-3);
        overflow: hidden;
    };
    --dialog-head: {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--space-m);
        flex-shrink: 0;
        min-width: 0;
        box-sizing: border-box;
    };
    --dialog-body: {
        flex: 1 1 auto;
        min-height: 0;
        min-width: 0;
        overflow-y: auto;
        overflow-x: hidden;
        overscroll-behavior: contain;
        box-sizing: border-box;
    };
    --dialog-footer: {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        flex-wrap: wrap;
        gap: var(--space-m);
        flex-shrink: 0;
        min-width: 0;
        box-sizing: border-box;
    };
    --flex-shrink: {
        flex: 1 1 0%;
        min-width: 0;
        min-height: 0;
    };
    --wrap-row: {
        display: flex;
        flex-direction: row;
        flex-wrap: wrap;
        align-items: center;
        min-width: 0;
    };
    /* рамка поля ввода; состояния (:hover/:focus-within/[invalid]/[disabled]) — в oda-input */
    --control: {
        box-sizing: border-box;
        min-height: var(--control-height);
        padding: var(--control-padding);
        border: 1px solid var(--control-border-color);
        border-radius: var(--control-radius);
        background-color: var(--control-background);
        color: var(--control-color);
        font: inherit;
        transition: border-color var(--duration-fast) var(--easing), box-shadow var(--duration-fast) var(--easing);
    };
    --focus-ring: {
        outline: var(--focus-ring-width) solid var(--focus-ring-color);
        outline-offset: var(--focus-ring-offset);
    };
}
:where(:focus-visible) {
    outline: var(--focus-ring-width) solid var(--focus-ring-color);
    outline-offset: var(--focus-ring-offset);
}
@media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
        transition-duration: .01ms !important;
    }
}
:root {
    --card: {
        background-color: var(--subtle-background);
        border: 1px solid var(--subtle-border);
        border-radius: var(--radius-m);
    };
    --muted: {
        color: var(--muted-color);
        fill: var(--muted-color);
    };
    --chip: {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 1px 8px;
        border-radius: 999px;
        font-size: x-small;
        border: 1px solid var(--subtle-border);
        white-space: nowrap;
    };
}

:root{
    --font-family: Roboto, Noto, sans-serif;
    --font-150:{
        font-size: 150%;
    };
    
}
:root{
    --header: {
        background-color: var(--header-background);
        color: var(--header-color);
        fill: var(--header-color);
        border-color: var(--header-color);
    };
    --dark: {
        background-color: var(--dark-background) !important;
        color: var(--dark-color) !important;
        fill: var(--dark-color)  !important;
        border-color: var(--dark-color) !important;
    };

    --content:{
        background-color: var(--content-background);
        color: var(--content-color);
        fill: var(--content-color);
        border-color: var(--dark-color);
    };
    --light:{
        background-color: var(--light-background);
        color: var(--light-color);
        fill: var(--light-color);
        border-color: var(--light-color);
    };

    --boxed: {
        border: 1px solid darkgray;
        margin: 4px;
        padding: 4px;
    };
    --horizontal: {
        display: flex;
        flex-direction: row;
    };
    --horizontal-center:{
        @apply --horizontal;
        align-items: center;
    };
    --h:{
        @apply --horizontal;
    };
    --horizontal-end:{
        @apply --horizontal;
        justify-content: flex-end;
    };
    --bold:{
        font-weight: bold;
    };
    --between:{
        justify-content: space-between;
    };
    --flex:{
        flex: 1;
        flex-basis: auto;
    };

    --no-flex: {
        flex-grow: 0;
        flex-shrink: 0;
        flex-basis: auto;
    };
    --bar:{
        @apply --horizontal;
    };
    --center:{
        justify-content: center;
        align-self: center;
        align-content: center;
        align-items: center;
    };
    --vertical: {
        display: flex;
        flex-direction: column;
    };
    --toolbar:{
        @apply --horizontal;
        align-items: center;
    };

    --heading: {
        @apply --horizontal;
        align-items: center;
        justify-content: space-between;
        background-color: var(--content-color) !important;
        color: var(--content-background) !important;
        fill: var(--content-background) !important;
    };
    --layout: {
        background: var(--layout-background);
        color: var(--layout-color);
        fill: var(--layout-color);
    };
    --footer: {
        @apply --header;
    };
    --border-radius: 0px;
    --border: {
        border: 1px solid var(--border-color, black);
        border-radius: var(--border-radius);
    };
    --border-left: {
        border-left: 1px solid var(--border-color, black);
    };
    --border-top: {
        border-top: 1px solid var(--border-color, black);
    };
    --border-right: {
        border-right: 1px solid var(--border-color, black);
    };
    --border-bottom: {
        border-bottom: 1px solid var(--border-color, black);
    };

    --cover:{
        position: fixed;
        left: 0px;
        top: 0px;
        width: 100%;
        height: 100%;
        background-color: rgba(0,0,0,.1);
        z-index: 1000;
    };
    --user-select:{
        user-select: text !important;
    }
}
html {
    /* manipulation: прокрутка и масштаб на телефоне работают, двойной тап не зумит (было none — блокировало всё) */
    touch-action: manipulation;
    -ms-text-size-adjust: 100%;
    -webkit-text-size-adjust: 100%;
    height: 100%;
    height: 100dvh;
}
@media print {
    html, body {
        height: auto !important;
        overflow: visible !important;
    }
    :host, * {
        overflow: visible !important;
        max-height: none !important;
    }
    html, body, :host {
        height: auto !important;
    }
    .pe-no-print {
        display: none !important;
    }
    .pe-preserve-ancestor {
        display: block !important;
        margin: 0 !important;
        padding: 0 !important;
        border: none !important;
        box-shadow: none !important;
    }
    *::-webkit-scrollbar {
        width: 0px; height: 0px;
    }
    .raised, [raised] {
        border: none !important;
        box-shadow: none !important;
    }
}
input, select, textarea{
    background-color: var(--content-background);
    color: var(--content-color);
}
input::placeholder, textarea::placeholder{
    color: inherit;
    opacity: .5;
}
option, optgroup{
    background-color: var(--content-background);
    color: var(--content-color);
}
button{
    font: inherit;
    color: inherit;
}

::part(error){
    position: relative;
    overflow: visible;
    min-height: 20px;
    min-width: 20px;
}
::part(error):before{
    content: '';
    position: absolute;
    top: 0px;
    left: 0px;
    width: 0px;
    height: 0px;
    border: 4px solid transparent;
    border-left: 4px solid var(--error-color);
    border-top: 4px solid var(--error-color);
}
body{
    display: flex;
    flex: 1;
    flex-direction: column;
    font-family: var(--font-family);
    user-select: none;
    margin: 0px;
    padding: 0px;
    height: 100%;
    height: 100dvh;
    min-height: 0;
    box-sizing: border-box;
    overscroll-behavior: contain;
}
[hidden]{
    display: none !important;
}
/* ODA складывает распределённые узлы внутрь <slot> как fallback-контент:
   голый слот прозрачен для раскладки, слоты с классами (vertical/flex/…) работают как обычно */
slot {
    display: contents;
}
[direction='vertical']{
        display: flex;
        flex-direction: column;
}
[direction='horizontal']{
      display: flex;
      flex-direction: row;
}


:root {
    --shadow: {
        box-shadow: 0 12px 32px -12px var(--shadow-color), 0 2px 8px -2px var(--shadow-color);
    };

    --shadow-transition: {
        transition: box-shadow 0.28s cubic-bezier(0.4, 0, 0.2, 1);
    };

    --text-shadow: {
        text-shadow: 0 1px 1px var(--header-background, gray);
    };

    --text-shadow-black: {
        text-shadow: 0 1px 1px black;
    };
    --raised:{
        box-shadow: 0 0 3px 0  var(--shadow-color);
    };
}
body[context-menu-show] *:not(oda-context-menu){
    pointer-events: none;
}

[popover]::backdrop {
    background-color: rgb(0 0 0 / 0.5);
    pointer-events: none;
    z-index: 100;
}

:root {

    --rainbow: {
        color: white !important;
        fill: white !important;
        animation: gradient-flow 5s ease infinite;
        background: linear-gradient(90deg, red, orange, yellow, green, lime, cyan, blue, indigo, magenta, violet, red); 
        background-size: 1000% 1000%  !important;
        
    };

    --invert:{
        filter: invert(1);
    };
    --error: {
        color: var(--error-color) !important;
        border-color: var(--error-color) !important;
        fill: var(--error-color) !important;
        background-color: var(--error-background) !important;

    };
    --error-invert: {
        color: var(--error-background) !important;
        border-color: var(--error-background) !important;
        fill: var(--error-background) !important;
        background-color: var(--error-color) !important;
    };
    --error-before: {
        content: attr(error);
        position: absolute;
        top: -6px;
        left: 6px;
        pointer-events: none;
        @apply --raised;
        @apply --error;
        @apply --content;
        font-size: xx-small;
        padding: 2px 2px 2px 16px;
        z-index: 1;
        @apply --border;
        border-radius: 6px;
        min-height: 10px;
    };



    --success: {
        color: var(--success-color) !important;
        fill: var(--success-color) !important;
        border-color: var(--success-color) !important;
        background-color: var(--success-background) !important;
    };
    --success-invert: {
        background-color: var(--success-color) !important;
        fill: var(--success-background) !important;
        color: var(--success-background) !important;
        border-color: var(--success-background) !important;
    };

    --info: {
        background-color: var(--info-background) !important;
        color: var(--info-color) !important;
        fill: var(--info-color) !important;
        border-color: var(--info-color) !important;

    };
    --info-invert: {
        background-color: var(--info-color) !important;
        fill: var(--info-background) !important;
        color: var(--info-background) !important;
        border-color: var(--info-background) !important;
    };

    --warning: {
        background-color: var(--warning-background) !important;
        color: var(--warning-color)  !important;
        fill: var(--warning-color) !important;
        border-color: var(--warning-color) !important;
    };

    --warning-invert: {
        background-color: var(--warning-color) !important;
        color: var(--warning-background)  !important;
        fill: var(--warning-background) !important;
        border-color: var(--warning-background) !important;
    };
    --accent: {
        color: var(--accent-color) !important;
        fill: var(--accent-color) !important;
        border-color: var(--accent-color) !important;
        background-color: var(--accent-back) !important;
    };
    --accent-invert: {
        background-color: var(--accent-color) !important;
        fill: var(--accent-back) !important;
        color: var(--accent-back) !important;
        border-color: var(--accent-back) !important;
    };
    --drop-reciver:{
        background-color: var(--info-color) !important;

    };
    --help: {
    };
    --help-after: {
        content: attr(help);
        position: absolute;
        top: -6px;
        left: 6px;
        pointer-events: none;
        @apply --raised;
        @apply --error;
        @apply --content;
        font-size: xx-small;
        padding: 2px 2px 2px 16px;
        z-index: 1;
        @apply --border;
        border-radius: 6px;
        min-height: 10px;
    };
}

[state='error']{
              color: var(--error-color) !important;
        border-color: var(--error-color) !important;
        fill: var(--error-color) !important;
        background-color: var(--error-background) !important;
}
[state='info']{
         background-color: var(--info-background) !important;
        color: var(--info-color) !important;
        fill: var(--info-color) !important;
        border-color: var(--info-color) !important;
}

:root, [role-theme]{
    --hover: {
         filter: brightness(.96) !important;

    };
    --active: {
        filter: brightness(.9) !important;
    };
    --selected: {
        color: var(--selected-color) !important;
        fill: var(--selected-color) !important;
        filter: var(--selected-filter);
        background: var(--selected-background) !important;
    };
    --outlined: {
        outline: var(--content-color) dashed .5px;
        outline-offset: -1px;
    };
    --focused:{
        position: relative !important;
    };
    --dimmed: {
        filter: contrast(0.7);
    };
    --disabled: {
        @apply --dimmed;
        cursor: default !important;
        user-focus: none;
        user-focus-key: none;
        user-select: none;
        user-input: none;
        pointer-events: none;
    };
    --transparent: {
        opacity: 0;
        user-focus: none;
        user-focus-key: none;
        user-select: none;
        user-input: none;
        pointer-events: none;
    };
}
[hoverable]:hover{
    filter: brightness(.96) !important;
}
.focused:after, *[focused]:after{
    content: "";
    position: absolute;
    background-color: var(--focused-color);
    bottom: 0px;
    left: 0px;
    height: .1em;
    right: 0px;
    z-index: 2;
}
.focused.focused-left:after, *[focused].focused-left:after{
    bottom: 0px;
    left: 0px;
    width: 2px;
    top: 0px;
    right: unset;
    height: unset;
}
.focused.focused-right:after, *[focused].focused-right:after{
    bottom: 0px;
    top: 0px;
    width: 2px;
    right: 0px;
    left: unset;
    height: unset;
}
.focused.focused-top:after, *[focused].focused-top:after{
    left: 0px;
    top: 0px;
    right: 0px;
    bottom: unset;
}

@keyframes blinker {
    100% {
        opacity: 0;
    }
}
@-webkit-keyframes blinker {
    100% {
        opacity: 0;
    }
}

@keyframes zoom-in {
    from {transform:scale(0)}
    to {transform:scale(1)}
}
@keyframes zoom-out {
    from {transform:scale(1)}
    to {transform:scale(0)}
}

@keyframes fadeIn {
    from {
        opacity: 0;
    }
    to {
        opacity: 1;
    }
}

@-moz-keyframes fadeIn {
    from {
        opacity: 0;
    }
    to {
        opacity: 1;
    }
}

@keyframes fadeOut {
    from {
        opacity: 1;
    }
    to {
        opacity: 0;
    }
}

@-moz-keyframes fadeOut {
    from {
        opacity: 1;
    }
    to {
        opacity: 0;
    }
}

::-webkit-scrollbar {
    width: 4px;
    height: 4px;
}
::-webkit-scrollbar-thumb {
    background-color: transparent;
   -webkit-box-shadow: inset 0 0 4px var(--shadow-color);
}
::-webkit-scrollbar-thumb:hover {
    background-color: transparent;
}
::-webkit-scrollbar-track {
    background-color: transparent;
}

@keyframes gradient-flow {
    0% {
        background-position: 0% 50%;
    }
    50% {
        background-position: 100% 50%;
    }
    100% {
        background-position: 0% 50%;
    }
}

`;
globalThis.cssRules = [];
globalThis.adopted = [];

const APPLY_REG_EXP = /@apply\s*/gm;
const COMMENT_REG_EXP = /\/\*[^*/]*\*\//igm;
const VAR_REG_EXP = /^--[\w-]*\w+/;
const RULE_BODY_REG_EXP = /^\s*{\s*[^{}]*\s*}\s*$/;

function extractCSSRules (style){
    const result = []
    const adds = []
    if (typeof style === 'string'){
        let ss = new CSSStyleSheet();
        ss.replaceSync(style);
        style = ss;
    }
    for (let rule of style.cssRules) {
        if(rule.type === CSSRule.KEYFRAMES_RULE){
            // console.log(rule);
            result.push(rule.cssText);
            continue;
        }
        else if (rule?.selectorText)
            result.push(rule.selectorText+ '{');
        else{
            adds.unshift(applyStyleMixins(rule.cssText));
            continue
        }
        for (let key of rule.style || []) {
            let val = rule.style.getPropertyValue(key).toString().trim();
            const priority = rule.style.getPropertyPriority(key);
            if (priority) {
                val = `${val} !${priority}`;
            }
            if (!val) continue;
            if (!VAR_REG_EXP.test(key) || !RULE_BODY_REG_EXP.test(val)) {
                result.push(key+': '+val+';')
                continue;
            }
            val = val.replace(/^{|}$/g, '');
            val = applyStyleMixins(val);
            val = val.trim().split(';').map(i => {
                return i.trim();
            }).join(';\n\t').trim();
            cssRules[key] ??= val;
            key = key.substring(2);
            // внутренние миксины — только для @apply: их [атрибуты] конфликтовали бы со свойствами компонентов
            if (APPLY_ONLY.has(key))
                continue;
            // класс, булев attr и valued color-mode (взаимоисключающая роль)
            adds.push(`.${key}, [${key}], [color-mode="${key}"] {`)
            adds.push(`${val}`)
            adds.push(`}`)
        }
        result.push('}');
    }
    result.push(...adds);
    return result.join('\n');
}
/** Миксины только для @apply (без глобальных [attr]/.class правил): не используются атрибутами в шаблонах. */
const APPLY_ONLY = new Set(['control', 'focus-ring', 'cover', 'hover', 'shadow-transition', 'error-before', 'help-after', 'font-150', 'user-select', 'boxed', 'heading', 'text-shadow', 'text-shadow-black']);
const WARNED = new Set();
function applyStyleMixins (styleText) {
    styleText = styleText.replace(COMMENT_REG_EXP, '');
    styleText =  styleText.split(APPLY_REG_EXP);
    styleText =  styleText.map((i, n)=>{
        if (!n)
            return i;
        let v = i.match(VAR_REG_EXP)?.[0];
        if(!v)
            return i;
        const body = cssRules[v];
        if (body === undefined) {
            // неизвестный миксин: раньше в CSS вставлялось слово «undefined»
            if (!WARNED.has(v)) {
                WARNED.add(v);
                console.warn('[ODA styles] @apply ' + v + ': миксин не найден');
            }
            return i.replace(new RegExp('^' + v.replace(/[-]/g, '\\-') + '\\s*;?'), '');
        }
        return i.replace(new RegExp('^' + v.replace(/[-]/g, '\\-') + '\\s*;?'), body + ';');
    });
    styleText = styleText.join('');
    return styleText;
}
const PARSE_RULE_REG_EXP = /([a-z-]+)\s*:\s*((?:[^;]*url\(.*?\)[^;]*|[^;]*)*)\s*(?:;|$)/gi;
function cssRuleParse (rules, res, host = false) {
    for (let rule of rules) {
        switch (rule.type){
            case CSSRule.KEYFRAMES_RULE:{
                let key = rule.cssText;
                let r = res[key] = res[key] || {};
                cssRuleParse(rule.cssRules, r);
            } break;
            case CSSRule.MEDIA_RULE:{
                let key = '@media ' + rule.media.mediaText;
                let r = res[key] = res[key] || {};
                cssRuleParse(rule.cssRules, r);
            } break;
            default:{
                if (rule.cssText.includes(':host') && !host) continue;
                const ss = rule.cssText.replace(rule.selectorText, '').match(PARSE_RULE_REG_EXP);
                if (!ss) continue;
                let sel = rule.selectorText?.split(',').join(',\n');
                let r = res[sel] = res[sel] || [];
                r.add(...ss);
            } break;
        }
    }
}
style = extractCSSRules(style)
const ss = document.createElement('style');
ss.textContent = style;
ss.setAttribute('scope', 'ODA');
document.head.appendChild(ss);
import './adoptedStyleSheets.js'; // https://github.com/calebdwilliams/construct-style-sheets
if ('adoptedStyleSheets' in Document.prototype) {
    let ss = new CSSStyleSheet();
    ss.replaceSync(style);
    globalThis.adopted = [ss];
}

/**
 * Единое управление темой: режим (light/dark/system) + акцент из курируемых пресетов.
 * Режим задаёт color-scheme на <html> (light-dark() следует ему), акцент — --main-color,
 * от которого oklch-производные строят всю палитру. Выбор сохраняется в localStorage.
 * Компоненты не хардкодят цвета — только токены/миксины, поэтому тема едина во всём интерфейсе.
 */
export const THEME_ACCENTS = {
    indigo: 'indigo',
    blue: 'oklch(0.5 0.18 250)',
    emerald: 'oklch(0.55 0.15 160)',
    violet: 'oklch(0.5 0.2 300)',
    rose: 'oklch(0.55 0.2 15)',
    amber: 'oklch(0.6 0.15 75)',
    graphite: 'oklch(0.45 0.02 280)',
};
/** Брейкпоинты как единые константы (CSS @media не принимает var(); экспорт для JS и документации). */
export const BREAKPOINTS = { xs: 480, sm: 640, md: 768, lg: 1024, xl: 1280 };
const THEME_KEY = 'oda.theme';
let _themeState = { mode: 'system', accent: 'indigo' };
let _themeMql = null;

function _applyTheme() {
    const root = document.documentElement;
    const { mode, accent } = _themeState;
    root.style.colorScheme = mode === 'light' ? 'light' : mode === 'dark' ? 'dark' : 'light dark';
    root.setAttribute('data-theme', mode);
    root.style.setProperty('--main-color', THEME_ACCENTS[accent] || THEME_ACCENTS.indigo);
}
/** Установить тему: mode light/dark/system, accent — имя пресета. Сохраняет выбор. */
export function setTheme({ mode, accent } = {}) {
    if (mode === 'light' || mode === 'dark' || mode === 'system')
        _themeState.mode = mode;
    if (accent && THEME_ACCENTS[accent])
        _themeState.accent = accent;
    _applyTheme();
    try { localStorage.setItem(THEME_KEY, JSON.stringify(_themeState)); } catch { /* приватный режим */ }
    return { ..._themeState };
}
/** Текущая тема { mode, accent }. */
export function getTheme() {
    return { ..._themeState };
}
/** Применить сохранённую тему при загрузке (режим system следует prefers-color-scheme). */
export function initTheme() {
    try {
        const saved = JSON.parse(localStorage.getItem(THEME_KEY) || 'null');
        if (saved)
            _themeState = { mode: ['light', 'dark', 'system'].includes(saved.mode) ? saved.mode : 'system', accent: THEME_ACCENTS[saved.accent] ? saved.accent : 'indigo' };
    } catch { /* повреждённое значение — дефолт */ }
    _applyTheme();
    if (!_themeMql && typeof matchMedia === 'function') {
        _themeMql = matchMedia('(prefers-color-scheme: dark)');
        _themeMql.addEventListener?.('change', () => { if (_themeState.mode === 'system') _applyTheme(); });
    }
    return { ..._themeState };
}
if (typeof document !== 'undefined' && typeof localStorage !== 'undefined')
    initTheme();

export default {
    cssRules: globalThis.cssRules,
    adopted: globalThis.adopted,
    extractCSSRules,
    applyStyleMixins,
    cssRuleParse,
    THEME_ACCENTS,
    BREAKPOINTS,
    setTheme,
    getTheme,
    initTheme
};