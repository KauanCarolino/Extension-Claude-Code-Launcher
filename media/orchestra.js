// Aba do orquestrador, desenhada dentro da view do launcher. A página só envia o pedido e os cliques:
// quem planeja, edita, commita, testa e abre o PR é a CLI `orquestra`, num processo da extensão.
// Tudo é montado com textContent: nada vindo de um job (pedido, plano, saída do teste) vira HTML.
(function () {
	const { t, plural, locale } = window.launcherL10n;
	const MAX_REQUEST = 8000;
	/** O mesmo teto da CLI e da extensão. */
	const MAX_CONTEXT_FILES = 10;
	const STATES = {
		planning: t('planejando'),
		running: t('executando'),
		blocked_quota: t('pausado: cota'),
		blocked_test: t('teste falhou'),
		needs_human: t('precisa de você'),
		passed: t('teste passou'),
		pr_open: t('PR aberto'),
	};
	const ROUTES = { cheap: t('caminho curto'), full: t('caminho completo') };
	// Escolhas da página que sobrevivem aos redesenhos (o log chega linha a linha).
	let provider = '';
	const expanded = new Set();
	let lastFirstId = null;
	/** "Abrir PR no final", por plano: cada card decide o seu. */
	const wantPr = new Map();
	/** Caixa de "pedir mudanças" aberta, por job. */
	const replanOpen = new Set();
	/** Estado do último desenho completo, sem o log: igual a ele, só o log muda e as caixas de texto ficam intactas. */
	let lastStructure = null;
	let announcements = null;
	let lastAnnouncement = null;

	function structureKey(state) {
		if (!state) { return null; }
		const running = state.running ? { label: state.running.label, kind: state.running.kind, jobId: state.running.jobId,
			startedAt: state.running.startedAt, stopping: state.running.stopping } : null;
		return JSON.stringify(Object.assign({}, state, { running }));
	}

	/**
	 * Atualização rápida: durante uma execução, cada linha de log chega num estado novo. Quando só o log mudou,
	 * ele é trocado no lugar, e o que a pessoa digita (com acento composto, desfazer, rolagem) não é recriado.
	 */
	window.patchOrchestra = function (host, state) {
		if (!state || lastStructure === null || structureKey(state) !== lastStructure) { return false; }
		const log = host.querySelector('.oq-log');
		if (state.running && log) { log.textContent = state.running.log.length ? state.running.log.join('\n') : t('Iniciando…'); }
		return true;
	};

	/** Memória da página (vscode.setState, pela home.js): o rascunho sobrevive a fechar e abrir a view. */
	/** @type {WebviewStore} */
	let memo = { get: () => undefined, set: () => {} };

	function el(tag, cls, text) {
		const n = document.createElement(tag);
		if (cls) { n.className = cls; }
		if (text !== undefined && text !== null) { n.textContent = text; }
		return n;
	}

	function icon(name) {
		const n = el('span', 'codicon codicon-' + name);
		n.setAttribute('aria-hidden', 'true');
		return n;
	}

	function btn(cls, iconName, label, onClick, disabled) {
		const b = el('button', cls);
		b.type = 'button';
		if (iconName) { b.append(icon(iconName)); }
		if (label) { b.append(el('span', null, label)); }
		b.disabled = !!disabled;
		b.addEventListener('click', (event) => { event.stopPropagation(); onClick(); });
		return b;
	}

	function iconBtn(iconName, title, onClick, disabled) {
		const b = btn('sk-icon-btn', iconName, null, onClick, disabled);
		b.title = title;
		b.setAttribute('aria-label', title);
		return b;
	}

	function duration(ms) {
		const s = Math.max(0, Math.round(ms / 1000));
		if (s < 60) { return s + 's'; }
		const m = Math.floor(s / 60);
		if (m < 60) { return m + 'm' + String(s % 60).padStart(2, '0') + 's'; }
		return Math.floor(m / 60) + 'h' + String(m % 60).padStart(2, '0') + 'm';
	}

	const compact = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 });
	function tokens(n) { return compact.format(n || 0); }

	/** Rascunho guardado por chave (`draft`, `reply:<id>`, `replan:<id>`). */
	function draftOf(key) { const v = memo.get(key); return typeof v === 'string' ? v : ''; }
	function setDraft(key, value) { memo.set(key, value ? value.slice(0, MAX_REQUEST) : undefined); }

	/**
	 * Envios que esperam a CLI, guardados com os rascunhos: a view é recriada quando some, e um texto que a CLI já
	 * usou não pode voltar para a caixa. `plan`: o `seq` do último resultado no envio e o texto enviado; só ele sai
	 * da caixa, e só quando um job nasce dele. `sent`: respostas e pedidos de mudança, por chave do rascunho, com o
	 * `updatedAt` do job no envio; o texto sai quando a CLI grava o job de novo, e fica se ela recusou (árvore suja, lock).
	 */
	function pending() {
		const v = memo.get('pending');
		const copy = v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : {};
		return { plan: copy.plan || null, sent: copy.sent && typeof copy.sent === 'object' ? copy.sent : {} };
	}
	function setPending(wait) { memo.set('pending', wait.plan || Object.keys(wait.sent).length ? wait : undefined); }
	function remember(key, job) {
		const wait = pending();
		wait.sent[key] = { id: job.id, updatedAt: job.updatedAt, started: false, at: Date.now() };
		setPending(wait);
	}

	// O tempo da ação em andamento anda sozinho, sem esperar uma linha nova de log.
	setInterval(() => {
		document.querySelectorAll('.oq-elapsed').forEach((node) => {
			const started = Number(/** @type {HTMLElement} */ (node).dataset.started);
			if (started) { node.textContent = duration(Date.now() - started); }
		});
	}, 1000);

	/** Desenha a aba em `host`. `send(command, extra)` fala com a extensão; `store` guarda rascunhos. */
	window.renderOrchestra = function (host, state, send, store) {
		if (store) { memo = store; }
		lastStructure = structureKey(state);
		const wrap = el('div', 'oq');
		host.append(wrap);
		if (!state) { wrap.append(el('div', 'sk-empty', t('Carregando…'))); return; }
		// Esta região só muda com o resumo das tarefas, nunca com linhas de log.
		if (!announcements) {
			announcements = el('div', 'oq-announcements');
			announcements.setAttribute('role', 'status');
			announcements.setAttribute('aria-live', 'polite');
			announcements.setAttribute('aria-atomic', 'true');
		}
		wrap.append(announcements);
		const announcement = (state.running ? (state.running.stopping ? t('Parando…') : state.running.label) + '. ' : '') + state.jobs.map((job) => [job.request.split('\n')[0], ...jobProgress(job, state),
			job.hint || job.reason || '', job.lastTest ? testText(job.lastTest) : '',
			job.planConfirmed ? reviewStatus(job) : '', job.resumeAt ? resumeText(job.resumeAt, state.autoResume !== false) : '',
			job.review && job.review.current ? job.review.problems.join('; ') : '', job.prError || ''].filter(Boolean).join('. ')).join('\n');
		if (announcement !== lastAnnouncement) { announcements.textContent = announcement; lastAnnouncement = announcement; }
		const wait = pending();
		const before = JSON.stringify(wait);
		// Resposta do último "Planejar": com job criado, o pedido sai da caixa; sem job, ele fica para tentar de novo.
		const outcome = state.planOutcome ? state.planOutcome.seq : 0;
		if (wait.plan && outcome > wait.plan.seq) {
			if (state.planOutcome.created && draftOf('draft') === wait.plan.text) { setDraft('draft', ''); }
			wait.plan = null;
		} else if (wait.plan && outcome < wait.plan.seq) {
			// A extensão recomeçou a contagem (a janela recarregou): esse envio não tem mais resposta.
			wait.plan = null;
		}
		for (const [key, sent] of Object.entries(wait.sent)) {
			const job = state.jobs.find((j) => j.id === sent.id);
			if (state.running && state.running.jobId === sent.id) {
				// A CLI ainda trabalha nesse job: ela grava o job no meio (antes do planner), então ainda não dá para saber.
				sent.started = true;
				continue;
			}
			if (!job || job.updatedAt !== sent.updatedAt) {
				// Pedido de mudança sem plano novo (cota, plano inválido): o plano anterior voltou, e o texto fica para pedir de novo.
				const unapplied = job && key.startsWith('replan:') && !job.planConfirmed && job.goal !== undefined && !!job.reasonCode && job.reasonCode !== 'questions';
				if (job && !unapplied) {
					setDraft(key, '');
					if (key.startsWith('replan:')) { replanOpen.delete(job.id); }
				}
				delete wait.sent[key];
			} else if (!state.running && (sent.started || Date.now() - sent.at > 5000)) {
				// Terminou sem gravar, ou nunca começou (outra ação rodava): o texto continua na caixa.
				delete wait.sent[key];
			} else if (state.running) {
				sent.started = true;
			}
		}
		if (JSON.stringify(wait) !== before) { setPending(wait); }
		const busy = !!state.running;
		if (state.folders.length > 1) { wrap.append(folderPicker(state, send, busy)); }
		const nav = el('div', 'oq-nav');
		nav.setAttribute('aria-label', t('Seções do orquestrador'));
		const tasks = el('div', 'oq');
		const config = configuration(state, send, busy);
		const tasksButton = btn('btn-ghost btn-sm', 'list-unordered', t('Tarefas'), () => select(false));
		const configButton = btn('btn-ghost btn-sm', 'gear', t('Configurações do orquestrador'), () => select(true));
		tasksButton.setAttribute('aria-controls', 'oq-tasks');
		configButton.setAttribute('aria-controls', 'oq-config');
		tasks.id = 'oq-tasks';
		config.id = 'oq-config';
		function select(showConfig) {
			tasks.hidden = showConfig;
			config.hidden = !showConfig;
			tasksButton.setAttribute('aria-pressed', String(!showConfig));
			configButton.setAttribute('aria-pressed', String(showConfig));
			memo.set('showConfig', showConfig ? true : undefined);
		}
		nav.append(tasksButton, configButton);
		wrap.append(nav, tasks, config);
		select(memo.get('showConfig') === true);
		const intro = el('header', 'oq-intro');
		intro.append(el('h2', 'oq-title', t('Tarefas')),
			el('p', 'oq-tip', t('Descreva uma mudança e acompanhe do plano ao resultado.')));
		tasks.append(intro);
		if (!state.hasFolder) {
			tasks.append(emptyState('folder', t('Abra uma pasta'), t('O orquestrador trabalha num repositório git aberto no editor.')));
			return;
		}
		if (!state.hasProject && !state.jobs.length && state.project) {
			const notice = el('aside', 'oq-setup-notice');
			notice.dataset.focusKey = 'oq-setup-notice';
			notice.append(el('span', null, t('Você pode começar com os padrões: teste {0}; branch base {1}.', configTestText(state.project.test), String(state.project.baseBranch ?? 'main'))),
				btn('btn-secondary btn-sm', 'gear', t('Revisar configurações'), () => select(true)));
			tasks.append(notice);
		}
		if (!state.cli.found) {
			const box = emptyState('rocket', t('CLI orquestra não encontrada'),
				t('A CLI vem com a extensão. Se ela não aparece, confira o caminho na configuração (ele precisa existir) ou deixe-a vazia; em desenvolvimento, rode npm run compile.'));
			box.append(btn('btn-secondary', 'gear', t('Abrir configuração'), () => send('orchestra.settings')));
			tasks.append(box);
			return;
		}
		tasks.append(providerBar(state, send), requestForm(state, send, busy));
		if (state.running) { tasks.append(runningBox(state.running, send)); }
		if (state.lastError && !state.running) {
			const err = el('div', 'oq-error');
			err.append(icon('error'), el('span', null, state.lastError));
			tasks.append(err);
		}
		tasks.append(jobList(state, send, busy));
	};

	const MODEL_ROUTES = [
		['plan', t('Planejamento'), t('Modelo que cria e ajusta o plano')],
		['cheap', t('Passos curtos'), t('Tarefas simples de baixo risco')],
		['full', t('Passos completos'), t('Tarefas maiores ou de maior risco')],
		['repair', t('Reparos'), t('Correções após falhas nos testes')],
		['review', t('Revisão'), t('Modelo que revisa o branch depois do teste verde; vazio usa o do planejamento')],
	];
	/** Valor do item "Outro modelo…" no seletor do Codex: nunca é um nome de modelo válido (começa com espaço). */
	const CODEX_OTHER = ' other';
	const PROVIDER_IDS = ['claude', 'codex'];
	const PROVIDER_NAMES = { claude: 'Claude', codex: 'Codex' };
	const CLAUDE_TIERS = [['haiku', 'Haiku'], ['sonnet', 'Sonnet'], ['opus', 'Opus']];
	/** O mesmo formato que a CLI aceita em `models` (orchestrator/src/project.ts). */
	const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/;
	const MAX_TIMEOUT_SEC = 86400;
	const LANGUAGE_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ()._-]{1,39}$/u;
	function configTestText(value) {
		return Array.isArray(value) ? value.map((arg) => /^[A-Za-z0-9_./:-]+$/.test(arg) ? arg : "'" + arg.replace(/'/g, "'\"'\"'") + "'").join(' ') : String(value ?? 'npm test');
	}
	/** Aba de modelos aberta nas configurações; vazia segue o provedor padrão. */
	let modelTab = '';

	/** Valores do formulário, todos como texto e na mesma ordem: assim rascunho e arquivo se comparam com JSON. */
	function formValues(source) {
		const s = source && typeof source === 'object' ? source : {};
		const routes = (models) => Object.fromEntries(MODEL_ROUTES.map(([key]) => [key, String((models && models[key]) || '').trim()]));
		return {
			claude: routes(s.claude), codex: routes(s.codex),
			test: configTestText(s.test), baseBranch: String(s.baseBranch ?? 'main'), language: String(s.language ?? '').trim(),
			defaultProvider: s.defaultProvider === 'codex' ? 'codex' : 'claude',
			modelTimeoutSec: String(s.modelTimeoutSec ?? 1800).trim(),
			maxRepairCycles: String(s.maxRepairCycles ?? 2).trim(),
			review: String(s.review === true || s.review === 'true'),
			worktree: String(s.worktree === true || s.worktree === 'true'),
		};
	}

	function projectValues(project) {
		const models = project.models && typeof project.models === 'object' ? project.models : {};
		return formValues({ test: project.test, baseBranch: project.baseBranch, language: project.language, claude: models.claude, codex: models.codex, defaultProvider: project.defaultProvider,
			modelTimeoutSec: project.modelTimeoutSec, maxRepairCycles: project.maxRepairCycles, review: project.review, worktree: project.worktree });
	}

	function sameValues(a, b) { return JSON.stringify(formValues(a)) === JSON.stringify(formValues(b)); }

	/** Erros por campo (`modelTimeoutSec`, `codex:plan`…), com as mesmas regras da extensão e da CLI. */
	function fieldErrors(values, current) {
		const errors = {};
		if (!values.test.trim()) { errors.test = t('Informe o comando que verifica o projeto.'); }
		if (!values.baseBranch.trim()) { errors.baseBranch = t('Informe a branch de onde as tarefas devem partir.'); }
		if ((values.language || (current && current.language)) && !LANGUAGE_NAME.test(values.language)) {
			errors.language = t('Informe um idioma de 2 a 40 caracteres, como Português ou English.');
		}
		const timeout = String(values.modelTimeoutSec).trim();
		if (!/^\d+$/.test(timeout) || Number(timeout) < 1 || Number(timeout) > MAX_TIMEOUT_SEC) {
			errors.modelTimeoutSec = t('Use um número inteiro de 1 a {0}.', String(MAX_TIMEOUT_SEC));
		}
		for (const id of PROVIDER_IDS) {
			for (const [key] of MODEL_ROUTES) {
				const name = String(values[id][key]).trim();
				if (name && !MODEL_NAME.test(name)) { errors[id + ':' + key] = t('Nome de modelo inválido: use letras, números e . _ : / - [ ], sem espaços.'); }
			}
		}
		return errors;
	}

	function configuration(state, send, busy) {
		const panel = el('div', 'oq oq-settings');
		const project = el('section', 'oq-form oq-settings-section');
		project.append(el('h3', 'oq-questions-title', t('Configuração inicial')));
		if (state.hasFolder) {
			if (state.projectError) { project.append(el('p', 'oq-error', state.projectError)); }
			if (state.project) { project.append(projectSettings(state, send, busy, redraw)); }
			const file = el('div', 'oq-config-group');
			file.append(el('p', 'oq-tip', t('Permissões, preparo e pull request também podem ser ajustados no JSON do projeto.')));
			const actions = el('div', 'oq-form-actions');
			const label = state.hasProject ? t('Abrir configuração do projeto') : t('Criar configuração do projeto');
			actions.append(btn('btn-secondary btn-sm', 'file-code', label, () => send('orchestra.createProject'), busy));
			file.append(actions);
			project.append(file);
		} else {
			project.append(el('p', 'oq-tip', t('Abra uma pasta para configurar o projeto.')));
		}
		const local = el('section', 'oq-form oq-settings-section');
		const actions = el('div', 'oq-form-actions');
		actions.append(btn('btn-secondary btn-sm', 'gear', t('Abrir configuração'), () => send('orchestra.settings')));
		local.append(el('h3', 'oq-questions-title', t('Caminho da CLI')),
			el('p', 'oq-tip', t('Deixe o caminho vazio para usar a CLI incluída na extensão.')), actions);
		panel.append(project, local);
		/** Descartar volta ao arquivo: o painel é refeito no lugar, sem esperar um estado novo da extensão. */
		function redraw() {
			const fresh = configuration(state, send, busy);
			fresh.id = panel.id;
			fresh.hidden = panel.hidden;
			panel.replaceWith(fresh);
		}
		return panel;
	}

	/**
	 * Provedor, modelos por etapa e limites, gravados em `.orquestra/project.json` pela extensão. O rascunho fica na
	 * memória da página até o arquivo trazer os mesmos valores; "Salvar" só liga com mudança e sem campo inválido.
	 */
	function projectSettings(state, send, busy, redraw) {
		const box = el('div', 'oq-form');
		const draftKey = 'projectDraft:' + state.folderIndex;
		const savingKey = 'projectSaving:' + state.folderIndex;
		const savedKey = 'projectSavedAt:' + state.folderIndex;
		/** Etapas do Codex com "Outro modelo…" escolhido e o nome ainda por digitar: a página redesenha a cada atualização. */
		const otherKey = 'codexOther:' + state.folderIndex;
		const otherRoutes = () => { const list = memo.get(otherKey); return Array.isArray(list) ? list : []; };
		const current = projectValues(state.project);
		const saving = memo.get(savingKey);
		if (saving && state.hasProject && !state.projectError && sameValues(saving, current)) {
			// O arquivo voltou com o que foi enviado: a gravação deu certo.
			memo.set(savingKey, undefined);
			memo.set(savedKey, { at: Date.now(), values: saving });
		}
		/** @type {any} */
		let saved = memo.get(draftKey);
		// Rascunho do formato antigo (sem modelos por provedor) ou igual ao arquivo: não há nada pendente.
		if (saved && (typeof saved !== 'object' || typeof saved.claude !== 'object' || typeof saved.codex !== 'object' || sameValues(saved, current))) {
			memo.set(draftKey, undefined); saved = undefined;
		}
		const values = saved ? formValues({ ...current, ...saved }) : formValues(current);
		const confirmation = memo.get(savedKey);
		const justSaved = confirmation && Date.now() - confirmation.at < 60000 && state.hasProject
			&& !state.projectError && sameValues(confirmation.values, current);
		if (confirmation && !justSaved) { memo.set(savedKey, undefined); }
		if (!PROVIDER_IDS.includes(modelTab)) { modelTab = values.defaultProvider; }

		/** @type {Array<{ id: string, name: string, description?: string }>} */
		const codexModels = Array.isArray(state.codexModels) ? state.codexModels.filter((m) => m && typeof m.id === 'string' && MODEL_NAME.test(m.id) && typeof m.name === 'string') : [];
		const inputs = new Map();
		const errorNodes = new Map();
		function errorFor(key, input) {
			const node = el('span', 'oq-field-error');
			node.id = 'oq-error-' + key.replace(':', '-');
			node.dataset.focusKey = node.id;
			node.setAttribute('role', 'alert');
			node.hidden = true;
			input.setAttribute('aria-describedby', node.id);
			inputs.set(key, input); errorNodes.set(key, node);
			return node;
		}
		function changed() {
			memo.set(draftKey, values);
			memo.set(savedKey, undefined);
			refresh();
		}

		if (!state.hasProject) {
			box.append(el('p', 'oq-tip', t('Estes são os padrões efetivos. Salvar alterações cria .orquestra/project.json. Você pode continuar com os padrões.')));
		}
		for (const [key, label, hint] of [
			['test', t('Comando de teste'), t('Comando que verifica se a mudança funciona, como npm test.')],
			['baseBranch', t('Branch base'), t('Branch de onde as novas tarefas devem partir, como main.')],
			['language', t('Idioma do planejamento'), t('Use Português, English ou outro idioma. Vazio mantém a escolha automática quando não há idioma configurado.')],
		]) {
			const row = el('label', 'oq-config-field');
			const input = el('input', 'oq-request oq-config-input');
			input.type = 'text'; input.value = values[key]; input.disabled = busy;
			input.dataset.focusKey = 'oq-' + key;
			input.spellcheck = false;
			input.addEventListener('input', () => { values[key] = input.value; changed(); });
			row.append(el('span', 'oq-questions-title', label), el('span', 'oq-tip', hint), input, errorFor(key, input));
			box.append(row);
		}

		// Provedor primeiro: ele decide quais modelos a pessoa está vendo logo abaixo.
		const providerRow = el('label', 'oq-config-field');
		providerRow.append(el('span', 'oq-questions-title', t('Provedor padrão')),
			el('span', 'oq-tip', t('Usado nas tarefas que não escolhem outro provedor.')));
		const providerSelect = el('select', 'oq-select');
		for (const id of PROVIDER_IDS) {
			const option = el('option', null, PROVIDER_NAMES[id]);
			option.value = id; providerSelect.append(option);
		}
		providerSelect.value = values.defaultProvider;
		providerSelect.dataset.focusKey = 'oq-defaultProvider';
		providerSelect.disabled = busy;
		providerSelect.addEventListener('change', () => {
			values.defaultProvider = providerSelect.value;
			showTab(values.defaultProvider);
			changed();
		});
		providerRow.append(providerSelect);
		box.append(providerRow);

		const advanced = el('details', 'oq-advanced');
		advanced.dataset.focusKey = 'oq-advanced';
		advanced.open = memo.get('projectAdvanced:' + state.folderIndex) === true;
		advanced.addEventListener('toggle', () => memo.set('projectAdvanced:' + state.folderIndex, advanced.open));
		advanced.append(el('summary', 'oq-questions-title', t('Avançado')));
		box.append(advanced);
		const models = el('div', 'oq-config-group');
		models.append(el('span', 'oq-questions-title', t('Modelos por etapa')),
			el('p', 'oq-tip', t('Cada provedor tem os seus. Etapa sem modelo usa o padrão da CLI do provedor.')));
		const tabs = el('div', 'oq-tabs');
		tabs.setAttribute('role', 'group');
		tabs.setAttribute('aria-label', t('Provedor dos modelos'));
		const tabButtons = {};
		const groups = {};
		for (const id of PROVIDER_IDS) {
			tabButtons[id] = btn('btn-ghost btn-sm', null, PROVIDER_NAMES[id], () => showTab(id));
			tabButtons[id].dataset.focusKey = 'oq-model-tab-' + id;
			tabs.append(tabButtons[id]);
			groups[id] = el('div', 'oq-form');
		}
		models.append(tabs);
		for (const [key, label, hint] of MODEL_ROUTES) {
			// Claude: os níveis que o CLI entende. Um nome exato vindo do arquivo continua na lista até ser trocado.
			const claudeRow = el('label', 'oq-config-field');
			claudeRow.append(el('span', 'oq-questions-title', label), el('span', 'oq-tip', hint));
			const modelSelect = el('select', 'oq-select');
			for (const [model, name] of [['', t('Padrão da CLI')], ...CLAUDE_TIERS]) {
				const option = el('option', null, name);
				option.value = model; modelSelect.append(option);
			}
			if (values.claude[key] && !CLAUDE_TIERS.some(([tier]) => tier === values.claude[key])) {
				const custom = el('option', null, values.claude[key]);
				custom.value = values.claude[key]; modelSelect.append(custom);
			}
			modelSelect.value = values.claude[key];
			modelSelect.dataset.focusKey = 'oq-model-' + key;
			modelSelect.disabled = busy;
			modelSelect.addEventListener('change', () => { values.claude[key] = modelSelect.value; changed(); });
			claudeRow.append(modelSelect);
			groups.claude.append(claudeRow);

			// Codex: a lista que o próprio Codex mostra para a conta (o cache dele), mais "Outro modelo…" para um
			// nome digitado. Sem o cache (Codex nunca aberto), só o campo de texto, conferido com a regra da CLI.
			const codexRow = el('label', 'oq-config-field');
			codexRow.append(el('span', 'oq-questions-title', label), el('span', 'oq-tip', hint));
			const modelInput = el('input', 'oq-request oq-config-input');
			modelInput.type = 'text';
			modelInput.value = values.codex[key];
			modelInput.placeholder = codexModels.length ? t('Nome do modelo') : t('Padrão da CLI');
			modelInput.maxLength = 100;
			modelInput.spellcheck = false;
			modelInput.autocomplete = 'off';
			modelInput.dataset.focusKey = 'oq-codex-model-' + key;
			modelInput.disabled = busy;
			modelInput.addEventListener('input', () => { values.codex[key] = modelInput.value; changed(); });
			if (codexModels.length) {
				const codexSelect = el('select', 'oq-select');
				const listed = codexModels.some((model) => model.id === values.codex[key]);
				for (const [model, name, description] of [['', t('Padrão da CLI'), ''], ...codexModels.map((m) => [m.id, m.name, m.description || '']), [CODEX_OTHER, t('Outro modelo…'), '']]) {
					const option = el('option', null, name);
					option.value = model;
					if (description) { option.title = description; }
					codexSelect.append(option);
				}
				codexSelect.value = listed ? values.codex[key] : (values.codex[key] || otherRoutes().includes(key)) ? CODEX_OTHER : '';
				codexSelect.dataset.focusKey = 'oq-codex-select-' + key;
				codexSelect.disabled = busy;
				// O campo de texto só aparece para um nome fora da lista: um que veio do arquivo, ou "Outro modelo…".
				modelInput.hidden = codexSelect.value !== CODEX_OTHER;
				codexSelect.addEventListener('change', () => {
					const other = codexSelect.value === CODEX_OTHER;
					modelInput.hidden = !other;
					values.codex[key] = other ? modelInput.value : codexSelect.value;
					const rest = otherRoutes().filter((route) => route !== key);
					memo.set(otherKey, other ? [...rest, key] : rest.length ? rest : undefined);
					changed();
					if (other) { modelInput.focus(); }
				});
				codexRow.append(codexSelect);
			}
			codexRow.append(modelInput, errorFor('codex:' + key, modelInput));
			groups.codex.append(codexRow);
		}
		for (const id of PROVIDER_IDS) { models.append(groups[id]); }
		advanced.append(models);
		function showTab(id) {
			modelTab = id;
			for (const other of PROVIDER_IDS) {
				groups[other].hidden = other !== id;
				tabButtons[other].setAttribute('aria-pressed', String(other === id));
			}
		}
		showTab(modelTab);

		const limits = el('div', 'oq-config-group');
		limits.append(el('span', 'oq-questions-title', t('Execução')));
		const timeoutRow = el('label', 'oq-config-field');
		timeoutRow.append(el('span', 'oq-questions-title', t('Tempo limite por chamada (segundos)')),
			el('span', 'oq-tip', t('Quanto uma chamada ao modelo pode durar antes de ser interrompida.')));
		const timeoutInput = el('input', 'oq-request oq-config-input');
		timeoutInput.type = 'number'; timeoutInput.min = '1'; timeoutInput.max = String(MAX_TIMEOUT_SEC); timeoutInput.step = '1';
		timeoutInput.inputMode = 'numeric';
		timeoutInput.value = values.modelTimeoutSec;
		timeoutInput.dataset.focusKey = 'oq-modelTimeoutSec';
		timeoutInput.disabled = busy;
		timeoutInput.addEventListener('input', () => { values.modelTimeoutSec = timeoutInput.value; changed(); });
		timeoutRow.append(timeoutInput, errorFor('modelTimeoutSec', timeoutInput));
		limits.append(timeoutRow);

		// A CLI aceita de 0 a 2: uma lista fechada não deixa digitar outro valor.
		const repairRow = el('label', 'oq-config-field');
		repairRow.append(el('span', 'oq-questions-title', t('Ciclos de reparo')),
			el('span', 'oq-tip', t('Quantas vezes tentar corrigir depois que o teste falha.')));
		const repairSelect = el('select', 'oq-select');
		for (const [count, name] of [['0', t('Nenhum')], ['1', '1'], ['2', '2']]) {
			const option = el('option', null, name);
			option.value = count; repairSelect.append(option);
		}
		repairSelect.value = values.maxRepairCycles;
		repairSelect.dataset.focusKey = 'oq-maxRepairCycles';
		repairSelect.disabled = busy;
		repairSelect.addEventListener('change', () => { values.maxRepairCycles = repairSelect.value; changed(); });
		repairRow.append(repairSelect);
		limits.append(repairRow);
		const toggles = [
			['review', t('Revisão cruzada'), t('Depois do teste verde, outro modelo revisa o branch. Isso usa chamadas adicionais e pode aumentar o custo. Problemas encontrados podem gerar reparos antes do PR.')],
			['worktree', t('Uma worktree por tarefa'), t('A tarefa roda numa pasta própria, fora da sua árvore: você continua trabalhando enquanto ela roda. Projetos com dependências precisam de "setup" (ex.: npm ci) no arquivo do projeto.')],
		];
		for (const [key, label, hint] of toggles) {
			const row = el('label', 'oq-check');
			const check = /** @type {HTMLInputElement} */ (el('input'));
			check.type = 'checkbox';
			check.checked = values[key] === 'true';
			check.dataset.focusKey = 'oq-' + key;
			check.disabled = busy;
			check.addEventListener('change', () => { values[key] = String(check.checked); changed(); });
			row.append(check, el('span', null, label));
			limits.append(row, el('span', 'oq-tip', hint));
		}
		advanced.append(limits);

		const actions = el('div', 'oq-form-actions oq-settings-actions');
		const save = btn('btn-primary btn-sm', 'save', t('Salvar configurações'), () => {
			if (Object.keys(fieldErrors(values, current)).length || sameValues(values, current)) { return; }
			const clean = formValues(values);
			const routes = (id) => Object.fromEntries(MODEL_ROUTES.map(([key]) => [key, clean[id][key]]));
			const essentials = {};
			for (const key of ['test', 'baseBranch', 'language']) {
				if (clean[key] !== current[key]) { essentials[key] = clean[key]; }
			}
			send('orchestra.saveProject', { text: JSON.stringify({ ...essentials, models: { claude: routes('claude'), codex: routes('codex') },
				defaultProvider: clean.defaultProvider, modelTimeoutSec: Number(clean.modelTimeoutSec), maxRepairCycles: Number(clean.maxRepairCycles),
				review: clean.review === 'true', worktree: clean.worktree === 'true' }) });
			memo.set(draftKey, values);
			memo.set(savingKey, clean);
		}, busy);
		const discard = btn('btn-secondary btn-sm', 'discard', t('Descartar alterações'), () => {
			memo.set(draftKey, undefined);
			memo.set(savingKey, undefined);
			memo.set(otherKey, undefined);
			modelTab = '';
			redraw();
		}, busy);
		const status = el('span', 'oq-note');
		status.setAttribute('role', 'status');
		status.dataset.focusKey = 'oq-settings-status';
		actions.append(save, discard, status);
		box.append(actions);

		function refresh() {
			const errors = fieldErrors(values, current);
			for (const [key, node] of errorNodes) {
				const message = errors[key] || '';
				node.textContent = message;
				node.hidden = !message;
				inputs.get(key).setAttribute('aria-invalid', String(!!message));
			}
			const invalid = Object.keys(errors).length > 0;
			const dirty = !sameValues(values, current);
			save.disabled = busy || invalid || !dirty;
			discard.hidden = !dirty;
			status.textContent = invalid ? t('Corrija os campos marcados para salvar.')
				: dirty ? t('Alterações não salvas.')
				: memo.get(savedKey) ? t('Configurações salvas. Faça commit de .orquestra/project.json antes da próxima tarefa.')
				: '';
		}
		refresh();
		return box;
	}

	function emptyState(iconName, title, text) {
		const box = el('div', 'empty-state');
		box.append(icon(iconName), el('p', 'empty-title', title), el('p', null, text));
		return box;
	}

	function folderPicker(state, send, busy) {
		const row = el('label', 'oq-field');
		row.append(el('span', 'oq-label', t('Pasta')));
		const select = el('select', 'oq-select');
		state.folders.forEach((name, index) => {
			const option = el('option', null, name);
			option.value = String(index);
			option.selected = index === state.folderIndex;
			select.append(option);
		});
		select.disabled = busy;
		select.addEventListener('change', () => send('orchestra.folder', { key: select.value }));
		row.append(select);
		return row;
	}

	function providerBar(state, send) {
		const bar = el('div', 'oq-providers');
		for (const [id, name] of [['claude', 'Claude'], ['codex', 'Codex'], ['gh', 'GitHub']]) {
			const status = state.providers && (id === 'gh' ? state.providers.gh : state.providers.providers.find((p) => p.id === id));
			const known = status && typeof status.ok === 'boolean';
			const text = known ? (status.ok ? t('Disponível') : t('Indisponível')) : (state.checkingProviders ? t('Em verificação') : t('Ainda não conferido'));
			const chip = el('details', 'oq-chip' + (known ? (status.ok ? ' ok' : ' off') : ''));
			const summary = el('summary', null, (known ? (status.ok ? '✓ ' : '✕ ') : '? ') + name + ': ' + text);
			summary.dataset.focusKey = 'oq-status-' + id;
			chip.append(summary, el('p', 'oq-provider-reason', known ? (status.reason || (status.ok ? t('Pronto') : t('Motivo não informado.'))) : t('Use Conferir de novo para consultar a disponibilidade.')));
			bar.append(chip);
		}
		bar.append(el('p', 'oq-provider-help', t('Basta Claude ou Codex disponível para tarefas locais. GitHub é opcional e necessário apenas para abrir PRs.')));
		const refresh = iconBtn(state.checkingProviders ? 'loading' : 'refresh', t('Conferir de novo'), () => send('orchestra.refresh', { key: 'providers' }), state.checkingProviders);
		if (state.checkingProviders) { refresh.querySelector('.codicon')?.classList.add('codicon-modifier-spin'); }
		bar.append(refresh);
		return bar;
	}

	/** Pedido com poucas palavras costuma virar plano genérico: um lembrete, não um bloqueio. */
	function vague(text) {
		const words = text.trim().split(/\s+/).filter(Boolean).length;
		return words > 0 && words < 5;
	}

	function unavailableForPlan(state) {
		const effective = provider || state.project?.defaultProvider || state.providers?.defaultProvider || 'claude';
		return state.providers && !state.providers.providers.find((p) => p.id === effective && p.ok) ? effective : null;
	}

	function requestForm(state, send, busy) {
		const form = el('div', 'oq-form oq-composer');
		const area = /** @type {HTMLTextAreaElement} */ (el('textarea', 'oq-request'));
		area.placeholder = t('O que você quer mudar? Ex.: corrigir a soma em math.js para o teste passar');
		area.value = draftOf('draft');
		area.maxLength = MAX_REQUEST;
		area.rows = 4;
		area.dataset.focusKey = 'oq-request';
		area.id = 'oq-request';
		const requestLabel = el('label', 'oq-questions-title', t('Pedido para o orquestrador'));
		requestLabel.setAttribute('for', area.id);
		area.setAttribute('aria-describedby', 'oq-request-note');
		const tip = el('p', 'oq-tip', t('Pedidos curtos viram planos genéricos. Diga quais arquivos mexer ou que resultado espera; se faltar algo, o planner pergunta.'));
		tip.hidden = !vague(area.value);
		const submit = () => {
			const text = draftOf('draft');
			if (busy || unavailableForPlan(state) || !text.trim()) { return; }
			// O pedido fica na caixa até a extensão dizer que um job nasceu dele.
			const wait = pending();
			wait.plan = { seq: state.planOutcome ? state.planOutcome.seq : 0, text };
			setPending(wait);
			send('orchestra.plan', { text, key: provider || undefined });
		};
		const exampleButtons = [];
		function updateDraft() {
			setDraft('draft', area.value);
			plan.disabled = busy || !!unavailableForPlan(state) || !area.value.trim();
			tip.hidden = !vague(area.value);
			for (const button of exampleButtons) { button.disabled = busy || area.value.length > 0; }
		}
		area.addEventListener('input', updateDraft);
		area.addEventListener('keydown', (event) => {
			if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); submit(); }
		});
		form.append(requestLabel, area, tip);
		if (!state.jobs.length) {
			const guide = el('section', 'oq-onboarding');
			guide.append(el('h3', 'oq-questions-title', t('Sua primeira tarefa')),
				el('p', 'oq-workflow', t('Descrever → Revisar plano → Executar → Conferir resultado')),
				el('p', 'oq-tip', t('Comece com um exemplo ou escreva seu pedido. Os exemplos só preenchem o campo vazio; nada é enviado.')));
			const examples = el('div', 'oq-examples');
			for (const text of [
				t('Corrija a soma em math.js e confira o resultado com os testes existentes.'),
				t('Atualize o README com instruções para instalar e executar o projeto.'),
				t('Melhore as mensagens de erro do formulário de login e explique como verificar.'),
			]) {
				const example = btn('btn-secondary oq-example', null, text, () => {
					if (busy || area.value.length || draftOf('draft').length) { return; }
					area.value = text;
					updateDraft();
					area.focus();
				}, busy || area.value.length > 0);
				example.dataset.focusKey = 'oq-example-' + exampleButtons.length;
				exampleButtons.push(example);
				examples.append(example);
			}
			guide.append(examples);
			form.append(guide);
		}
		form.append(contextBox(state, send));

		const options = el('div', 'oq-options');
		const label = el('label', 'oq-field');
		label.append(el('span', 'oq-label', t('Modelo')));
		const select = /** @type {HTMLSelectElement} */ (el('select', 'oq-select'));
		select.setAttribute('aria-label', t('Modelo da tarefa'));
		label.title = t('O modelo planeja e executa os passos. Se ele bater na cota, o outro assume.');
		const def = state.project?.defaultProvider || state.providers?.defaultProvider || 'claude';
		for (const [value, name] of [['', def ? t('Padrão ({0})', def) : t('Modelo padrão')], ['claude', 'Claude'], ['codex', 'Codex']]) {
			const option = el('option', null, name);
			option.value = value;
			option.selected = value === provider;
			select.append(option);
		}
		select.dataset.focusKey = 'oq-task-provider';
		select.value = provider;
		select.addEventListener('change', () => {
			provider = select.value;
			updateAvailability();
		});
		label.append(select);
		options.append(label);
		form.append(options);

		const actions = el('div', 'oq-form-actions');
		const plan = btn('btn-primary', 'sparkle', t('Gerar plano'), submit, busy || !!unavailableForPlan(state) || !area.value.trim());
		plan.title = 'Ctrl+Enter';
		const note = el('span', 'oq-note', t('Nada é editado antes de você confirmar o plano.'));
		note.id = 'oq-request-note';
		actions.append(plan, note);
		form.append(actions);
		const availability = el('p', 'oq-tip');
		availability.id = 'oq-plan-availability';
		availability.setAttribute('role', 'status');
		select.setAttribute('aria-describedby', availability.id);
		plan.setAttribute('aria-describedby', availability.id);
		function updateAvailability() {
			const blocked = unavailableForPlan(state);
			availability.textContent = blocked ? t('O provedor {0} está indisponível. Escolha outro modelo disponível ou use Conferir de novo. Seu rascunho foi mantido.', blocked) : '';
			availability.hidden = !blocked;
			plan.disabled = busy || !!blocked || !area.value.trim();
		}
		updateAvailability();
		form.append(availability);
		return form;
	}

	/**
	 * Arquivos de contexto do próximo pedido. A extensão abre o seletor e guarda os caminhos; a página só recebe
	 * os nomes e pede para tirar um pela posição.
	 */
	function contextBox(state, send) {
		const box = el('div', 'oq-context');
		const files = Array.isArray(state.contextFiles) ? state.contextFiles : [];
		files.forEach((file, index) => {
			const chip = el('span', 'oq-chip oq-context-file');
			chip.title = file.outside
				? t('Fora do repositório: o texto do arquivo vai inteiro para o planner.')
				: t('O planner lê o arquivo e o passa aos passos que precisam dele.');
			chip.append(icon(file.outside ? 'file-symlink-file' : 'file'), el('span', 'oq-context-name', file.name));
			chip.append(iconBtn('close', t('Tirar {0}', file.name), () => send('orchestra.detach', { key: String(index) })));
			box.append(chip);
		});
		const add = btn('btn-ghost btn-sm', 'file-add', t('Anexar arquivos'), () => send('orchestra.attach'), files.length >= MAX_CONTEXT_FILES);
		add.title = t('Arquivos que o planner lê antes de planejar: especificações, exemplos, anotações.');
		box.append(add);
		return box;
	}

	function runningBox(running, send) {
		const box = el('div', 'oq-running');
		const head = el('div', 'oq-running-head');
		const spin = icon('loading');
		spin.classList.add('codicon-modifier-spin');
		const elapsed = el('span', 'oq-elapsed muted', duration(Date.now() - running.startedAt));
		elapsed.dataset.started = String(running.startedAt);
		head.append(spin, el('span', 'oq-running-label', running.stopping ? t('Parando…') : running.label), elapsed);
		head.append(iconBtn('output', t('Ver log completo'), () => send('orchestra.log')));
		head.append(btn('btn-secondary btn-sm', 'debug-stop', t('Parar'), () => send('orchestra.stop'), running.stopping));
		box.append(head);
		const log = el('pre', 'oq-log');
		log.setAttribute('aria-live', 'off');
		log.textContent = running.log.length ? running.log.join('\n') : t('Iniciando…');
		box.append(disclosure('runningLog', t('Logs técnicos'), log));
		return box;
	}

	/** A execução atual prevalece sobre o estado salvo; teste verde e PR aberto são resultados concluídos. */
	function jobGroup(job, state) {
		if (state.running && state.running.jobId === job.id) { return 'active'; }
		if (job.state === 'passed' || job.state === 'pr_open') { return 'done'; }
		if (asking(job) || job.actions.includes('confirm') || ['needs_human', 'blocked_test'].includes(job.state)) { return 'waiting'; }
		if (job.state === 'blocked_quota') { return 'active'; }
		// Sem processo associado, uma execução salva precisa ser recuperada com as ações existentes.
		if (job.actions.includes('resume')) { return 'waiting'; }
		return 'active';
	}

	function jobList(state, send, busy) {
		const list = el('section', 'oq-jobs');
		list.append(el('h3', 'sk-group', t('Tarefas recentes')));
		const controls = el('div', 'oq-task-controls');
		const label = el('label', 'oq-label', t('Buscar por pedido ou objetivo'));
		const search = el('input', 'oq-request oq-task-search');
		search.type = 'search';
		search.id = 'oq-task-search';
		search.dataset.focusKey = 'oq-task-search';
		search.value = draftOf('taskSearch');
		label.setAttribute('for', search.id);
		search.setAttribute('aria-describedby', 'oq-task-scope');
		const scope = el('p', 'oq-tip', t('A busca cobre apenas as tarefas recentes carregadas (até 20). As contagens incluem todas elas.'));
		scope.id = 'oq-task-scope';
		const filters = el('div', 'oq-task-filters');
		filters.setAttribute('role', 'group');
		filters.setAttribute('aria-label', t('Filtrar tarefas'));
		const options = [['all', t('Todas')], ['active', t('Em andamento')], ['waiting', t('Aguardando ação')], ['done', t('Concluídas')]];
		let selected = options.some(([key]) => key === memo.get('taskFilter')) ? memo.get('taskFilter') : 'all';
		const buttons = [];
		for (const [key, title] of options) {
			const count = state.jobs.filter((job) => key === 'all' || jobGroup(job, state) === key).length;
			const button = btn('btn-secondary btn-sm', null, t('{0} ({1})', title, String(count)), () => {
				selected = key;
				memo.set('taskFilter', key);
				update();
			});
			button.dataset.focusKey = 'oq-task-filter:' + key;
			buttons.push([key, button]);
			filters.append(button);
		}
		const clear = btn('btn-ghost btn-sm', 'clear-all', t('Limpar filtros'), () => {
			search.value = '';
			selected = 'all';
			memo.set('taskSearch', undefined);
			memo.set('taskFilter', undefined);
			update();
			search.focus();
		});
		controls.append(label, search, scope, el('p', 'oq-tip', t('Em andamento inclui espera por cota. Aguardando ação reúne respostas, confirmação e recuperação. Concluídas inclui teste aprovado ou PR aberto.')), filters, clear);
		list.append(controls);
		const summary = el('p', 'oq-tip');
		summary.setAttribute('role', 'status');
		const empty = el('p', 'oq-task-empty');
		const pinned = el('p', 'oq-tip', t('A tarefa em execução permanece visível mesmo fora da busca ou do filtro.'));
		list.append(summary, empty, pinned);
		// Só a chegada de uma tarefa nova abre seu cartão, nunca a busca ou o filtro.
		if (state.jobs.length && state.jobs[0].id !== lastFirstId) {
			lastFirstId = state.jobs[0].id;
			expanded.add(lastFirstId);
		}
		const cards = state.jobs.map((job) => {
			const card = jobCard(job, state, send, busy);
			list.append(card);
			return [job, card];
		});
		function update() {
			const query = search.value.trim().toLocaleLowerCase(locale);
			let matches = 0;
			let extraRunning = false;
			for (const [job, card] of cards) {
				const match = (selected === 'all' || jobGroup(job, state) === selected)
					&& (job.request + '\n' + (job.goal || '')).toLocaleLowerCase(locale).includes(query);
				const running = !!state.running && state.running.jobId === job.id;
				// A expansão pode substituir o nó: encontre o cartão atual, preservando as caixas e rascunhos.
				const head = list.querySelector('[data-focus-key="oq-job:' + job.id + '"]');
				(head ? head.parentElement : card).hidden = !match && !running;
				if (match) { matches++; }
				if (running && !match) { extraRunning = true; }
			}
			for (const [key, button] of buttons) { button.setAttribute('aria-pressed', String(key === selected)); }
			clear.disabled = !search.value && selected === 'all';
			summary.textContent = t('{0} de {1} tarefas correspondem à busca e ao filtro.', String(matches), String(state.jobs.length));
			empty.textContent = state.jobs.length ? t('Nenhuma tarefa corresponde à busca e ao filtro. Use Limpar filtros para ver todas.') : t('Nenhuma tarefa recente. Descreva seu primeiro pedido acima.');
			empty.hidden = state.jobs.length > 0 && matches > 0;
			pinned.hidden = !extraRunning;
		}
		search.addEventListener('input', () => { memo.set('taskSearch', search.value || undefined); update(); });
		update();
		return list;
	}

	function asking(job) {
		return !job.planConfirmed && job.reasonCode === 'questions' && job.questions.length > 0;
	}

	/** Só o estado estruturado é evidência; logs e tempo não determinam etapas. */
	function jobProgress(job, state) {
		const running = state.running && state.running.jobId === job.id ? state.running : null;
		const done = job.steps.filter((s) => s.status === 'done').length;
		const skipped = job.steps.filter((s) => s.status === 'skipped').length;
		let stage;
		if (running && ['plan', 'replan'].includes(running.kind)) { stage = t('Planejamento em andamento'); }
		else if (running) { stage = t('Execução em andamento'); }
		else if (job.state === 'blocked_quota') { stage = t('Aguardando cota'); }
		else if (job.state === 'blocked_test' || job.reasonCode === 'test_failed') { stage = t('Teste falhou'); }
		else if (job.state === 'needs_human' && !asking(job) && (job.reasonCode || job.goal === undefined)) { stage = t('Tarefa interrompida'); }
		else if (asking(job)) { stage = t('Planejamento: aguardando respostas'); }
		else if (!job.planConfirmed && job.goal !== undefined) { stage = t('Confirmação pendente'); }
		else if (job.state === 'planning') { stage = t('Planejamento'); }
		else if (job.state === 'passed' || job.state === 'pr_open') { stage = t('Resultado: teste passou'); }
		else { stage = STATES[job.state] || job.state; }
		const active = job.steps.find((s) => s.status === 'running');
		if (running && !active && job.planConfirmed && done + skipped === job.steps.length && job.steps.length) { stage = t('Execução: passos encerrados'); }
		if (running && active && !['plan', 'replan'].includes(running.kind)) { stage += ' · ' + t('Passo {0}: {1}', active.id, active.title); }
		const counts = t('{0} de {1} passos concluídos; {2} pulados', String(done), String(job.steps.length), String(skipped));
		let next = t('Confira os detalhes da tarefa.');
		if (running) { next = t('Acompanhe o andamento ou use Parar.'); }
		else if (asking(job)) { next = t('Responda às perguntas para planejar.'); }
		else if (job.actions.includes('confirm')) { next = t('Confira o plano e confirme para executar.'); }
		else if (job.review && job.review.current && !job.review.approved) { next = t('Confira os problemas da revisão antes de abrir o PR.'); }
		else if (job.state === 'blocked_quota') { next = t('Aguarde a cota ou tente Retomar.'); }
		else if (job.actions.includes('resume')) { next = resumeLabel(job); }
		else if (job.actions.includes('openPr')) { next = t('Ver PR'); }
		else if (job.actions.includes('pr')) { next = t('Confira o resultado antes de abrir o PR.'); }
		else if (job.actions.includes('chat')) { next = t('Continuar no chat'); }
		else if (job.actions.includes('archive')) { next = t('Confira o motivo e arquive a tarefa.'); }
		return [stage, counts, t('Próxima ação: {0}', next)];
	}

	function reviewStatus(job) {
		return job.review && job.review.current
			? job.review.approved ? t('aprovada por {0}', job.review.provider) : t('com problemas')
			: t('sem aprovação atual registrada');
	}

	function executionPreview(job, state) {
		const box = el('div', 'oq-execution-preview');
		box.append(meta(t('Branch'), job.branch));
		if (state.project && state.project.test) { box.append(meta(t('Teste configurado'), configTestText(state.project.test))); }
		else if (job.baselineTest) { box.append(meta(t('Teste na base'), job.baselineTest.command)); }
		else { box.append(el('p', 'oq-note', t('Comando de teste indisponível neste estado. Confira as configurações.'))); }
		box.append(el('p', 'oq-note', t('Cria o branch, executa cada passo, commita e roda o teste do projeto.')));
		const files = [...new Set(job.steps.filter((s) => s.status !== 'skipped').flatMap((s) => s.files))];
		box.append(meta(t('Arquivos envolvidos'), files.length ? files.join(', ') : t('Arquivos: qualquer um fora da deny list')));
		if (job.steps.some((s) => s.status !== 'skipped' && !s.files.length) && files.length) {
			box.append(el('p', 'oq-note', t('Há passos que podem editar qualquer arquivo fora da deny list.')));
		}
		if (job.baselineTest) { box.append(baseline(job.baselineTest)); }
		return box;
	}

	function jobCard(job, state, send, busy) {
		const open = expanded.has(job.id);
		const mine = state.running && state.running.jobId === job.id;
		const awaiting = !job.planConfirmed && job.goal !== undefined;
		const questions = asking(job);
		const attention = jobGroup(job, state) === 'waiting';
		const card = el('div', 'oq-job' + (attention ? ' awaiting oq-needs-action' : ''));
		if (attention) { card.append(el('p', 'oq-attention', asking(job) ? t('Resposta necessária') : job.actions.includes('confirm') ? t('Confirmação necessária') : t('Recuperação necessária'))); }
		const head = el('button', 'oq-job-head');
		head.type = 'button';
		head.setAttribute('aria-expanded', String(open));
		head.dataset.focusKey = 'oq-job:' + job.id;
		head.append(icon(open ? 'chevron-down' : 'chevron-right'));
		const progress = jobProgress(job, state);
		head.append(el('span', 'oq-state ' + (questions || awaiting ? 'awaiting' : job.state), progress[0]));
		const title = el('span', 'oq-job-title', job.request.split('\n')[0]);
		title.title = job.request.split('\n')[0];
		head.append(title);
		head.addEventListener('click', () => {
			if (expanded.has(job.id)) { expanded.delete(job.id); } else { expanded.add(job.id); }
			const host = /** @type {HTMLElement} */ (card.parentElement);
			card.replaceWith(jobCard(job, state, send, busy));
			const again = /** @type {HTMLElement | null} */ (host.querySelector('[data-focus-key="oq-job:' + job.id + '"]'));
			if (again) { again.focus(); }
		});
		card.append(head);
		const summary = el('div', 'oq-progress');
		summary.append(el('p', 'oq-progress-count', progress[1]), el('p', 'oq-next-action', progress[2]));
		if (job.lastTest) { summary.append(meta(t('Último teste'), testText(job.lastTest))); }
		if (job.planConfirmed || job.state === 'passed' || job.state === 'pr_open') {
			summary.append(meta(t('Revisão'), reviewStatus(job)));
		}
		card.append(summary);
		if (!mine && job.actions.includes('confirm')) { card.append(executionPreview(job, state)); }
		if (!mine && job.prError) { card.append(meta('PR', t('não aberto — {0}', job.prError))); }
		if (!mine && (job.hint || job.reason)) { card.append(reasonBox(job)); }
		if (!mine && job.resumeAt) { card.append(el('p', 'oq-resume-at', resumeText(job.resumeAt, state.autoResume !== false))); }
		if (!mine && job.review && job.review.current && !job.review.approved) { card.append(reviewBox(job)); }
		// As perguntas do planner ficam à vista: sem resposta, a tarefa não anda.
		if (questions) { card.append(questionsBox(job, state, send, busy)); }
		if (open) { card.append(jobBody(job, state, send, busy)); }
		card.append(jobActions(job, state, send, busy));
		if (awaiting && replanOpen.has(job.id)) { card.append(replanBox(job, state, send, busy)); }
		return card;
	}

	/** Quando a cota volta: só a hora, se for hoje; com a data, se não. */
	function resumeText(iso, auto) {
		const at = new Date(iso);
		const today = new Date(Date.now()).toDateString() === at.toDateString();
		const when = new Intl.DateTimeFormat(locale, today ? { timeStyle: 'short' } : { dateStyle: 'short', timeStyle: 'short' }).format(at);
		return auto ? t('A cota volta às {0}; a tarefa retoma sozinha.', when) : t('A cota volta às {0}.', when);
	}

	/** Problemas que a revisão achou e nenhum reparo resolveu: à vista, porque o PR espera a pessoa olhar. */
	function reviewBox(job) {
		const box = el('div', 'oq-questions oq-review');
		box.append(el('p', 'oq-questions-title', t('A revisão de {0} apontou problemas:', job.review.provider)));
		const list = el('ul', 'oq-question-list');
		for (const p of job.review.problems) { list.append(el('li', null, p)); }
		box.append(list, el('p', 'oq-note', job.state === 'passed' || job.state === 'pr_open' || (job.lastTest && job.lastTest.passed)
			? t('O teste passou. Confira os pontos acima antes de abrir o PR, ou continue no chat.')
			: t('Confira os pontos acima antes de abrir o PR, ou continue no chat.')));
		return box;
	}

	/** O motivo da parada no idioma da interface; o detalhe técnico da CLI vem embaixo, menor. */
	function reasonBox(job) {
		const box = el('div', 'oq-reason');
		if (job.hint) {
			box.append(el('p', 'oq-reason-hint', job.hint));
			if (job.reason) { box.append(el('p', 'oq-reason-detail', job.reason)); }
		} else {
			box.append(el('p', 'oq-reason-hint', job.reason));
		}
		return box;
	}

	function replyArea(key, placeholder, label, rows) {
		const area = /** @type {HTMLTextAreaElement} */ (el('textarea', 'oq-request oq-reply'));
		area.placeholder = placeholder;
		area.value = draftOf(key);
		area.maxLength = MAX_REQUEST;
		area.rows = rows;
		area.dataset.focusKey = 'oq-' + key;
		area.setAttribute('aria-label', label);
		area.addEventListener('input', () => setDraft(key, area.value));
		return area;
	}

	function questionsBox(job, state, send, busy) {
		const box = el('div', 'oq-questions');
		box.append(el('p', 'oq-questions-title', t('O planner perguntou:')));
		const list = el('ol', 'oq-question-list');
		for (const q of job.questions) { list.append(el('li', null, q)); }
		box.append(list);
		const key = 'reply:' + job.id;
		const area = replyArea(key, t('Sua resposta'), t('Resposta às perguntas do planner'), 3);
		const answer = () => {
			const text = draftOf(key);
			if (busy || unavailableForPlan(state) || !text.trim()) { return; }
			remember(key, job);
			send('orchestra.replan', { id: job.id, text });
		};
		area.addEventListener('keydown', (event) => {
			if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); answer(); }
		});
		box.append(area);
		const row = el('div', 'oq-form-actions');
		const reply = btn('btn-primary btn-sm', 'send', t('Responder e planejar'), answer, busy || !area.value.trim());
		area.addEventListener('input', () => { reply.disabled = busy || !area.value.trim(); });
		const anyway = btn('btn-ghost btn-sm', 'debug-continue', t('Planejar sem responder'), () => send('orchestra.resume', { id: job.id }), busy);
		anyway.title = t('O planner segue com as melhores suposições e as escreve no plano.');
		row.append(reply, anyway);
		box.append(row);
		return box;
	}

	function replanBox(job, state, send, busy) {
		const box = el('div', 'oq-replan');
		const key = 'replan:' + job.id;
		// Fecha sem redesenhar o card, e o botão que a abriu volta a dizer "fechada" aos leitores de tela.
		const close = () => {
			replanOpen.delete(job.id);
			const card = box.parentElement;
			box.remove();
			const toggle = card && card.querySelector('[data-replan-toggle]');
			if (toggle) { toggle.setAttribute('aria-expanded', 'false'); }
		};
		const area = replyArea(key, t('O que mudar no plano? Ex.: tire o passo 6 e junte o 5 com o 7'), t('Mudanças no plano'), 3);
		const submit = () => {
			const text = draftOf(key);
			if (busy || unavailableForPlan(state) || !text.trim()) { return; }
			remember(key, job);
			send('orchestra.replan', { id: job.id, text });
		};
		area.addEventListener('keydown', (event) => {
			if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); submit(); }
			if (event.key === 'Escape') { close(); }
		});
		box.append(area);
		const row = el('div', 'oq-form-actions');
		const go = btn('btn-primary btn-sm', 'refresh', t('Refazer o plano'), submit, busy || !!unavailableForPlan(state) || !area.value.trim());
		area.addEventListener('input', () => { go.disabled = busy || !area.value.trim(); });
		row.append(go, btn('btn-ghost btn-sm', null, t('Cancelar'), close));
		box.append(row);
		return box;
	}

	function jobBody(job, state, send, busy) {
		const body = el('div', 'oq-job-body');
		if (job.request.includes('\n') || job.request.length > 160) {
			body.append(disclosure('request:' + job.id, t('Pedido para o orquestrador'), el('p', 'oq-request-full', job.request)));
		}
		if (job.dialog.length) {
			const talk = el('div', 'oq-dialog');
			for (const d of job.dialog) {
				const entry = el('div', 'oq-dialog-entry ' + d.from);
				entry.append(el('span', 'oq-dialog-from', d.from === 'planner' ? t('Planner') : t('Você')), el('span', 'oq-dialog-text', d.text));
				talk.append(entry);
			}
			body.append(talk);
		}
		if (job.attachments && job.attachments.length) {
			body.append(meta(t('Contexto'), job.attachments.map((a) => (a.outside ? t('{0} (fora do repositório)', a.name) : a.name)).join(', ')));
		}
		if (job.goal) { body.append(meta(t('Objetivo'), job.goal)); }
		if (job.review && job.review.approved) {
			body.append(meta(t('Revisão'), job.review.current ? t('aprovada por {0}', job.review.provider) : t('aprovada por {0}, antes do último commit', job.review.provider)));
		}
		if (job.worktree) {
			const row = meta(t('Worktree'), job.worktree);
			row.append(iconBtn('folder-opened', t('Abrir a worktree numa janela nova'), () => send('orchestra.openWorktree', { id: job.id })));
			body.append(row);
		}
		if (job.steps.length) { body.append(stepList(job, send, busy)); }
		const technical = el('div', 'oq-technical');
		if (!job.planConfirmed && job.goal !== undefined) {
			const turns = job.steps.filter((s) => s.status !== 'skipped').reduce((sum, s) => sum + (s.route ? s.route.maxTurns : 0), 0);
			if (turns) { technical.append(el('p', 'oq-note', t('Até {0} turnos de modelo, sem contar reparos.', String(turns)))); }
		}
		if (job.baselineTest && !job.actions.includes('confirm')) { body.append(baseline(job.baselineTest)); }
		if (job.planConfirmed) { body.append(meta(t('Branch'), job.branch)); }
		if (job.prBase && (!job.planConfirmed || job.wantPr) && !job.prUrl) {
			const base = job.startBranch && job.prBase !== job.baseBranch
				? t('para {0}, o branch de onde a tarefa partiu ({1} não tem os commits dele)', job.prBase, job.baseBranch)
				: t('para {0}', job.prBase);
			body.append(meta(t('PR'), base));
		}
		const models = Object.entries(job.timing.modelMs).map(([id, ms]) => id + ' ' + duration(ms)).join(', ');
		const end = job.timing.endedAt ? Date.parse(job.timing.endedAt) : Date.now();
		const quota = job.timing.quotaWaitMs + (job.timing.quotaSince ? Math.max(0, Date.now() - Date.parse(job.timing.quotaSince)) : 0);
		technical.append(meta(t('Tempo'), [t('total {0}', duration(end - Date.parse(job.createdAt))), models && t('modelo {0}', models),
			job.timing.testMs && t('teste {0}', duration(job.timing.testMs)), quota && t('espera de cota {0}', duration(quota))].filter(Boolean).join(' · ')));
		if (job.budget.reportedInputTokens !== undefined) {
			const used = t('{0} de entrada, {1} de saída', tokens(job.budget.reportedInputTokens), tokens(job.budget.reportedOutputTokens));
			const lost = job.budget.discardedInputTokens ? t('{0} de entrada em tentativas descartadas', tokens(job.budget.discardedInputTokens)) : '';
			const row = meta(t('Uso informado'), [used, lost].filter(Boolean).join(' · '));
			row.title = t('O que os CLIs disseram ter usado, com cache e turnos de ferramenta. Não é a fatura da assinatura.');
			technical.append(row);
		}
		if (job.repairCycles) { technical.append(meta(t('Reparos'), String(job.repairCycles))); }
		body.append(disclosure('technical:' + job.id, t('Detalhes técnicos'), technical));
		if (job.prUrl) { body.append(meta('PR', job.prUrl)); } else if (job.prError) { body.append(meta('PR', t('não aberto — {0}', job.prError))); }
		return body;
	}

	/** O texto completo continua acessível sem ocupar toda a barra lateral. */
	function disclosure(key, label, content) {
		const details = /** @type {HTMLDetailsElement} */ (el('details', 'oq-disclosure'));
		details.open = memo.get(key) === true;
		details.append(el('summary', null, label), content);
		details.addEventListener('toggle', () => memo.set(key, details.open ? true : undefined));
		return details;
	}

	function testText(r) {
		return (r.passed ? t('passou') : t('falhou')) + ' — ' + r.command + ' (' + (r.timedOut ? t('tempo esgotado') : t('código {0}', String(r.exitCode))) + ', ' + duration(r.durationMs) + ')';
	}

	function baseline(test) {
		const box = el('div', 'oq-baseline');
		box.append(meta(t('Teste na base'), testText(test)));
		box.title = t('O teste do projeto rodou no commit de partida, antes de qualquer edição.');
		if (test.leftovers.length) {
			const warn = el('div', 'oq-warn');
			warn.append(icon('warning'), el('span', null, t('O teste deixou arquivos na árvore ({0}). Ponha-os no .gitignore antes de confirmar, ou um reparo os commitaria.', test.leftovers.join(', '))));
			box.append(warn);
		} else if (!test.passed) {
			box.append(el('p', 'oq-note', t('O teste já falha antes de qualquer edição. Se o pedido não é consertá-lo, os reparos vão gastar cota num problema que não é da tarefa.')));
		}
		return box;
	}

	function stepList(job, send, busy) {
		const steps = el('ol', 'oq-steps');
		const editable = !job.planConfirmed && job.steps.length > 1;
		for (const s of job.steps) {
			const li = el('li', 'oq-step ' + s.status);
			const statusIcon = { done: 'pass-filled', running: 'circle-large-filled', skipped: 'circle-slash' }[s.status] || 'circle-large-outline';
			li.append(icon(statusIcon));
			const text = el('div', 'oq-step-text');
			text.append(el('span', 'oq-step-title', s.id + '. ' + s.title));
			// O teto que vale agora: dobra a cada vez que o passo acabou nos turnos, até o teto absoluto.
			const limit = s.route ? Math.min(s.route.maxTurns * 2 ** (s.turnLimitHits || 0), s.route.ceiling || 40) : 0;
			const route = s.route ? (ROUTES[s.route.path] || s.route.path) + ' · ' + t('até {0} turnos', String(limit)) : '';
			const used = s.turns !== undefined && s.status !== 'pending' ? t('{0} turnos usados', String(s.turns)) : '';
			const details = [s.status === 'skipped' ? t('pulado') : '', route, s.risk && t('risco {0}', s.risk), t('confiança {0}', s.confidence.toFixed(2)),
				s.provider, s.model, s.commit, used].filter(Boolean).join(' · ');
			text.append(el('span', 'oq-step-status', ({ done: t('concluído'), running: t('em execução'), skipped: t('pulado'), pending: t('pendente') })[s.status] || s.status));
			text.append(disclosure('step:' + job.id + ':' + s.id, t('Detalhes técnicos'), el('span', 'oq-step-meta', details)));
			text.append(el('span', 'oq-step-files', s.files.length ? t('Arquivos: {0}', s.files.join(', ')) : t('Arquivos: qualquer um fora da deny list')));
			if (s.context.length) { text.append(el('span', 'oq-step-files', t('Lê: {0}', s.context.join(', ')))); }
			if (s.doneWhen) { text.append(el('span', 'oq-step-done', t('Pronto quando: {0}', s.doneWhen))); }
			if (s.summary) { text.append(el('span', 'oq-step-summary', t('Feito: {0}', s.summary))); }
			li.append(text);
			if (editable) {
				const remove = iconBtn('trash', t('Tirar o passo {0} do plano', s.id), () => send('orchestra.skip', { id: job.id, key: s.id }), busy);
				remove.classList.add('oq-step-remove');
				li.append(remove);
			}
			steps.append(li);
		}
		return steps;
	}

	function meta(label, value) {
		const row = el('div', 'oq-meta');
		row.append(el('span', 'oq-meta-label', label), el('span', 'oq-meta-value', value));
		return row;
	}

	function resumeLabel(job) {
		if (!job.planConfirmed) { return t('Tentar de novo'); }
		switch (job.reasonCode) {
			case 'max_turns': return job.turnCeiling ? t('Retomar') : t('Tentar com mais turnos');
			case 'test_failed': return t('Rodar o teste de novo');
			default: return t('Retomar');
		}
	}

	function jobActions(job, state, send, busy) {
		const row = el('div', 'oq-job-actions');
		const id = job.id;
		const gh = state.providers ? state.providers.gh : null;
		for (const action of job.actions) {
			if (action === 'confirm') {
				// Sem gh pronto, a caixa fica desligada e a confirmação nunca pede o PR.
				const ghOff = gh !== null && !gh.ok;
				// Sem escolha na página, vale o que o job já pediu (um `orquestra run --pr` salvo sem confirmar).
				const withPr = () => (wantPr.has(id) ? wantPr.get(id) === true : job.wantPr === true) && !ghOff;
				const label = (pr) => (pr ? t('Confirmar e executar (com PR)') : t('Confirmar e executar'));
				const confirm = btn('btn-primary btn-sm', 'play', label(withPr()),
					// "Sem PR" só quando a pessoa desmarcou a caixa ligada; com o gh fora, o pedido antigo espera.
					() => send('orchestra.confirm', { id, key: withPr() ? 'pr' : (!ghOff && wantPr.get(id) === false ? 'nopr' : undefined) }), busy);
				confirm.title = t('Cria o branch, executa cada passo, commita e roda o teste do projeto.');
				const effect = el('p', 'oq-note oq-pr-effect');
				const updateEffect = () => { effect.textContent = withPr() ? t('Depois do teste verde, envia o branch e abre um PR para {0} com o gh.', job.prBase || job.baseBranch) : t('A confirmação executa o plano sem enviar o branch nem abrir PR.'); };
				updateEffect();
				const check = el('label', 'oq-check');
				const box = /** @type {HTMLInputElement} */ (el('input'));
				box.type = 'checkbox';
				box.checked = withPr();
				box.disabled = busy || ghOff;
				box.addEventListener('change', () => {
					wantPr.set(id, box.checked);
					updateEffect();
					const text = confirm.lastElementChild;
					if (text) { text.textContent = label(withPr()); }
				});
				check.append(box, el('span', null, t('Abrir PR no final')));
				check.title = ghOff ? (gh.reason || t('Indisponível')) : t('Depois do teste verde, envia o branch e abre um PR para {0} com o gh.', job.prBase || job.baseBranch);
				row.append(confirm, check, effect);
			} else if (action === 'replan') {
				const open = replanOpen.has(id);
				const b = btn('btn-secondary btn-sm', 'edit', t('Pedir mudanças'), () => {
					// Lido no clique: Cancelar e Esc fecham a caixa sem redesenhar o card.
					if (replanOpen.has(id)) { replanOpen.delete(id); } else { replanOpen.add(id); expanded.add(id); }
					const card = /** @type {HTMLElement} */ (row.parentElement);
					card.replaceWith(jobCard(job, state, send, busy));
					const area = /** @type {HTMLElement | null} */ (document.querySelector('[data-focus-key="oq-replan:' + id + '"]'));
					if (area) { area.focus(); }
				}, busy);
				b.setAttribute('aria-expanded', String(open));
				b.dataset.replanToggle = 'true';
				row.append(b);
			} else if (action === 'drop') {
				row.append(btn('btn-ghost btn-sm', 'trash', t('Descartar plano'), () => send('orchestra.drop', { id }), busy));
			} else if (action === 'resume') {
				row.append(btn('btn-secondary btn-sm', 'debug-continue', resumeLabel(job), () => send('orchestra.resume', { id }), busy));
			} else if (action === 'discard') {
				row.append(btn('btn-ghost btn-sm', 'discard', t('Retomar descartando sobras'), () => send('orchestra.discard', { id }), busy));
			} else if (action === 'skip' && job.reasonStep) {
				row.append(btn('btn-ghost btn-sm', 'debug-step-over', t('Pular o passo {0}', job.reasonStep), () => send('orchestra.skip', { id, key: job.reasonStep }), busy));
			} else if (action === 'switch' && job.other) {
				row.append(btn('btn-secondary btn-sm', 'arrow-swap', t('Tentar com {0}', job.other), () => send('orchestra.switch', { id }), busy));
			} else if (action === 'chat') {
				const b = btn('btn-ghost btn-sm', 'comment-discussion', t('Continuar no chat'), () => send('orchestra.chat', { id }));
				b.title = t('Copia o contexto da tarefa e abre uma conversa nova do Claude Code.');
				row.append(b);
			} else if (action === 'pr') {
				row.append(btn('btn-secondary btn-sm', 'git-pull-request-create', t('Abrir PR'), () => send('orchestra.pr', { id }), busy));
			} else if (action === 'openPr') {
				row.append(btn('btn-secondary btn-sm', 'link-external', t('Ver PR'), () => send('orchestra.openPr', { id })));
			} else if (action === 'archive') {
				row.append(btn('btn-ghost btn-sm', 'archive', t('Arquivar'), () => send('orchestra.archive', { id }), busy));
			}
		}
		row.append(iconBtn('list-flat', t('Detalhes no canal Orquestra'), () => send('orchestra.details', { id })));
		return row;
	}
})();
