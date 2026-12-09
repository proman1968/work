import { FOLDER_BROWSER_COMPONENT } from '/~/lib/folder-browser/folder-browser.js';

export default {
    icon: 'fontawesome:r-folder-open',
    label: 'Файлы',
    description: 'Файлы, вложенные папки и системные элементы узла.',
    roles: ['BOSS', 'USER'],
    order: 95,
    group: 'infra',
    default: false,
    component: FOLDER_BROWSER_COMPONENT,
};
