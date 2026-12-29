// Aba de configurações: opções do manifesto, validação do que a página envia e gravação com o editor simulado.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const OUT = process.env.LAUNCHER_TEST_OUT || path.resolve(__dirname, '../out');
const manifest = require('../package.json');
const { validateMessage } = require(path.join(OUT, 'history.js'));

const EMPTY_CACHE = { UNUSED_DAYS: 7, scanClaudeCache: async () => ({ places: [], unused: [] }), stillUnused: async () => true };

function fixture({ user = {}, project = {}, cache = EMPTY_CACHE, trash = async () => {}, choose = () => undefined, unregistered, extensionPath = path.resolve(__dirname, '..') } = {}) {
  const posted = [], updates = [], executed = [], errors = [], listeners = [], infos = [], warnings = [];
  const fail = { update: undefined };
  const properties = manifest.contributes.configuration.properties;
  const vscode = {
    ConfigurationTarget: { Global: 1 }, ProgressLocation: { Notification: 15 }, Uri: { file: (fsPath) => ({ fsPath }) },
    window: {
      showInformationMessage: async (message) => { infos.push(message); },
      showWarningMessage: async (message, ...rest) => { warnings.push(message); return choose(rest.at(-1)); },
      withProgress: async (_options, task) => task(),
      showErrorMessage: async (message) => { errors.push(message); } },
    commands: { executeCommand: async (...args) => { executed.push(args); } },
    workspace: {
      onDidChangeConfiguration: (fn) => { listeners.push(fn); return { dispose() {} }; },
      getConfiguration: (section) => ({
        inspect: (key) => ({ defaultValue: key === unregistered ? undefined : properties[`${section}.${key}`].default, globalValue: user[key], workspaceValue: project[key] }),
        update: async (key, value, target) => { if (fail.update) { throw fail.update; } updates.push([key, value, target]); user[key] = value; },
      }),
    },
  };
  const filename = path.join(OUT, 'settings-view.js'), module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports, Error,
    require: (id) => id === 'vscode' ? vscode : id === './claude-cache' ? cache : id === './remote' ? { deleteToTrash: (uri, recursive) => trash(uri.fsPath, recursive) } : id.startsWith('.') ? require(path.join(OUT, id)) : require(id) }, { filename });
  const controller = new module.exports.SettingsController({ id: 'pub.ext', extensionPath, packageJSON: manifest }, (message) => posted.push(JSON.parse(JSON.stringify(message))));
  const item = (key) => posted.at(-1).groups.flatMap((group) => group.items).find((entry) => entry.key === key);
  return { controller, posted, updates, executed, errors, listeners, infos, warnings, fail, item, groups: module.exports.SETTING_GROUPS };
}

test('a aba lista todas as opções do manifesto, com o valor do usuário e o aviso do projeto', async () => {
  const f = fixture({ user: { historyRetentionDays: 7 }, project: { historyRetentionDays: 90 } });
  assert.deepEqual([...f.groups].flatMap((group) => [...group.settings].map(([key]) => 'claudeCodeLauncher.' + key)).sort(),
    Object.keys(manifest.contributes.configuration.properties).sort());
  await f.controller.handle('settings.refresh');
  assert.deepEqual([f.item('historyRetentionDays').value, f.item('historyRetentionDays').overridden, f.item('historyRetentionDays').maximum], [7, true, 3650]);
  assert.deepEqual([f.item('inlineChanges').kind, f.item('inlineChanges').value, f.item('inlineChanges').overridden], ['toggle', true, false]);
  assert.deepEqual(f.item('language').options.map((option) => option.value), ['auto', 'en', 'pt-br']);
  assert.equal(f.item('orchestrator.cliPath').kind, 'editor');
});

test('as descrições seguem o idioma da interface, não o do editor, e toda opção tem texto nos dois', async (t) => {
  const i18n = require(path.join(OUT, 'i18n.js'));
  t.after(() => i18n.configureLanguage('pt-br'));
  for (const [language, file] of [['pt-br', '../package.nls.pt-br.json'], ['en', '../package.nls.json']]) {
    i18n.configureLanguage(language);
    const f = fixture(), texts = require(file);
    await f.controller.handle('settings.refresh');
    for (const { key, description, options } of f.posted.at(-1).groups.flatMap((group) => group.items)) {
      assert.ok(texts['config.' + key], key);
      assert.equal(description, texts['config.' + key]);
      for (const option of options ?? []) { assert.ok(option.description); assert.equal(option.description, texts['config.' + key + '.' + option.value]); }
    }
  }
  const unreadable = fixture({ extensionPath: path.join(OUT, 'inexistente') });
  await unreadable.controller.handle('settings.refresh');
  assert.equal(unreadable.item('language').description, manifest.contributes.configuration.properties['claudeCodeLauncher.language'].description);
});

test('só valores válidos de opções conhecidas são gravados, nas configurações do usuário', async () => {
  const f = fixture();
  for (const [key, text] of [['language', 'fr'], ['historyRetentionDays', '3651'], ['historyMaxStorageMB', '15'], ['historyRetentionDays', '-1'], ['historyRetentionDays', ''],
    ['inlineChanges', 'sim'], ['orchestrator.cliPath', '/tmp/x'], ['historyExcludedPatterns', '[]'], ['inexistente', 'true'], [undefined, 'true']]) {
    await f.controller.handle('settings.set', key, text);
  }
  assert.deepEqual(f.updates, []);
  await f.controller.handle('settings.set', 'inlineChanges', 'false');
  await f.controller.handle('settings.set', 'historyRetentionDays', '0');
  await f.controller.handle('settings.set', 'language', 'en');
  assert.deepEqual(f.updates, [['inlineChanges', false, 1], ['historyRetentionDays', 0, 1], ['language', 'en', 1]]);
  assert.equal(f.item('inlineChanges').value, false);
  f.fail.update = new Error('settings.json inválido');
  await f.controller.handle('settings.set', 'inlineChanges', 'true');
  assert.deepEqual(f.errors, ['Configurações: settings.json inválido']);
  assert.equal(f.item('inlineChanges').value, false, 'a página volta ao valor gravado');
});

test('uma opção que a janela ainda não registrou não é gravada e oferece recarregar', async () => {
  const f = fixture({ unregistered: 'defaultChat', choose: (action) => action });
  await f.controller.handle('settings.set', 'defaultChat', 'codex');
  await new Promise(setImmediate);
  assert.deepEqual([f.updates, f.errors, f.warnings.length], [[], [], 1]);
  assert.deepEqual(f.executed, [['workbench.action.reloadWindow']]);
});

test('a aba acompanha mudanças feitas fora dela e abre as configurações do editor', async () => {
  const f = fixture();
  f.listeners[0]({ affectsConfiguration: () => false });
  assert.equal(f.posted.length, 0);
  f.listeners[0]({ affectsConfiguration: (section) => section === 'claudeCodeLauncher' });
  assert.equal(f.posted.length, 1);
  await f.controller.handle('settings.open', 'orchestrator.cliPath');
  await f.controller.handle('settings.open', 'inexistente');
  assert.deepEqual(f.executed, [['workbench.action.openSettings', 'claudeCodeLauncher.orchestrator.cliPath'], ['workbench.action.openSettings', '@ext:pub.ext']]);
});

const claudeCache = require(path.join(OUT, 'claude-cache.js'));

test('o cache soma só as pastas descartáveis e separa as sessões inteiras sem uso', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-cache-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const env = { CLAUDE_CODE_TMPDIR: path.join(base, 'tmp'), CLAUDE_CONFIG_DIR: path.join(base, 'config'), LOCALAPPDATA: path.join(base, 'local'), XDG_CACHE_HOME: path.join(base, 'local') };
  const places = claudeCache.cachePlaces(env, process.platform, base, 1000);
  const temp = places[0].roots[0], config = env.CLAUDE_CONFIG_DIR;
  assert.ok(places.flatMap((place) => place.roots).every((root) => root.startsWith(base)));
  const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  const age = (target) => { if (fs.statSync(target).isDirectory()) { for (const name of fs.readdirSync(target)) { age(path.join(target, name)); } } fs.utimesSync(target, old, old); };
  const write = (file, size) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'x'.repeat(size)); return file; };
  write(path.join(temp, 'p', 'velha', 'scratchpad', 'a.txt'), 100); age(path.join(temp, 'p', 'velha'));
  // Um arquivo recente mantém a sessão inteira; uma pasta recente com arquivos de data antiga também.
  write(path.join(temp, 'p', 'mista', 'a.txt'), 10); age(path.join(temp, 'p', 'mista')); write(path.join(temp, 'p', 'mista', 'sub', 'b.txt'), 10);
  fs.utimesSync(write(path.join(temp, 'p', 'extraida', 'pacote.js'), 5), old, old);
  // Temporários antigos de uma conversa usada há pouco ou aberta agora também ficam.
  for (const session of ['conversa-ativa', 'aberta']) { write(path.join(temp, 'p', session, 'a.txt'), 20); age(path.join(temp, 'p', session)); }
  write(path.join(places[1].roots[0], 'proj', 'log.txt'), 7); age(places[1].roots[0]);
  write(path.join(config, 'shell-snapshots', 's.sh'), 3); age(path.join(config, 'shell-snapshots'));
  for (const kept of ['projects/p/conversa.jsonl', 'file-history/s/a@v1', 'plugins/cache/x/y', '.credentials.json', 'settings.json', 'plans/p.md']) { write(path.join(config, kept), 1000); }
  age(path.join(config, 'projects')); write(path.join(config, 'projects', 'p', 'conversa-ativa.jsonl'), 1); write(path.join(config, 'sessions', '123.json'), 0); fs.writeFileSync(path.join(config, 'sessions', '123.json'), JSON.stringify({ pid: 123, sessionId: 'aberta' }));
  age(path.join(config, 'file-history')); age(path.join(config, 'plugins'));
  age(write(path.join(base, '.codex/cache/old'), 10));
  write(path.join(base, '.codex/models_cache.json'), 4);
  write(path.join(base, '.codex/sessions/private'), 100);
  const report = await claudeCache.scanClaudeCache(places, Date.now(), config);
  assert.deepEqual(report.places.map((place) => place.bytes), [165, 7, 3, 14]);
  assert.deepEqual(report.unused.map((item) => [path.relative(base, item.path), item.bytes]).sort(), [
    [path.relative(base, path.join(temp, 'p', 'velha')), 100], [path.relative(base, path.join(places[1].roots[0], 'proj')), 7],
    [path.relative(base, path.join(config, 'shell-snapshots', 's.sh')), 3]].sort());
  assert.equal(await claudeCache.stillUnused(path.join(temp, 'p', 'velha'), Date.now(), config), true);
  assert.equal(await claudeCache.stillUnused(path.join(temp, 'p', 'conversa-ativa'), Date.now(), config), false);
  assert.equal(await claudeCache.stillUnused(path.join(temp, 'p', 'mista'), Date.now(), config), false);
  assert.equal(await claudeCache.stillUnused(path.join(temp, 'sumiu'), Date.now(), config), false, 'na dúvida, mantém');
  // A pasta da sessão ao lado da conversa também conta como uso.
  fs.mkdirSync(path.join(config, 'projects', 'p', 'velha'));
  assert.equal(await claudeCache.stillUnused(path.join(temp, 'p', 'velha'), Date.now(), config), false);
});

test('limpar o cache exige confirmação, confere cada item de novo e segue depois de uma falha', async () => {
  const unused = ['a', 'em-uso', 'travado', 'b'].map((name) => ({ path: name, bytes: 1024 * 1024 }));
  const cache = { UNUSED_DAYS: 7, stillUnused: async (item) => item !== 'em-uso', scanClaudeCache: async () => ({ places: [{ label: 'Logs do Claude Code', bytes: 5 * 1024 * 1024 }], unused }) };
  const trashed = [], trash = async (item, recursive) => { if (item === 'travado') { throw new Error('em uso'); } trashed.push([item, recursive]); };
  const refused = fixture({ cache, trash });
  await refused.controller.handle('settings.clearCache');
  assert.deepEqual([trashed, refused.warnings, refused.infos], [[], ['Limpar 4 MB do cache do Claude?'], []]);
  assert.deepEqual([refused.posted.at(-1).cache.total, refused.posted.at(-1).cache.unused, refused.posted.at(-1).cache.clearing], ['5 MB', '4 MB', false]);
  const f = fixture({ cache, trash, choose: (action) => action });
  await f.controller.handle('settings.clearCache');
  assert.deepEqual(trashed, [['a', true], ['b', true]]);
  assert.deepEqual(f.infos, ['2 MB do cache do Claude foram para a lixeira. O espaço só é liberado quando você a esvaziar.']);
  assert.equal(f.warnings.at(-1), 'Itens do cache que não puderam ser movidos: 1. em uso');
  const empty = fixture();
  await empty.controller.handle('settings.refresh');
  assert.equal(empty.posted[0].cache, undefined, 'a aba aparece antes de a medição terminar');
  assert.equal(empty.posted.at(-1).cache.unused, undefined);
  await empty.controller.handle('settings.clearCache');
  assert.deepEqual(empty.warnings, [], 'sem nada para limpar, não pergunta');
});

test('o disco vira quatro fatias que somam o total, com a porcentagem de cada uma', async () => {
  const GB = 1024 ** 3, parts = async (bytes, disk) => {
    const f = fixture({ cache: { ...EMPTY_CACHE, scanClaudeCache: async () => ({ places: [{ label: 'Logs do Claude Code', bytes }], unused: [], disk }) } });
    await f.controller.handle('settings.refresh');
    return f.posted.at(-1).cache.disk;
  };
  const disk = await parts(5 * GB, { total: 200 * GB, free: 50 * GB });
  assert.equal(disk.total, '200 GB');
  assert.deepEqual(disk.parts.map(({ id, percent, size }) => [id, percent, size]), [['claude', '2,5%', '5 GB'], ['codex', '0%', '0 KB'], ['other', '72,5%', '145 GB'], ['free', '25%', '50 GB']]);
  assert.equal(disk.parts.reduce((sum, { share }) => sum + share, 0), 1);
  assert.equal((await parts(1024, { total: 200 * GB, free: 50 * GB })).parts[0].percent, 'menos de 0,1%');
  assert.equal((await parts(0, { total: 200 * GB, free: 200 * GB })).parts[0].percent, '0%');
  assert.equal(await parts(5 * GB, undefined), undefined, 'sem o tamanho do disco, sem gráfico');
  const real = (await claudeCache.scanClaudeCache([], Date.now(), os.tmpdir())).disk;
  assert.ok(real.total > 0 && real.free >= 0 && real.free <= real.total);
  assert.equal((await claudeCache.scanClaudeCache([], Date.now(), path.join(os.tmpdir(), 'inexistente-launcher'))).disk, undefined);
});

test('os comandos que a página envia passam pelo filtro da view, e a aba é a última', () => {
  const media = (name) => fs.readFileSync(path.resolve(__dirname, '../media', name), 'utf8');
  const sent = new Set([...media('settings.js').matchAll(/'(settings\.\w+)'/g)].map((match) => match[1]));
  assert.deepEqual([...sent].sort(), ['settings.clearCache', 'settings.open', 'settings.set']);
  for (const command of [...sent, 'settings.refresh']) { assert.ok(validateMessage({ command, key: 'language', text: 'en' }, 'home'), command); }
  const tabs = [...media('home.js').matchAll(/^\t\t\['(\w+)', t\(/gm)].map((match) => match[1]);
  assert.equal(tabs.at(-1), 'settings');
});
