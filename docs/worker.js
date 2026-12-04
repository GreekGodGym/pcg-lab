import { createRuntime } from './runtime.js';

const ready = createRuntime(message => postMessage({ type: 'progress', message }));
ready.then(() => postMessage({ type: 'ready' })).catch(error => {
  postMessage({ type: 'bootError', message: `Не удалось подготовить расчёт. Проверьте подключение к интернету и повторите загрузку. ${error.message}` });
});

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    const { id, kind, payload } = data;
    let proxy, py;
    const started = performance.now();
    try {
      py = await ready;
      if (kind !== 'generate' && kind !== 'compare') throw new Error('Неизвестный запрос');
      if (kind === 'compare') {
        const {samples, ...metadata} = payload;
        if (!(samples instanceof Float32Array)) throw new Error('Некорректный буфер записи');
        py.FS.writeFile('/tmp/pcg-segment.f32',new Uint8Array(samples.buffer,samples.byteOffset,samples.byteLength));
        py.globals.set('_request_json',JSON.stringify(metadata));
        proxy=py.runPython('model.compare_binary(_request_json)');
      } else {
        py.globals.set('_request_json',JSON.stringify(payload));
        proxy=py.runPython('model.generate_json(_request_json)');
      }
      const result = proxy.toJs({ dict_converter: Object.fromEntries });
      const transfers = [];
      for (const value of Object.values(result)) {
        if (ArrayBuffer.isView(value)) transfers.push(value.buffer);
      }
      postMessage({ id, result, elapsed: performance.now() - started }, transfers);
    } catch (error) {
      const expected = error.message?.match(/(?:ParameterError|ValueError): (.+)/)?.[1];
      const message = expected || 'Не удалось рассчитать сигнал. Проверьте параметры и повторите попытку.';
      postMessage({ id, error: message });
      if (!expected) console.error(error);
    } finally {
      proxy?.destroy();
      if (kind === 'compare' && py) { try { py.FS.unlink('/tmp/pcg-segment.f32'); } catch {} }
    }
  });
};
