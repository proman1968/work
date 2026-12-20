import '../sources/reactor.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { $item } from '../sources/core.js';

describe('Память: get ext() не использует точки в пути и не плодит кэш типизаторов', () => {
    const extOf = (id, path) => Object.getOwnPropertyDescriptor($item.prototype, 'ext').get.call({ type: '$file', id, path });
    it('берёт расширение только из имени файла', () => {
        assert.equal(extOf('note.md', '/BOX/.git/objects/ab/note.md'), 'md');
        assert.equal(extOf('message.task', '/PROJECTS/work_hub/Заказы/1.message.task'), 'task');
        assert.equal(extOf('cdef0123', '/.git/objects/ab/cdef0123'), '');
        assert.equal(extOf('123', '/X/.file.task/history/2026-12-19/123'), '');
        assert.equal(extOf('.env', '/X/.env'), '');
        assert.equal(extOf('archive.tar.gz', '/X/archive.tar.gz'), 'gz');
    });
});
