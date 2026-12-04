export const PYODIDE_VERSION = '314.0.8';
export const PYODIDE_URL = new URL('./vendor/pyodide/', import.meta.url).href;

export async function createRuntime(progress = () => {}) {
  progress('Загружаем расчётную среду…');
  const { loadPyodide } = await import(`${PYODIDE_URL}pyodide.mjs`);
  const py = await loadPyodide({ indexURL: PYODIDE_URL });
  progress('Подготавливаем расчёт сигналов…');
  await py.loadPackage(['numpy', 'scipy']);
  const [code, config] = await Promise.all(['model.py', 'config.json'].map(async name => {
    const r = await fetch(new URL(name, import.meta.url));
    if (!r.ok) throw new Error(`Не удалось загрузить ${name}`);
    return r.text();
  }));
  py.FS.mkdirTree('/app');
  py.FS.writeFile('/app/model.py', code);
  py.FS.writeFile('/app/config.json', config);
  py.runPython("import sys\nsys.path.insert(0, '/app')\nimport model");
  return py;
}
