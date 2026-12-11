import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { extractSvgSymbols, parseSvgSymbols } from '../sources/host/svg-symbols.js';

const ROOT = path.resolve(import.meta.dirname, '..');

describe('svg-symbols: точечное извлечение <symbol> из SVG-спрайтов', () => {
    it('parseSvgSymbols извлекает все верхнеуровневые символы включая вложенные <symbol> и самозакрытые теги', () => {
        const sample = `<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g1"/></defs><symbol id="a"><symbol id="nested"><path d="M0"/></symbol><path d="M1"/></symbol><symbol id="b"/><symbol id="c"><path d="M2"/></symbol></svg>`;
        const { defs, symbols } = parseSvgSymbols(sample);
        assert.ok(defs.includes('linearGradient'));
        assert.equal(symbols.size, 3);
        assert.ok(symbols.get('a').includes('<symbol id="nested">'));
        assert.equal(symbols.get('b'), '<symbol id="b"/>');
        assert.equal(symbols.get('c'), '<symbol id="c"><path d="M2"/></symbol>');
    });

    it('extractSvgSymbols возвращает компактный SVG только с запрошенными символами из carbon.svg и odant.svg', async () => {
        const carbonPath = path.join(ROOT, 'oda/tools/icons/lib/svg/carbon.svg');
        const out = await extractSvgSymbols(carbonPath, 'add,close,nonexistent_icon_xyz');
        assert.ok(out && out.startsWith('<svg xmlns="http://www.w3.org/2000/svg">'));
        assert.ok(out.includes('id="add"'));
        assert.ok(out.includes('id="close"'));
        assert.ok(!out.includes('nonexistent_icon_xyz'));
        assert.ok(out.length < 4096, 'ответ должен быть компактным: ' + out.length);

        const odantPath = path.join(ROOT, 'oda/tools/icons/lib/svg/odant.svg');
        const odantOut = await extractSvgSymbols(odantPath, 'module,structure,folder');
        assert.ok(odantOut.includes('id="module"'));
        assert.ok(odantOut.includes('id="structure"'));
        assert.ok(odantOut.includes('id="folder"'));
    });
});
