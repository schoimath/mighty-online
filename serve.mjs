import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {dirname, extname, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {syncRegistry} from './agent-kit/sync-registry.mjs';
import {modelFactorySource} from './agent-kit/model-factory.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const mime = {'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8',
  '.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8'};
const port = Number(process.env.PORT || 4173);
const [flag, modelPath] = process.argv.slice(2);
if (flag && (flag !== '--agent' || !modelPath)) throw new Error('사용법: node serve.mjs --agent 모델파일');
const localModel = modelPath && await readFile(resolve(modelPath), 'utf8');
const previewRegistry = localModel === undefined ? null : [
  "import installed, {factories as installedFactories} from './registry.js?installed';",
  "import {modelRuntime} from './model-runtime.js';",
  "const create = " + modelFactorySource(localModel, modelPath) + ";",
  "const local = create(modelRuntime(0));",
  "export const factories = new Map([...installedFactories, [local, create]]);",
  "export default [...installed.filter(agent => agent.id !== local.id), local];",
].join('\n');
await syncRegistry();
createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = decodeURIComponent(url.pathname);
    if (previewRegistry !== null) {
      const js = {'Content-Type':mime['.js'], 'Cache-Control':'no-store'};
      // Evaluate an uninstalled --agent only inside the preview browser.
      if (path === '/agent-kit/model-metadata.js') return res.writeHead(200, js).end(
        "import agents from './registry.js'; export default agents.map(({id,label,description}) => ({id,label,description}));");
      if (path === '/agent-kit/local-model.js') return res.writeHead(200, js).end(localModel);
      if (path === '/agent-kit/registry.js' && !url.searchParams.has('installed')) {
        return res.writeHead(200, js).end(previewRegistry);
      }
      if (path === '/account-config.js') return res.writeHead(200, js).end("export const accountConfig = {url:'', publishableKey:''};");
    }
    const file = resolve(root, '.' + (path.endsWith('/') ? path + 'index.html' : path));
    const contentType = path === '/ai-kit/mighty-ai-kit-v2.zip' ? 'application/zip' : mime[extname(file)];
    if (!file.startsWith(root + sep) || !contentType || path.split('/').some(part => part.startsWith('.'))) throw new Error();
    const data = await readFile(file);
    res.writeHead(200, {'Content-Type':contentType, 'Cache-Control':'no-store'}).end(data);
  } catch {
    res.writeHead(404).end('Not found');
  }
}).listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port));
