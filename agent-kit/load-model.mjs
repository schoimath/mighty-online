import {readFile} from 'node:fs/promises';
import {relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {modelFactorySource} from './model-factory.mjs';
import {modelRuntime} from './model-runtime.js';
import {checkAgent} from './protocol.js';
import cooperative from './cooperative.js';

// Retain a way to start file-backed models again without adding anything to
// the submitted model object. In-memory models belong to their caller.
const factories = new WeakMap();
const builtinCooperative = fileURLToPath(new URL('./cooperative.js', import.meta.url));
export const defaultPolicySeeds = Object.freeze([8001, 8002, 8003, 8004, 8005]);

export function validatePolicySeeds(seeds) {
  if (!Array.isArray(seeds) || seeds.length !== 5 ||
      !Array.from(seeds).every(seed => Number.isInteger(seed) && seed >= 0 && seed < 2 ** 32)) {
    throw new Error('좌석별 시드는 다섯 개의 0~4294967295 정수여야 합니다.');
  }
}

export async function loadModelFactory(path) {
  const filename = resolve(path);
  // The bundled cooperative policy imports the engine; its callbacks contain
  // no persistent state. Each seat still gets a separate model object.
  if (relative(builtinCooperative, filename) === '') return () => ({...cooperative});
  const source = await readFile(filename, 'utf8');
  const expression = modelFactorySource(source, filename);
  const moduleText = 'export default ' + expression;
  const {default:create} = await import('data:text/javascript;base64,' + Buffer.from(moduleText).toString('base64'));
  return seed => checkAgent(create(modelRuntime(seed)));
}

export async function loadMatchModels(paths, baseDirectory = process.cwd()) {
  if (!Array.isArray(paths) || paths.length !== 5 ||
      !Array.from(paths).every(path => typeof path === 'string' && path.trim())) {
    throw new Error('models에는 자리 순서대로 모델 파일 경로 다섯 개가 필요합니다.');
  }
  return loadFileModels(paths, baseDirectory);
}

export async function loadFileModels(paths, baseDirectory = process.cwd()) {
  const files = paths.map(path => resolve(baseDirectory, path));
  const byFile = new Map(await Promise.all([...new Set(files)].map(async file => [file, await loadModelFactory(file)])));
  return files.map((file, seat) => {
    const create = byFile.get(file);
    const model = create(defaultPolicySeeds[seat]);
    factories.set(model, create);
    return model;
  });
}

export function startHandModels(models, policySeeds = defaultPolicySeeds) {
  return models.map((model, seat) => {
    const create = factories.get(model);
    return create ? create(policySeeds[seat]) : checkAgent(model);
  });
}

export function startBenchmarkSeat(source, seed) {
  if (typeof source === 'function') return checkAgent(source());
  const create = factories.get(source);
  if (create) return create(seed);
  if (typeof source?.freshInstance === 'function') return checkAgent(source.freshInstance());
  return checkAgent(source);
}
