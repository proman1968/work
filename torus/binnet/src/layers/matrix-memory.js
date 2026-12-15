import { BinNet } from '../core/bin-net.js';

// MatrixMemory: многоголовая матричная ассоциативная память H × 32 × 32 на насыщаемых i8-счётчиках [-127..127].
// Упаковка памяти: State[h][c][rp], где h in [0..H), c in [0..32), rp in [0..8) — 4 строки r в одном u32.
// Поток c внутри workgroup(32) эксклюзивно владеет своим столбцом c -> 0 атомиков, 0 гонок.
// Затухание, запись и чтение выполняются за 1 compute-диспатч без умножений и copyBuffer.

export class MatrixMemory extends BinNet {
    constructor(config = {}) {
        super(config);
        this.numHeads = config.numHeads || 8; // 1 u32 = 32 бита на голову -> dSize === numHeads
        this.delta = Math.trunc(config.memDelta ?? 16);
        this.decayShift = Math.trunc(config.memDecayShift ?? 2); // 1/4 затухание за такт при decay=1
        this.stateWords = this.numHeads * 32 * 8; // H * 256 u32 слов = H * 1024 байт

        this.state = this.write(new Uint32Array(this.stateWords), 'mem_state');
        this.prevState = this.write(new Uint32Array(this.stateWords), 'mem_prev_state');
        this.afterState = this.write(new Uint32Array(this.stateWords), 'mem_after_state');
        this.output = this.write(new Uint32Array(this.numHeads), 'mem_output');
        this.preact = this.write(new Int32Array(this.numHeads * 32), 'mem_preact');

        // Буферы градиентов (BPTT)
        const cells = this.numHeads * 1024;
        this.gCarryIn = this.write(new Float32Array(cells), 'mem_gcarry_in');
        this.gCarryOut = this.write(new Float32Array(cells), 'mem_gcarry_out');
        this.gTotal = this.write(new Float32Array(cells), 'mem_gtotal');
        this.gQ = this.write(new Float32Array(this.numHeads * 32), 'mem_gq');
        this.gK = this.write(new Float32Array(this.numHeads * 32), 'mem_gk');
        this.gV = this.write(new Float32Array(this.numHeads * 32), 'mem_gv');
        this.gD = this.write(new Float32Array(this.numHeads * 32), 'mem_gd');
    }

    async load() {}
    get paramCount() { return 0; } // динамическое состояние контекста, не веса

    resetState() {
        this.state.fill(0);
        this.write(this.state, 'mem_state');
        this.prevState.fill(0);
        this.write(this.prevState, 'mem_prev_state');
    }

    resetCarry() {
        this.gCarryIn.fill(0);
        this.write(this.gCarryIn, 'mem_gcarry_in');
    }

    static WGSL_I8_HELPERS = `
        fn unpack_i8(word: u32, lane: u32) -> i32 {
            let iw = bitcast<i32>(word);
            let shift = (3u - lane) * 8u;
            return (iw << shift) >> 24;
        }
        fn pack_i8x4(a: i32, b: i32, c: i32, d: i32) -> u32 {
            return (u32(a & 0xFF))
                 | (u32(b & 0xFF) << 8u)
                 | (u32(c & 0xFF) << 16u)
                 | (u32(d & 0xFF) << 24u);
        }
    `;

    _ensureForwardShader() {
        if (this._fwdShader) return;
        const delta = this.delta;
        const dShift = this.decayShift;

        this._fwdShader = this.gpu.compile(`
            // MatrixMemory FORWARD: 1 workgroup(32) = 1 голова h, 1 поток = столбец c
            @group(0) @binding(0) var<storage, read> q_in: array<u32>;
            @group(0) @binding(1) var<storage, read> k_in: array<u32>;
            @group(0) @binding(2) var<storage, read> v_in: array<u32>;
            @group(0) @binding(3) var<storage, read> d_in: array<u32>;
            @group(0) @binding(4) var<storage, read_write> state: array<u32>;
            @group(0) @binding(5) var<storage, read_write> prev_state: array<u32>;
            @group(0) @binding(6) var<storage, read_write> outputs: array<u32>;
            @group(0) @binding(7) var<storage, read_write> preact: array<i32>;

            var<workgroup> sh_bits: array<u32, 32>;
            ${MatrixMemory.WGSL_I8_HELPERS}

            @compute @workgroup_size(32)
            fn main(
                @builtin(workgroup_id) wid: vec3<u32>,
                @builtin(local_invocation_id) lid: vec3<u32>
            ) {
                let h = wid.x;
                let c = lid.x;
                let q_mask = q_in[h];
                let k_mask = k_in[h];
                let d_mask = d_in[h];
                let v_bit = (v_in[h] >> c) & 1u;
                let v_delta = select(-${delta}, ${delta}, v_bit == 1u);

                let col_base = (h * 32u + c) * 8u;
                var acc: i32 = 0;

                for (var rp = 0u; rp < 8u; rp++) {
                    let old_w = state[col_base + rp];
                    prev_state[col_base + rp] = old_w;
                    let r0 = rp * 4u;
                    var s0 = unpack_i8(old_w, 0u);
                    var s1 = unpack_i8(old_w, 1u);
                    var s2 = unpack_i8(old_w, 2u);
                    var s3 = unpack_i8(old_w, 3u);

                    if (((d_mask >> (r0 + 0u)) & 1u) != 0u) { s0 -= (s0 >> ${dShift}u); }
                    if (((d_mask >> (r0 + 1u)) & 1u) != 0u) { s1 -= (s1 >> ${dShift}u); }
                    if (((d_mask >> (r0 + 2u)) & 1u) != 0u) { s2 -= (s2 >> ${dShift}u); }
                    if (((d_mask >> (r0 + 3u)) & 1u) != 0u) { s3 -= (s3 >> ${dShift}u); }

                    if (((k_mask >> (r0 + 0u)) & 1u) != 0u) { s0 = clamp(s0 + v_delta, -127, 127); }
                    if (((k_mask >> (r0 + 1u)) & 1u) != 0u) { s1 = clamp(s1 + v_delta, -127, 127); }
                    if (((k_mask >> (r0 + 2u)) & 1u) != 0u) { s2 = clamp(s2 + v_delta, -127, 127); }
                    if (((k_mask >> (r0 + 3u)) & 1u) != 0u) { s3 = clamp(s3 + v_delta, -127, 127); }

                    state[col_base + rp] = pack_i8x4(s0, s1, s2, s3);

                    if (((q_mask >> (r0 + 0u)) & 1u) != 0u) { acc += s0; }
                    if (((q_mask >> (r0 + 1u)) & 1u) != 0u) { acc += s1; }
                    if (((q_mask >> (r0 + 2u)) & 1u) != 0u) { acc += s2; }
                    if (((q_mask >> (r0 + 3u)) & 1u) != 0u) { acc += s3; }
                }

                preact[h * 32u + c] = acc;
                sh_bits[c] = select(0u, 1u << c, acc > 0);
                workgroupBarrier();
                if (c == 0u) {
                    var out_w = 0u;
                    for (var i = 0u; i < 32u; i++) { out_w |= sh_bits[i]; }
                    outputs[h] = out_w;
                }
            }
        `, this.id + ':FWD');
    }

    forward({ q, k, v, decay }) {
        this._ensureForwardShader();
        this.lastInputs = { q, k, v, decay };
        this.gpu.compute(this._fwdShader, [
            q, k, v, decay,
            this.state, this.prevState, this.output, this.preact
        ], [this.numHeads, 1, 1]);
        return { data: this.output, src: this };
    }

    // Пакетный проход Prefill для последовательности длины T:
    // Вся матрица столбца c держится в регистрах GPU s[0..7] на протяжении всех T шагов!
    forwardBatch(qSeq, kSeq, vSeq, dSeq, outSeq, T) {
        const H = this.numHeads;
        const delta = this.delta;
        const dShift = this.decayShift;

        if (!this._batchShader) {
            this._batchUniform = this.write(new Uint32Array(4), 'mem_batch_info', 'uniform');
            this._batchShader = this.gpu.compile(`
                // MatrixMemory PREFILL BATCH: T шагов в регистрах без записи State в VRAM на каждом шаге
                struct Info { T: u32, _p1: u32, _p2: u32, _p3: u32 };
                @group(0) @binding(0) var<storage, read> q_seq: array<u32>;
                @group(0) @binding(1) var<storage, read> k_seq: array<u32>;
                @group(0) @binding(2) var<storage, read> v_seq: array<u32>;
                @group(0) @binding(3) var<storage, read> d_seq: array<u32>;
                @group(0) @binding(4) var<storage, read_write> state: array<u32>;
                @group(0) @binding(5) var<storage, read_write> out_seq: array<u32>;
                @group(0) @binding(6) var<uniform> info: Info;

                var<workgroup> sh_bits: array<u32, 32>;
                ${MatrixMemory.WGSL_I8_HELPERS}

                @compute @workgroup_size(32)
                fn main(
                    @builtin(workgroup_id) wid: vec3<u32>,
                    @builtin(local_invocation_id) lid: vec3<u32>
                ) {
                    let h = wid.x;
                    let c = lid.x;
                    let col_base = (h * 32u + c) * 8u;
                    var s_col: array<u32, 8>;
                    for (var rp = 0u; rp < 8u; rp++) { s_col[rp] = state[col_base + rp]; }

                    for (var t = 0u; t < info.T; t++) {
                        let idx = t * ${H}u + h;
                        let q_mask = q_seq[idx];
                        let k_mask = k_seq[idx];
                        let d_mask = d_seq[idx];
                        let v_delta = select(-${delta}, ${delta}, ((v_seq[idx] >> c) & 1u) == 1u);

                        var acc: i32 = 0;
                        for (var rp = 0u; rp < 8u; rp++) {
                            let old_w = s_col[rp];
                            let r0 = rp * 4u;
                            var s0 = unpack_i8(old_w, 0u);
                            var s1 = unpack_i8(old_w, 1u);
                            var s2 = unpack_i8(old_w, 2u);
                            var s3 = unpack_i8(old_w, 3u);

                            if (((d_mask >> (r0 + 0u)) & 1u) != 0u) { s0 -= (s0 >> ${dShift}u); }
                            if (((d_mask >> (r0 + 1u)) & 1u) != 0u) { s1 -= (s1 >> ${dShift}u); }
                            if (((d_mask >> (r0 + 2u)) & 1u) != 0u) { s2 -= (s2 >> ${dShift}u); }
                            if (((d_mask >> (r0 + 3u)) & 1u) != 0u) { s3 -= (s3 >> ${dShift}u); }

                            if (((k_mask >> (r0 + 0u)) & 1u) != 0u) { s0 = clamp(s0 + v_delta, -127, 127); }
                            if (((k_mask >> (r0 + 1u)) & 1u) != 0u) { s1 = clamp(s1 + v_delta, -127, 127); }
                            if (((k_mask >> (r0 + 2u)) & 1u) != 0u) { s2 = clamp(s2 + v_delta, -127, 127); }
                            if (((k_mask >> (r0 + 3u)) & 1u) != 0u) { s3 = clamp(s3 + v_delta, -127, 127); }

                            s_col[rp] = pack_i8x4(s0, s1, s2, s3);

                            if (((q_mask >> (r0 + 0u)) & 1u) != 0u) { acc += s0; }
                            if (((q_mask >> (r0 + 1u)) & 1u) != 0u) { acc += s1; }
                            if (((q_mask >> (r0 + 2u)) & 1u) != 0u) { acc += s2; }
                            if (((q_mask >> (r0 + 3u)) & 1u) != 0u) { acc += s3; }
                        }

                        sh_bits[c] = select(0u, 1u << c, acc > 0);
                        workgroupBarrier();
                        if (c == 0u) {
                            var out_w = 0u;
                            for (var i = 0u; i < 32u; i++) { out_w |= sh_bits[i]; }
                            out_seq[idx] = out_w;
                        }
                        workgroupBarrier();
                    }

                    for (var rp = 0u; rp < 8u; rp++) { state[col_base + rp] = s_col[rp]; }
                }
            `, this.id + ':FWD_BATCH');
        }
        this._batchUniform[0] = T;
        this.write(this._batchUniform);
        this.gpu.compute(this._batchShader, [
            qSeq, kSeq, vSeq, dSeq,
            this.state, outSeq, this._batchUniform
        ], [H, 1, 1]);
        return outSeq;
    }

    // Обратный проход STE + BPTT (разбит на 3 прохода <= 8 storage bindings)
    back(data = {}, opts = {}) {
        const gOut = data.grad;
        const { q, k, v, decay } = data.inputs ?? this.lastInputs;
        const stateAfter = opts.afterState ?? this.state;
        const H = this.numHeads;
        const alpha = (1 / (1 << this.decayShift)).toFixed(6);
        const keepFactor = (1 - 1 / (1 << this.decayShift)).toFixed(6);
        const scale = 64.0;

        if (!this._backQShader) {
            // Проход 1: gTotal[h, r, c] и gQ[h, r] (7 storage bindings)
            // workgroup(32) на голову h: поток r читает строку r по всем 32 столбцам c!
            this._backQShader = this.gpu.compile(`
                // MatrixMemory BACK1: gTotal + gQ
                @group(0) @binding(0) var<storage, read> gout: array<f32>;
                @group(0) @binding(1) var<storage, read> preact: array<i32>;
                @group(0) @binding(2) var<storage, read> state_after: array<u32>;
                @group(0) @binding(3) var<storage, read> q_in: array<u32>;
                @group(0) @binding(4) var<storage, read> gcarry: array<f32>;
                @group(0) @binding(5) var<storage, read_write> gtotal: array<f32>;
                @group(0) @binding(6) var<storage, read_write> gq: array<f32>;

                ${MatrixMemory.WGSL_I8_HELPERS}

                @compute @workgroup_size(32)
                fn main(
                    @builtin(workgroup_id) wid: vec3<u32>,
                    @builtin(local_invocation_id) lid: vec3<u32>
                ) {
                    let h = wid.x;
                    let r = lid.x; // строка 0..31
                    let q_r = f32((q_in[h] >> r) & 1u);
                    let rp = r / 4u;
                    let lane = r % 4u;
                    var sum_gq = 0.0;

                    for (var c = 0u; c < 32u; c++) {
                        let pa = abs(f32(preact[h * 32u + c])) / ${scale.toFixed(1)};
                        let ga = select(0.0, gout[h * 32u + c] / ${scale.toFixed(1)}, pa <= ${BinNet.fmt(this.steClip)});
                        let s_after = unpack_i8(state_after[(h * 32u + c) * 8u + rp], lane);
                        let cell = (h * 32u + r) * 32u + c;
                        let unsat = select(0.0, 1.0, abs(s_after) < 127);
                        gtotal[cell] = (ga * q_r + gcarry[cell]) * unsat;
                        sum_gq += ga * f32(s_after);
                    }
                    gq[h * 32u + r] = sum_gq;
                }
            `, this.id + ':BACK1_Q');

            // Проход 2: gK[h, r], gD[h, r], gCarryOut[h, r, c] (7 storage bindings)
            this._backKDShader = this.gpu.compile(`
                // MatrixMemory BACK2: gK, gD, gCarryOut
                @group(0) @binding(0) var<storage, read> gtotal: array<f32>;
                @group(0) @binding(1) var<storage, read> prev_state: array<u32>;
                @group(0) @binding(2) var<storage, read> v_in: array<u32>;
                @group(0) @binding(3) var<storage, read> d_in: array<u32>;
                @group(0) @binding(4) var<storage, read_write> gk: array<f32>;
                @group(0) @binding(5) var<storage, read_write> gd: array<f32>;
                @group(0) @binding(6) var<storage, read_write> gcarry_out: array<f32>;

                ${MatrixMemory.WGSL_I8_HELPERS}

                @compute @workgroup_size(32)
                fn main(
                    @builtin(workgroup_id) wid: vec3<u32>,
                    @builtin(local_invocation_id) lid: vec3<u32>
                ) {
                    let h = wid.x;
                    let r = lid.x; // строка 0..31
                    let d_r = (d_in[h] >> r) & 1u;
                    let decay_mul = select(1.0, ${keepFactor}, d_r == 1u);
                    let rp = r / 4u;
                    let lane = r % 4u;
                    let v_word = v_in[h];
                    var sum_k = 0.0;
                    var sum_d = 0.0;

                    for (var c = 0u; c < 32u; c++) {
                        let cell = (h * 32u + r) * 32u + c;
                        let gt = gtotal[cell];
                        let v_sign = select(-1.0, 1.0, ((v_word >> c) & 1u) == 1u);
                        let s_prev = f32(unpack_i8(prev_state[(h * 32u + c) * 8u + rp], lane));
                        sum_k += gt * ${this.delta.toFixed(1)} * v_sign;
                        sum_d += gt * (-${alpha} * s_prev);
                        gcarry_out[cell] = gt * decay_mul;
                    }
                    gk[h * 32u + r] = sum_k;
                    gd[h * 32u + r] = sum_d;
                }
            `, this.id + ':BACK2_KD');

            // Проход 3: gV[h, c] (3 storage bindings)
            this._backVShader = this.gpu.compile(`
                // MatrixMemory BACK3: gV
                @group(0) @binding(0) var<storage, read> gtotal: array<f32>;
                @group(0) @binding(1) var<storage, read> k_in: array<u32>;
                @group(0) @binding(2) var<storage, read_write> gv: array<f32>;

                @compute @workgroup_size(32)
                fn main(
                    @builtin(workgroup_id) wid: vec3<u32>,
                    @builtin(local_invocation_id) lid: vec3<u32>
                ) {
                    let h = wid.x;
                    let c = lid.x; // столбец 0..31
                    let k_word = k_in[h];
                    var sum_v = 0.0;
                    for (var r = 0u; r < 32u; r++) {
                        if (((k_word >> r) & 1u) != 0u) {
                            let cell = (h * 32u + r) * 32u + c;
                            sum_v += gtotal[cell] * ${(2 * this.delta).toFixed(1)};
                        }
                    }
                    gv[h * 32u + c] = sum_v;
                }
            `, this.id + ':BACK3_V');
        }

        this.gpu.compute(this._backQShader, [gOut, this.preact, stateAfter, q, this.gCarryIn, this.gTotal, this.gQ], [H, 1, 1]);
        this.gpu.compute(this._backKDShader, [this.gTotal, this.prevState, v, decay, this.gK, this.gD, this.gCarryOut], [H, 1, 1]);
        this.gpu.compute(this._backVShader, [this.gTotal, k, this.gV], [H, 1, 1]);

        if (opts.bptt) {
            this.gpu.copy(this.gCarryOut, this.gCarryIn, 0, 0, H * 1024 * 4);
        }
        return { gQ: this.gQ, gK: this.gK, gV: this.gV, gD: this.gD };
    }
}
