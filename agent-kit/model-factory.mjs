// Acorn 8.15.0 (MIT), vendored so the offline kit needs no install step.
import {parse} from './vendor/acorn.mjs';

// Compile the default export's lexical environment into an ordinary function.
// The web and Edge bundles contain static JavaScript; they never evaluate
// submitted text at runtime. Named helpers and declarations after the
// default export retain their original order, scope and hoisting.
export function modelFactorySource(source, filename = 'model.mjs') {
  source = String(source);
  let ast;
  try {
    ast = parse(source, {ecmaVersion:'latest', sourceType:'module', allowHashBang:true, preserveParens:true});
  } catch (cause) {
    throw new SyntaxError(`${filename}: ${cause.message}`, {cause});
  }
  const edits = [];
  const identifiers = new Set();
  const nodes = [{node:ast, inFunction:false}];
  while (nodes.length) {
    const {node, inFunction} = nodes.pop();
    if (node.type === 'Identifier') identifiers.add(node.name);
    if (node.type === 'MetaProperty' && node.meta.name === 'import') {
      throw new Error(`${filename}: bundle assets into the model; import.meta depends on the installation URL.`);
    }
    if (node.type === 'ImportDeclaration' || node.type === 'ImportExpression' ||
        node.type === 'ExportAllDeclaration' || node.type === 'ExportNamedDeclaration' && node.source) {
      const error = new Error(`${filename}: bundle imports into the submitted model file.`);
      error.code = 'MODEL_IMPORT';
      throw error;
    }
    if (!inFunction && (node.type === 'AwaitExpression' || node.type === 'ForOfStatement' && node.await)) {
      throw new Error(`${filename}: a live model must initialize synchronously.`);
    }
    const nested = inFunction || ['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression'].includes(node.type);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) if (child?.type) nodes.push({node:child, inFunction:nested});
      } else if (value?.type) nodes.push({node:value, inFunction:nested});
    }
  }
  let generated = '__mightyDefault';
  while (identifiers.has(generated)) generated += '_';
  let runtime = '__mightyRuntime';
  while (identifiers.has(runtime)) runtime += '_';
  let result;
  if (source.startsWith('#!')) edits.push([0, 2, '//']);
  for (const node of ast.body) {
    if (node.type === 'ExportDefaultDeclaration') {
      const item = node.declaration;
      if (item.id && (item.type === 'FunctionDeclaration' || item.type === 'ClassDeclaration')) {
        result = item.id.name;
        edits.push([node.start, item.start, '']);
      } else {
        result = generated;
        edits.push([node.start, item.start, 'const ' + generated + ' = ']);
        edits.push([node.end, node.end, ';']);
      }
    } else if (node.type === 'ExportNamedDeclaration') {
      if (node.declaration) edits.push([node.start, node.declaration.start, '']);
      else {
        for (const entry of node.specifiers) {
          if ((entry.exported.name ?? entry.exported.value) === 'default') result = entry.local.name;
        }
        edits.push([node.start, node.end, ';']);
      }
    }
  }
  if (result === undefined) throw new Error(`${filename}: export a default Mighty model.`);
  for (const [start, end, replacement] of edits.reverse()) {
    source = source.slice(0, start) + replacement + source.slice(end);
  }
  return runtime + ' => ((Math, crypto, globalThis, self) => (() => {\n' +
    source + '\nreturn ' + result + ';\n})())(' +
    ['Math', 'crypto', 'globalThis', 'self'].map(key => runtime + '.' + key).join(', ') + ')';
}
