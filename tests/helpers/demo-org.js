import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    buildBasePassportClassJs,
    scaffoldBaseOrganizationSync,
} from '../../sources/server/class/base-template.js';
import { departmentMetaNameSync } from '../../sources/server/class/scaffold.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Создать временный корень WORK в os.tmpdir() со штатными модулями/типизатором
 * и сгенерированными демо-проектами (без хранения шаблонов проектов в репозитории).
 */
export function createDemoWorkRoot(orgs = ['Маслоторг']) {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'work-demo-'));
    const linkOrCopyDir = (name) => {
        const src = path.join(REPO_ROOT, name);
        const dst = path.join(tmpRoot, name);
        if (!fs.existsSync(src))
            return;
        try {
            fs.symlinkSync(src, dst, 'junction');
        }
        catch {
            fs.cpSync(src, dst, { recursive: true });
        }
    };
    for (const dir of ['$server', 'MODULES', 'USERS', 'NODES', 'rules', 'sources', 'oda', 'docs', 'scripts']) {
        linkOrCopyDir(dir);
    }
    for (const file of ['package.json', 'AGENTS.md', 'readme.md']) {
        const src = path.join(REPO_ROOT, file);
        if (fs.existsSync(src))
            fs.copyFileSync(src, path.join(tmpRoot, file));
    }
    const projDomainSrc = path.join(REPO_ROOT, 'PROJECTS', '$domain');
    const projDomainDst = path.join(tmpRoot, 'PROJECTS', '$domain');
    if (fs.existsSync(projDomainSrc))
        fs.cpSync(projDomainSrc, projDomainDst, { recursive: true });

    const deptMeta = departmentMetaNameSync(REPO_ROOT) || '$department';
    for (const org of orgs) {
        const spec = typeof org === 'string' ? { id: org } : org;
        const orgId = spec.id;
        const targetDir = path.join(tmpRoot, 'PROJECTS', orgId);
        fs.mkdirSync(path.join(targetDir, '$project'), { recursive: true });
        let passport = buildBasePassportClassJs({
            id: orgId,
            label: spec.label || (orgId === 'Маслоторг' ? 'ООО «Маслоторг»' : orgId),
            preset: 'standard',
            bossUid: spec.bossUid || 'U1',
        });
        if (orgId === 'Маслоторг') {
            passport = passport
                .replace('"inn": "7701000000"', '"inn": "7700000001"')
                .replace('"kpp": "770101001"', '"kpp": "770001001"')
                .replace('"ogrn": "1027700000000"', '"ogrn": "1027700000001"');
        }
        fs.writeFileSync(path.join(targetDir, '$project', 'class.js'), passport, 'utf-8');
        scaffoldBaseOrganizationSync({
            targetDir,
            orgId,
            modulesRoot: path.join(REPO_ROOT, 'MODULES'),
            preset: 'standard',
        });
        for (const extra of spec.extraDepts || []) {
            const dDir = path.join(targetDir, extra, deptMeta);
            fs.mkdirSync(dDir, { recursive: true });
            fs.writeFileSync(path.join(dDir, 'class.js'), `export default { label: ${JSON.stringify(extra)} };\n`, 'utf-8');
        }
        if (orgId === 'Маслоторг') {
            const regRoot = path.join(targetDir, 'MODULES', 'Учёт и процессы', 'Register');
            const writeReg = (relPath, content) => {
                const full = path.join(regRoot, ...relPath.split('/'));
                fs.mkdirSync(path.dirname(full), { recursive: true });
                fs.writeFileSync(full, content, 'utf-8');
            };
            writeReg('CATALOGS/Номенклатура/$catalog/class.js', `export default {
    label: 'Номенклатура',
    ancestor: '/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура',
    icon: 'carbon:box',
    METADATA: {
        FIELDS: [
            { id: 'kind', label: 'Вид', type: 'enum', values: ['Масло', 'Топливо', 'Тара', 'Товар', 'Продукция', 'Материал', 'Услуга', 'Работа', 'ОС'], required: true },
            { id: 'density', label: 'Плотность (кг/л)', type: 'number' },
        ],
    },
};
`);
            writeReg('CATALOGS/Склады/$catalog/class.js', `export default {
    label: 'Склады и резервуары',
    ancestor: '/MODULES/Учёт и процессы/Register/CATALOGS/Склады',
    icon: 'carbon:store',
    METADATA: {
        FIELDS: [
            { id: 'kind', label: 'Вид', type: 'enum', values: ['Склад', 'Резервуар', 'Цистерна', 'Площадка'], required: true },
            { id: 'capacity', label: 'Ёмкость, л', type: 'number' },
            { id: 'item', label: 'Продукт', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура' },
        ],
    },
};
`);
            writeReg('CATALOGS/Транспорт/$catalog/class.js', `export default {
    label: 'Транспорт',
    ancestor: '/MODULES/Учёт и процессы/Register/CATALOGS/Транспорт',
    icon: 'carbon:delivery',
    METADATA: {
        FIELDS: [
            { id: 'kind', label: 'Вид', type: 'enum', values: ['Бензовоз', 'Фургон', 'Легковой'], required: true },
            { id: 'capacity', label: 'Грузоподъёмность, л', type: 'number' },
            { id: 'fuel', label: 'Топливо', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура' },
        ],
    },
};
`);
            writeReg('OPERATIONS/Поступление товара/$operation/class.js', `export default {
    label: 'Поступление товара',
    ancestor: '/MODULES/Учёт и процессы/Register/OPERATIONS/Поступление товара',
    icon: 'carbon:delivery-truck',
    METADATA: {
        FIELDS: [
            { id: 'supplier', label: 'Поставщик', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Поставщики', required: true },
            { id: 'contract', label: 'Договор', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Договоры' },
            { id: 'storage', label: 'Склад', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Склады', required: true },
            { id: 'doc_number', label: 'Номер документа', type: 'string' },
            { id: 'vat_sum', label: 'НДС', type: 'money' },
            {
                id: 'lines', label: 'Товары', table: true, required: true,
                FIELDS: [
                    { id: 'item', label: 'Номенклатура', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура', required: true },
                    { id: 'unit', label: 'Единица', type: 'string', required: true },
                    { id: 'qty', label: 'Количество', type: 'number', required: true },
                    { id: 'price', label: 'Цена за единицу', type: 'money', required: true },
                    { id: 'batch', label: 'Партия', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Партии' },
                    { id: 'density', label: 'Плотность, кг/л', type: 'number' },
                ],
            },
        ],
        POSTINGS: [
            {
                id: 'lines', each: 'lines', amount: 'row.qty * row.price', qty: 'row.qty', unit: 'row.unit', item: 'row.item',
                qty2: 'row.qty * coef(row.item, row.unit) * row.density',
                debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/41', analytics: { item: 'row.item', storage: 'storage', batch: 'row.batch' } },
                credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/60', analytics: { counterparty: 'supplier', contract: 'contract' } },
            },
            {
                id: 'vat', when: 'vat_sum > 0', amount: 'vat_sum',
                debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/19' },
                credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/60', analytics: { counterparty: 'supplier', contract: 'contract' } },
            },
        ],
    },
};
`);
            writeReg('OPERATIONS/Естественная убыль/$operation/class.js', `export default {
    label: 'Естественная убыль',
    icon: 'carbon:warning',
    METADATA: {
        FIELDS: [
            { id: 'storage', label: 'Склад', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Склады', required: true },
            { id: 'item', label: 'Номенклатура', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура', required: true },
            { id: 'batch', label: 'Партия', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Партии' },
            { id: 'base', label: 'База расчёта, в базовых единицах', type: 'number', required: true },
            { id: 'cost', label: 'Учётная цена за базовую единицу (пусто — по средней)', type: 'money' },
        ],
        POSTINGS: [{
            id: 'loss',
            amount: "round(base * norm('Норма естественной убыли', item) * if(cost, cost, unit_cost('/MODULES/Учёт и процессы/Register/REGISTER/41', item, storage, batch)), 2)",
            qty: "round(base * norm('Норма естественной убыли', item), 3)",
            debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/94', analytics: { item: 'item', storage: 'storage' } },
            credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/41', analytics: { item: 'item', storage: 'storage', batch: 'batch' } },
        }],
    },
};
`);
            writeReg('OPERATIONS/Фасовка/$operation/class.js', `export default {
    label: 'Фасовка',
    icon: 'carbon:tool-box',
    METADATA: {
        FIELDS: [
            { id: 'item', label: 'Продукт', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура', required: true },
            { id: 'batch', label: 'Партия', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Партии' },
            { id: 'from_storage', label: 'Из резервуара', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Склады', required: true },
            { id: 'to_storage', label: 'На склад', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Склады', required: true },
            { id: 'price', label: 'Учётная цена за базовую единицу (пусто — по средней)', type: 'money' },
            {
                id: 'lines', label: 'Фасовано', table: true, required: true,
                FIELDS: [
                    { id: 'unit', label: 'Тара (единица)', type: 'string', required: true },
                    { id: 'qty', label: 'Количество тары', type: 'number', required: true },
                    { id: 'container', label: 'Тара', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура', required: true },
                    { id: 'container_cost', label: 'Цена тары (пусто — по средней)', type: 'money' },
                ],
            },
        ],
        POSTINGS: [
            {
                id: 'product', each: 'lines',
                amount: "round(row.qty * coef(item, row.unit) * if(price, price, unit_cost('/MODULES/Учёт и процессы/Register/REGISTER/41', item, from_storage, batch)), 2)",
                qty: 'row.qty', unit: 'row.unit', item: 'item',
                debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/41', analytics: { item: 'item', storage: 'to_storage', batch: 'batch' } },
                credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/41', analytics: { item: 'item', storage: 'from_storage', batch: 'batch' } },
            },
            {
                id: 'tare_in', each: 'lines',
                amount: "row.qty * if(row.container_cost, row.container_cost, unit_cost('/MODULES/Учёт и процессы/Register/REGISTER/41', row.container, to_storage))",
                qty: 'row.qty',
                debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/20' },
                credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/41', analytics: { item: 'row.container', storage: 'to_storage', batch: "''" } },
            },
            {
                id: 'tare_out', each: 'lines',
                amount: "row.qty * if(row.container_cost, row.container_cost, unit_cost('/MODULES/Учёт и процессы/Register/REGISTER/41', row.container, to_storage))",
                debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/41', analytics: { item: 'item', storage: 'to_storage', batch: 'batch' } },
                credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/20' },
            },
        ],
    },
};
`);
        }
    }
    return tmpRoot;
}
