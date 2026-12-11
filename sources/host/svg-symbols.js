/**
 * Извлечение запрошенных <symbol id="..."> из многомегабайтных SVG-спрайтов (/oda/tools/icons/lib/svg/*.svg).
 * Парсит файл один раз (по mtimeMs) и отдаёт клиенту только нужные символы вместо 1.5–7 МБ файла целиком.
 */
import * as fs from 'node:fs';

const CACHE = new Map();

export function parseSvgSymbols(svgText) {
    const symbols = new Map();
    const defs = [];
    const symRe = /<\/?symbol\b[^>]*\/?>/gi;
    let depth = 0;
    let startIdx = -1;
    let currentId = '';
    const ranges = [];
    for (const m of svgText.matchAll(symRe)) {
        const tok = m[0];
        if (tok[1] === '/') {
            if (depth > 0) {
                depth--;
                if (depth === 0) {
                    const endIdx = m.index + tok.length;
                    ranges.push([startIdx, endIdx]);
                    if (currentId)
                        symbols.set(currentId, svgText.slice(startIdx, endIdx));
                    currentId = '';
                }
            }
            continue;
        }
        const selfClose = tok.endsWith('/>');
        if (depth === 0) {
            const idM = tok.match(/\bid=["']([^"']+)["']/i);
            if (selfClose) {
                if (idM)
                    symbols.set(idM[1], tok);
                ranges.push([m.index, m.index + tok.length]);
            }
            else {
                depth = 1;
                startIdx = m.index;
                currentId = idM ? idM[1] : '';
            }
        }
        else if (!selfClose) {
            depth++;
        }
    }
    let pos = 0;
    for (const [a, b] of ranges) {
        if (a > pos) {
            const gap = svgText.slice(pos, a);
            for (const dm of gap.matchAll(/<defs\b[^>]*>[\s\S]*?<\/defs>|<style\b[^>]*>[\s\S]*?<\/style>/gi))
                defs.push(dm[0]);
        }
        pos = b;
    }
    if (pos < svgText.length) {
        const tail = svgText.slice(pos);
        for (const dm of tail.matchAll(/<defs\b[^>]*>[\s\S]*?<\/defs>|<style\b[^>]*>[\s\S]*?<\/style>/gi))
            defs.push(dm[0]);
    }
    return { defs: defs.join(''), symbols };
}

export async function extractSvgSymbols(filePath, rawSymbols) {
    if (!filePath || !rawSymbols)
        return null;
    const names = [...new Set(String(rawSymbols).split(',').map(s => s.trim()).filter(Boolean))];
    if (!names.length)
        return null;
    let st;
    try {
        st = await fs.promises.stat(filePath);
    }
    catch {
        return null;
    }
    let entry = CACHE.get(filePath);
    if (!entry || entry.mtimeMs !== st.mtimeMs || entry.size !== st.size) {
        const text = await fs.promises.readFile(filePath, 'utf-8');
        entry = { mtimeMs: st.mtimeMs, size: st.size, ...parseSvgSymbols(text) };
        CACHE.set(filePath, entry);
    }
    const parts = [];
    for (const name of names) {
        const sym = entry.symbols.get(name);
        if (sym)
            parts.push(sym);
    }
    return `<svg xmlns="http://www.w3.org/2000/svg">${entry.defs}${parts.join('')}</svg>`;
}
