import { create, globals } from 'webgpu';

Object.assign(globalThis, globals);
const navigator = { gpu: create([]) };

export class WebGpu {
    adapter = null;
    device = null;
    buffers = new Map();
    readableBuffer = null;
    defaultType = 'f32';
    isShuttingDown = false;

    _encoder = null;
    _pass = null;
    _passDepth = 0;
    _pending = 0;
    _pipelines = new WeakMap();
    _bindGroups = new WeakMap();
    _bufIds = new WeakMap();
    _nextBufId = 1;

    constructor() {}

    static async create() {
        const instance = new WebGpu();
        instance.adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
        if (!instance.adapter) throw new Error("The graphic adapter doesn't support WebGPU API.");

        const maxBufferSize = instance.info?.limits?.maxStorageBufferBindingSize || instance.adapter.limits?.maxStorageBufferBindingSize;
        const requiredLimits = { maxStorageBufferBindingSize: maxBufferSize, maxBufferSize };
        const requiredParams = { requiredLimits };

        if (instance.info.features.includes('shader-f16')) {
            requiredParams.requiredFeatures = ['shader-f16'];
            instance.defaultType = 'f16';
        }

        try {
            instance.device = await instance.adapter.requestDevice(requiredParams);
        } catch (error) {
            throw new Error(`WebGPU не удалось создать устройство: ${error}`);
        }
        return instance;
    }

    compute_info(data_size) {
        const maxWorkgroups = this.device.limits.maxComputeWorkgroupsPerDimension;
        const max_X = this.device.limits.maxComputeWorkgroupSizeX;
        const max_Y = this.device.limits.maxComputeWorkgroupSizeY;
        const maxPerWorkgroup = this.device.limits.maxComputeInvocationsPerWorkgroup;

        let size = [1, 1, 1];
        let count = [1, 1, 1];
        let shape_info = [];

        if (data_size <= max_X) {
            size = [Math.max(1, data_size), 1, 1];
            count = [1, 1, 1];
            shape_info = [
                { size: data_size, stride: 1 },
                { size: 1, stride: 1 },
                { size: 1, stride: 1 }
            ];
        } else if (data_size / max_X <= maxWorkgroups) {
            size = [max_X, 1, 1];
            count = [Math.ceil(data_size / max_X), 1, 1];
            shape_info = [
                { size: size[0] * count[0], stride: 1 },
                { size: 1, stride: 1 },
                { size: 1, stride: 1 }
            ];
        } else if (data_size / (max_Y * maxWorkgroups) <= maxWorkgroups * (maxPerWorkgroup / max_Y)) {
            size = [Math.floor(maxPerWorkgroup / max_Y), max_Y, 1];
            count[1] = Math.ceil(data_size / max_Y / (maxWorkgroups * size[0]));
            count[0] = Math.ceil(data_size / (max_Y * count[1]) / size[0]);
            count[2] = 1;
            const stride1 = Math.round(size[0] * count[0]);
            shape_info = [
                { size: stride1, stride: 1 },
                { size: Math.round(size[1] * count[1]), stride: stride1 },
                { size: 1, stride: 1 }
            ];
        } else if (data_size / (maxPerWorkgroup * maxWorkgroups * maxWorkgroups) <= maxWorkgroups) {
            size = [Math.floor(maxPerWorkgroup / max_Y), max_Y, 1];
            count[1] = Math.ceil(data_size / max_Y / (maxWorkgroups * size[0] * maxWorkgroups));
            count[0] = Math.ceil(data_size / size[0] / (max_Y * count[1] * maxWorkgroups));
            count[2] = Math.ceil(data_size / (size[0] * count[0] * max_Y * count[1]));
            const stride1 = Math.round(size[0] * count[0]);
            const stride2 = Math.round(stride1 * size[1] * count[1]);
            shape_info = [
                { size: stride1, stride: 1 },
                { size: Math.round(size[1] * count[1]), stride: stride1 },
                { size: Math.round(size[2] * count[2]), stride: stride2 }
            ];
        } else {
            throw new Error(`gpu_compute_info: tensor doesn't fit into GPU shaders.`);
        }

        const codeLines = ['    var idx = id.x;'];
        if (count[1] > 1 || size[1] > 1) {
            codeLines.push(`    idx += id.y * ${Math.round(shape_info[1].stride)}u;`);
        }
        if (count[2] > 1 || size[2] > 1) {
            codeLines.push(`    idx += id.z * ${Math.round(shape_info[2].stride)}u;`);
        }
        codeLines.push(`    if (idx >= ${Math.round(data_size)}u) { return; }`);

        const idx_code_gen = codeLines.join('\n');
        const gpu = this;
        let shader;
        return {
            workgroup_size: size.join(', '),
            idx_code_gen,
            compile(code, label = '???') {
                shader = gpu.compile(code, label);
            },
            compute(buffers) {
                gpu.compute(shader, buffers, count);
            }
        };
    }

    get info() {
        if (!this.adapter) {
            return { info: {}, limits: { maxStorageBufferBindingSize: 134217728, maxBufferSize: 268435456 }, features: [] };
        }
        const d_info = Object.getOwnPropertyDescriptors(this.adapter.info.__proto__);
        const info = {};
        for (const key in d_info) {
            info[key] = this.adapter.info[key];
            if (key === 'memoryHeaps') {
                info[key] = this.adapter.info[key].map(m => ({ properties: m.properties, size: m.size }));
            }
        }
        const d_limits = Object.getOwnPropertyDescriptors(this.adapter.limits.__proto__);
        const limits = {};
        for (const key in d_limits) {
            limits[key] = this.adapter.limits[key];
        }
        const features = [...this.adapter.features];
        return { info, limits, features };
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

    // Сквозной ComputePass: открывает один pass на цепочку dispatchWorkgroups
    beginPass() {
        if (this._passDepth === 0) {
            const enc = this._getEncoder();
            this._pass = enc.beginComputePass();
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

    _bufId(buffer) {
        let id = this._bufIds.get(buffer);
        if (!id) { id = this._nextBufId++; this._bufIds.set(buffer, id); }
        return id;
    }

    _resolveBuffer(b) {
        if (b instanceof GPUBuffer) return b;
        let gb = this.buffers.get(b);
        if (!gb) gb = this.writeData(b);
        return gb;
    }

    copy(src, target, offset = 0, from = 0, size = src.size) {
        this._closePass();
        const src_buffer = this._resolveBuffer(src);
        const target_buffer = this._resolveBuffer(target);
        const copySize = size ?? src_buffer.size;
        this._getEncoder().copyBufferToBuffer(src_buffer, from, target_buffer, offset, copySize);
    }

    destroy(bufferArray) {
        const buffer = this.buffers.get(bufferArray);
        if (buffer) {
            this.flush();
            buffer.destroy();
            this.buffers.delete(bufferArray);
        }
    }

    get maxBufferSize() {
        return this.info.limits.maxBufferSize / this.info.limits.maxDynamicStorageBuffersPerPipelineLayout;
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

    writeData(bufferArray, options = {}) {
        let buffer = bufferArray instanceof GPUBuffer ? bufferArray : this.buffers.get(bufferArray);
        if (!buffer) {
            if (this.maxBufferSize < bufferArray.byteLength) {
                throw new Error(`The created buffer has a size of ${bufferArray.byteLength}, with a maximum of ${this.maxBufferSize}.`);
            }
            const type = options.type || 'storage';
            const alignment = type === 'uniform' ? 16 : 4;
            const alignSize = Math.max(alignment, Math.ceil(bufferArray.byteLength / alignment) * alignment);
            const keyBuffer = bufferArray;
            let src = bufferArray;
            if (bufferArray.byteLength < alignSize) {
                const alignedBuffer = new bufferArray.constructor(alignSize / bufferArray.BYTES_PER_ELEMENT);
                alignedBuffer.set(bufferArray);
                src = alignedBuffer;
            }
            const usage = type === 'uniform'
                ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
                : GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;

            buffer = this.device.createBuffer({
                size: alignSize,
                usage,
                mappedAtCreation: false,
                label: options.label || ''
            });
            this.buffers.set(keyBuffer, buffer);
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

    createBuffer(size = 0, mappedAtCreation = false, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, label = '') {
        return this.device.createBuffer({ size: Math.max(4, size), usage, mappedAtCreation, label });
    }

    async readData(bufferArray) {
        const buffer = bufferArray instanceof GPUBuffer ? bufferArray : this.buffers.get(bufferArray);
        if (!buffer) throw new Error('Readable buffer not found.');
        this.flush();
        const readableBuffer = this.device.createBuffer({
            size: buffer.size,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
        });
        try {
            const commandEncoder = this.device.createCommandEncoder();
            commandEncoder.copyBufferToBuffer(buffer, 0, readableBuffer, 0, buffer.size);
            this.device.queue.submit([commandEncoder.finish()]);
            await this.device.queue.onSubmittedWorkDone();
            await readableBuffer.mapAsync(GPUMapMode.READ);
            const data = readableBuffer.getMappedRange().slice(0);
            if (buffer === bufferArray) return data;
            const typed = new bufferArray.constructor(data);
            bufferArray.set(typed.subarray(0, bufferArray.length));
            return bufferArray;
        } finally {
            readableBuffer.destroy();
        }
    }

    clearBuffer(buffer) {
        this._closePass();
        const gb = this._resolveBuffer(buffer);
        this._getEncoder().clearBuffer(gb);
    }

    clear() {
        this.flush();
        for (const buf of this.buffers.values()) buf.destroy();
        this.buffers.clear();
        this._bindGroups = new WeakMap();
    }

    compile(code, label = '') {
        return this.device.createShaderModule({ code, label });
    }

    compute(compiled_shader, buffers = [], workgroups = [1, 1, 1]) {
        let computePipeline = this._pipelines.get(compiled_shader);
        if (!computePipeline) {
            computePipeline = this.device.createComputePipeline({
                layout: 'auto',
                compute: { module: compiled_shader, entryPoint: 'main' }
            });
            this._pipelines.set(compiled_shader, computePipeline);
        }

        const gpuBuffers = buffers.map(b => this._resolveBuffer(b));
        let groups = this._bindGroups.get(computePipeline);
        if (!groups) {
            groups = new Map();
            this._bindGroups.set(computePipeline, groups);
        }
        const key = gpuBuffers.map(b => this._bufId(b)).join(',');
        let bindGroup = groups.get(key);
        if (!bindGroup) {
            bindGroup = this.device.createBindGroup({
                layout: computePipeline.getBindGroupLayout(0),
                entries: gpuBuffers.map((buffer, i) => ({ binding: i, resource: { buffer } }))
            });
            groups.set(key, bindGroup);
        }

        if (this._pass) {
            this._pass.setPipeline(computePipeline);
            this._pass.setBindGroup(0, bindGroup);
            this._pass.dispatchWorkgroups(...workgroups);
            this._pending++;
        } else {
            const passEncoder = this._getEncoder().beginComputePass();
            passEncoder.setPipeline(computePipeline);
            passEncoder.setBindGroup(0, bindGroup);
            passEncoder.dispatchWorkgroups(...workgroups);
            passEncoder.end();
        }
        return compiled_shader;
    }

    nodejs_destroyWebGPU = async () => {
        if (!this.isShuttingDown && this.device) {
            try {
                this.device.destroy();
                await new Promise(resolve => setTimeout(resolve, 100));
                if (typeof navigator !== 'undefined' && navigator.gpu) {
                    delete navigator.gpu;
                }
            } catch (error) {
                console.error('  ✗ Ошибка при уничтожении WebGPU: ', error);
            }
            this.isShuttingDown = true;
        }
    }
}
