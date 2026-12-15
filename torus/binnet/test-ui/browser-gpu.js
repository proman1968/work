// BrowserGpu — браузерный аналог Node WebGpu (src/core/web-gpu.js):
// та же поверхность (beginPass/endPass/compute_info/writeData/readData/copy/compile/compute),
// поверх нативного navigator.gpu.
export class BrowserGpu {
    buffers = new Map();
    device = null;
    adapter = null;

    _encoder = null;
    _pass = null;
    _passDepth = 0;
    _pending = 0;
    _pipelines = new WeakMap();
    _bindGroups = new WeakMap();
    _bufIds = new WeakMap();
    _nextBufId = 1;

    static async create() {
        const gpu = new BrowserGpu();
        if (!navigator.gpu) throw new Error('navigator.gpu недоступен (нужен Chrome/Edge + WebGPU)');
        gpu.adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
        if (!gpu.adapter) throw new Error('requestAdapter вернул null');
        const maxBuf = gpu.adapter.limits?.maxStorageBufferBindingSize;
        const requiredLimits = maxBuf ? { maxStorageBufferBindingSize: maxBuf, maxBufferSize: gpu.adapter.limits.maxBufferSize } : {};
        gpu.device = await gpu.adapter.requestDevice({ requiredLimits });
        return gpu;
    }

    destroy() {
        try { this.flush(); } catch (_) {}
        for (const buf of this.buffers.values()) { try { buf.destroy(); } catch (_) {} }
        this.buffers.clear();
        try { this.device?.destroy(); } catch (_) {}
    }

    compute_info(data_size) {
        const maxWorkgroups = this.device.limits.maxComputeWorkgroupsPerDimension;
        const max_X = this.device.limits.maxComputeWorkgroupSizeX;
        const max_Y = this.device.limits.maxComputeWorkgroupSizeY;
        const maxPerWorkgroup = this.device.limits.maxComputeInvocationsPerWorkgroup;

        let size = [1, 1, 1];
        let count = [1, 1, 1];
        let stride1 = 1;

        if (data_size <= max_X) {
            size = [Math.max(1, data_size), 1, 1];
            count = [1, 1, 1];
        } else if (data_size / max_X <= maxWorkgroups) {
            size = [max_X, 1, 1];
            count = [Math.ceil(data_size / max_X), 1, 1];
        } else {
            size = [Math.floor(maxPerWorkgroup / max_Y), max_Y, 1];
            count[1] = Math.ceil(data_size / max_Y / (maxWorkgroups * size[0]));
            count[0] = Math.ceil(data_size / (max_Y * count[1]) / size[0]);
            stride1 = Math.round(size[0] * count[0]);
        }

        const lines = ['    var idx = id.x;'];
        if (count[1] > 1 || size[1] > 1) lines.push(`    idx += id.y * ${stride1}u;`);
        lines.push(`    if (idx >= ${Math.round(data_size)}u) { return; }`);

        const idx_code_gen = lines.join('\n');
        const gpu = this;
        let shader = null;
        return {
            workgroup_size: size.join(', '),
            idx_code_gen,
            compile(code, label = '???') {
                shader = gpu.compile(code, label);
            },
            compute(buffers) { gpu.compute(shader, buffers, count); }
        };
    }

    compile(code, label = '') {
        return this.device.createShaderModule({ code, label });
    }

    _resolveBuffer(b) {
        if (b instanceof GPUBuffer) return b;
        let gb = this.buffers.get(b);
        if (!gb) gb = this.writeData(b);
        return gb;
    }

    _getEncoder() {
        if (!this._encoder) this._encoder = this.device.createCommandEncoder();
        if (this._passDepth === 0 && ++this._pending > 4096) {
            this.flush();
            this._encoder = this.device.createCommandEncoder();
            this._pending = 1;
        }
        return this._encoder;
    }

    beginPass() {
        if (this._passDepth === 0) {
            this._pass = this._getEncoder().beginComputePass();
        }
        this._passDepth++;
    }

    endPass() {
        if (this._passDepth <= 0) return;
        this._passDepth--;
        if (this._passDepth === 0 && this._pass) {
            this._pass.end();
            this._pass = null;
        }
    }

    _closePass() {
        if (this._pass) {
            this._pass.end();
            this._pass = null;
            this._passDepth = 0;
        }
    }

    flush() {
        this._closePass();
        if (this._encoder) {
            this.device.queue.submit([this._encoder.finish()]);
            this._encoder = null;
            this._pending = 0;
        }
    }

    compute(compiled_shader, buffers = [], workgroups = [1, 1, 1]) {
        let pipe = this._pipelines.get(compiled_shader);
        if (!pipe) {
            pipe = this.device.createComputePipeline({
                layout: 'auto',
                compute: { module: compiled_shader, entryPoint: 'main' },
            });
            this._pipelines.set(compiled_shader, pipe);
        }
        const gpuBuffers = buffers.map(b => this._resolveBuffer(b));
        let groups = this._bindGroups.get(pipe);
        if (!groups) { groups = new Map(); this._bindGroups.set(pipe, groups); }
        const key = gpuBuffers.map(b => {
            let id = this._bufIds.get(b);
            if (!id) { id = this._nextBufId++; this._bufIds.set(b, id); }
            return id;
        }).join(',');
        let bg = groups.get(key);
        if (!bg) {
            const entries = gpuBuffers.map((buffer, i) => ({ binding: i, resource: { buffer } }));
            bg = this.device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries });
            groups.set(key, bg);
        }
        if (this._pass) {
            this._pass.setPipeline(pipe);
            this._pass.setBindGroup(0, bg);
            this._pass.dispatchWorkgroups(...workgroups);
            this._pending++;
        } else {
            const pass = this._getEncoder().beginComputePass();
            pass.setPipeline(pipe);
            pass.setBindGroup(0, bg);
            pass.dispatchWorkgroups(...workgroups);
            pass.end();
        }
        return compiled_shader;
    }

    createStorageBuffer(byteSize, label = '') {
        const size = Math.max(4, Math.ceil(byteSize / 4) * 4);
        return this.device.createBuffer({
            size,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
            mappedAtCreation: false,
            label
        });
    }

    createUniformBuffer(byteSize, label = '') {
        const size = Math.max(16, Math.ceil(byteSize / 16) * 16);
        return this.device.createBuffer({
            size,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
            mappedAtCreation: false,
            label
        });
    }

    createBuffer(size = 0, mappedAtCreation = false, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, label = '') {
        return this.device.createBuffer({ size: Math.max(4, size), usage, mappedAtCreation, label });
    }

    writeData(bufferArray, options = {}) {
        let buffer = bufferArray instanceof GPUBuffer ? bufferArray : this.buffers.get(bufferArray);
        if (!buffer) {
            const type = options.type || 'storage';
            const alignment = type === 'uniform' ? 16 : 4;
            const alignSize = Math.max(alignment, Math.ceil(bufferArray.byteLength / alignment) * alignment);
            let src = bufferArray;
            if (bufferArray.byteLength < alignSize) {
                const padded = new bufferArray.constructor(alignSize / bufferArray.BYTES_PER_ELEMENT);
                padded.set(bufferArray);
                src = padded;
            }
            const usage = type === 'uniform'
                ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
                : GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
            buffer = this.device.createBuffer({ size: alignSize, usage, mappedAtCreation: false, label: options.label || '' });
            this.buffers.set(bufferArray, buffer);
            this.flush();
            this.device.queue.writeBuffer(buffer, 0, src);
            return buffer;
        }
        this.flush();
        this.device.queue.writeBuffer(buffer, 0, bufferArray);
        return buffer;
    }

    writeBufferRaw(gpuBuffer, data, offset = 0) {
        this.flush();
        this.device.queue.writeBuffer(gpuBuffer, offset, data);
    }

    copy(src, target, offset = 0, from = 0, size = 0) {
        this._closePass();
        const srcBuf = this._resolveBuffer(src);
        const dstBuf = this._resolveBuffer(target);
        const n = size || srcBuf.size;
        this._getEncoder().copyBufferToBuffer(srcBuf, from, dstBuf, offset, n);
    }

    clearBuffer(buffer) {
        this._closePass();
        const gb = this._resolveBuffer(buffer);
        this._getEncoder().clearBuffer(gb);
    }

    async readData(bufferArray) {
        const buffer = bufferArray instanceof GPUBuffer ? bufferArray : this.buffers.get(bufferArray);
        if (!buffer) throw new Error('Readable buffer not found.');
        this.flush();
        const readable = this.device.createBuffer({
            size: buffer.size,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });
        try {
            const enc = this.device.createCommandEncoder();
            enc.copyBufferToBuffer(buffer, 0, readable, 0, buffer.size);
            this.device.queue.submit([enc.finish()]);
            await this.device.queue.onSubmittedWorkDone();
            await readable.mapAsync(GPUMapMode.READ);
            const raw = readable.getMappedRange().slice(0);
            if (buffer === bufferArray) return raw;
            const out = new bufferArray.constructor(raw);
            bufferArray.set(out.subarray(0, bufferArray.length));
            return bufferArray;
        } finally {
            readable.destroy();
        }
    }

    clear() {
        this.flush();
        for (const buf of this.buffers.values()) buf.destroy();
        this.buffers.clear();
        this._bindGroups = new WeakMap();
    }

    destroyBuffer(arr) {
        const buf = this.buffers.get(arr);
        if (buf) {
            this.flush();
            buf.destroy();
            this.buffers.delete(arr);
        }
    }
}
