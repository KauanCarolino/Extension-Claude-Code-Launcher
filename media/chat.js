// View Chat: as abas, a conversa da aba à vista, a fila e a caixa de mensagem, com o agente, o modelo, a
// intensidade, os comandos, os arquivos e o modo. A extensão guarda as conversas; aqui só se desenha.
// Tudo entra por textContent: nada do que o agente escreve é interpretado como HTML.
(function () {
	const { t, plural, locale } = window.launcherL10n;
	const vscode = acquireVsCodeApi();
	const root = /** @type {HTMLElement} */ (document.getElementById('root'));
	const PROVIDERS = [['claude', 'Claude Code'], ['codex', 'Codex'], ['local', 'Local']];
	const EFFORTS = { minimal: t('Mínima'), low: t('Baixa'), medium: t('Média'), high: t('Alta'), xhigh: t('Muito alta'), max: t('Máxima') };
	const MODES = {
		manual: { icon: 'shield', name: t('Manual'), claude: t('Pergunta antes de editar e da maioria dos comandos'), codex: t('Pergunta antes de editar e da maioria dos comandos') },
		acceptEdits: { icon: 'code', name: t('Aceitar edições'), claude: t('Edita os arquivos do projeto sem perguntar'), codex: t('Edita e roda comandos na pasta do projeto, sem rede; pergunta para sair dela') },
		plan: { icon: 'checklist', name: t('Plano'), claude: t('Explora e apresenta um plano antes de editar'), codex: t('Só lê a pasta; pergunta antes de editar') },
		auto: { icon: 'sparkle', name: t('Automático'), claude: t('Executa o que julga de menor risco, bloqueia o resto e raramente pergunta'), codex: t('Edita na pasta do projeto; uma revisão automática decide os pedidos para sair dela') },
	};
	/** Os mesmos limites de `validateMessage` (src/history.ts). */
	const MAX_TEXT = 400_000, MAX_PASTE = 20 * 1024 * 1024;
	// O link de um trecho colado, como a extensão o escreve: `src/a.ts#L1-L9` entre crases.
	const CODE_LINK = /`([^`\n]+#L\d+(?:-L\d+)?)`/;
	let state = null;
	let items = [];
	/** Aba à vista: a dona de `items`, para onde vai tudo o que a pessoa faz. */
	let tab = '';
	const saved = vscode.getState() || {};
	/** O que ficou por enviar em cada aba. */
	const drafts = saved.drafts || {};
	/** O que a pessoa já preencheu em cada formulário aberto. Senhas ficam de fora: este estado vai para o disco. */
	const filled = saved.filled || {};
	const keepDrafts = () => vscode.setState({ drafts, filled });
	const sending = new Map();
	let sequence = 0;
	/** Os agentes e comandos em segundo plano de cada aba, e o que está aberto, com os detalhes. */
	let tasks = /** @type {{ groups: any[], detail: any }} */ ({ groups: [], detail: null });
	let openTask = /** @type {{ id: string, tab: string } | null} */ (null);
	/** Menu aberto: 'share', 'model', 'commands', 'mode', 'find', 'tasks', 'context' ou 'limits'. */
	let menu = '';
	/** Os limites das assinaturas; `undefined` enquanto são lidos. */
	let limits;
	let refreshingLimits = false;

	// ---- Estrutura fixa --------------------------------------------------------------

	const log = el('div', 'log');
	log.setAttribute('role', 'log');
	const popup = el('div', 'popup');
	popup.hidden = true;
	const input = el('textarea');
	input.rows = 1;
	const composer = el('div', 'composer');
	const chips = el('div', 'chips'), linked = el('div', 'chips');
	const folder = tool('folder-opened', t('Pasta da nova conversa'), () => send('folder'));
	folder.classList.add('chip');
	folder.dataset.key = 'folder';
	const warning = el('p', 'chat-warning');
	warning.setAttribute('role', 'alert');
	warning.hidden = true;
	const attachFiles = () => { close(); send('attach'); };
	const attach = tool('file-add', t('Anexar arquivos'), attachFiles);
	const shareContext = tool('export', t('Compartilhar contexto'), () => toggle('share'));
	const commands = tool('terminal', t('Comandos (/)'), () => toggle('commands'));
	const model = tool('', t('Agente, modelo e intensidade'), () => toggle('model'));
	const mode = tool('', t('Modo de permissão'), () => toggle('mode'));
	const halt = tool('debug-stop', t('Parar'), () => send('stop'));
	const submit = tool('arrow-up', t('Enviar'), sendMessage);
	for (const button of [halt, submit]) { button.classList.add('submit'); }
	mode.classList.add('mode');
	const crew = tool('', t('Agentes e tarefas em segundo plano'), () => toggle('tasks'));
	crew.classList.add('crew');
	crew.hidden = true;
	const meter = tool('', t('Uso do contexto'), () => { toggle('context'); if (menu === 'context') { send('context'); } });
	meter.classList.add('meter');
	const ring = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	ring.setAttribute('viewBox', '0 0 16 16');
	ring.setAttribute('aria-hidden', 'true');
	for (const name of ['ring-track', 'ring-value']) {
		const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
		for (const [key, value] of [['class', name], ['cx', '8'], ['cy', '8'], ['r', '6'], ['pathLength', '100']]) { circle.setAttribute(key, value); }
		ring.append(circle);
	}
	meter.append(ring);
	const usage = el('div', 'usage');
	for (const opener of [shareContext, commands, model, mode, crew, meter]) { opener.setAttribute('aria-haspopup', 'dialog'); }
	const bar = el('div', 'bar');
	bar.append(attach, shareContext, commands, model, crew, meter, el('span', 'spacer'), mode, halt, submit);
	composer.append(chips, linked, warning, input, bar);
	const top = el('div', 'top'), tabs = el('nav', 'tabs');
	tabs.setAttribute('aria-label', t('Conversas abertas'));
	const past = tool('history', t('Histórico de conversas'), () => send('history'));
	const fresh = tool('', t('Nova conversa'), () => send('new'));
	// O lápis no quadrado das extensões oficiais, que o codicons não tem.
	const compose = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), lines = document.createElementNS('http://www.w3.org/2000/svg', 'path');
	compose.setAttribute('viewBox', '0 0 16 16');
	compose.setAttribute('aria-hidden', 'true');
	lines.setAttribute('d', 'M8 2.5H4A1.5 1.5 0 0 0 2.5 4v8A1.5 1.5 0 0 0 4 13.5h8a1.5 1.5 0 0 0 1.5-1.5V8M12.3 2.2l1.5 1.5L8 9.5l-2 .5.5-2z');
	compose.append(lines);
	fresh.append(compose);
	top.append(tabs, past, tool('settings-gear', t('Configurações'), () => send('settings')), fresh);
	const queue = el('ul', 'queue');
	queue.setAttribute('aria-label', t('Mensagens na fila'));
	queue.hidden = true;
	// Como nas abas do editor: a roda comum do mouse rola de lado.
	tabs.addEventListener('wheel', (event) => { tabs.scrollLeft += event.deltaY; }, { passive: true });
	const band = el('div', 'band');
	const dock = el('div', 'dock');
	dock.append(popup, queue, band, composer);
	root.append(top, log, dock);

	function el(tag, className, text) {
		const node = document.createElement(tag);
		if (className) { node.className = className; }
		if (text !== undefined && text !== null) { node.textContent = text; }
		return node;
	}
	function icon(name) {
		const node = el('span', 'codicon codicon-' + name);
		node.setAttribute('aria-hidden', 'true');
		return node;
	}
	function tool(iconName, title, onClick) {
		const node = el('button', 'tool');
		node.type = 'button';
		node.title = title;
		if (iconName) { node.append(icon(iconName)); }
		node.setAttribute('aria-label', title);
		node.addEventListener('click', onClick);
		return node;
	}
	/** Botão que copia `text` e diz no próprio ícone se deu certo. */
	function copyButton(title, text) {
		const node = tool('copy', title, async () => {
			const copied = await window.navigator.clipboard.writeText(text).then(() => true, () => false);
			const show = (name, label) => { node.replaceChildren(icon(name)); node.title = label; node.setAttribute('aria-label', label); };
			show(copied ? 'check' : 'error', copied ? t('Copiado') : t('Não foi possível copiar'));
			setTimeout(() => show('copy', title), 1500);
		});
		node.classList.add('copy');
		return node;
	}
	/** Arquivo citado pelo agente. A extensão confere se ele está na pasta do projeto antes de abrir. */
	function fileLink(label, target) {
		const node = el('button', 'file-link', label);
		node.type = 'button';
		node.title = t('Abrir {0}', target);
		node.addEventListener('click', () => send('openLink', { key: target }));
		return node;
	}
	function send(command, extra) { vscode.postMessage(Object.assign({ command, tab: tab || undefined }, extra || {})); }
	/** Redesenha sem tirar o foco do controle em que a pessoa está. */
	function keepingFocus(host, draw, fallback = () => /** @type {HTMLElement} */ (input)) {
		const active = /** @type {HTMLElement | null} */ (document.activeElement);
		const key = active && host.contains(active) ? active.dataset.key : undefined;
		draw();
		if (key) { (/** @type {HTMLElement | undefined} */ ([...host.querySelectorAll('[data-key]')].find((node) => /** @type {HTMLElement} */ (node).dataset.key === key)) || fallback()).focus(); }
	}
	const drawn = new Map();
	/** Só redesenha quando `value` muda: trocar um botão no meio do clique perderia o clique. */
	function update(host, value, nodes) {
		const next = JSON.stringify(value);
		if (drawn.get(host) === next) { return; }
		drawn.set(host, next);
		keepingFocus(host, () => host.replaceChildren(...nodes()));
	}

	// ---- Abas e fila -----------------------------------------------------------------

	let shownTab = '';
	let draggedTab = '';
	function renderTabs() {
		update(tabs, [tab, state.tabs], () => state.tabs.map((item) => {
			const agent = providerName(item.provider), name = item.title || agent;
			const status = item.waiting ? t('espera a sua resposta') : item.busy ? t('em andamento') : '';
			const node = el('span', 'tab'), open = el('button', 'tab-open'), close = tool('close', t('Fechar {0}', name), () => send('closeTab', { key: item.id }));
			node.dataset.provider = item.provider;
			open.type = 'button';
			open.dataset.key = 'tab:' + item.id;
			open.draggable = true;
			open.addEventListener('dragstart', (event) => {
				draggedTab = item.id;
				event.dataTransfer.effectAllowed = 'move';
				event.dataTransfer.setData('application/x-launcher-tab', item.id);
			});
			open.addEventListener('dragend', () => { draggedTab = ''; });
			node.addEventListener('dragover', (event) => {
				if (!draggedTab || !event.dataTransfer.types.includes('application/x-launcher-tab')) { return; }
				event.preventDefault();
				event.dataTransfer.dropEffect = 'move';
				const from = state.tabs.findIndex((entry) => entry.id === draggedTab);
				const to = state.tabs.findIndex((entry) => entry.id === item.id);
				node.dataset.drop = from === to ? '' : from < to ? 'after' : 'before';
			});
			node.addEventListener('dragleave', (event) => {
				if (!node.contains(event.relatedTarget)) { delete node.dataset.drop; }
			});
			node.addEventListener('drop', (event) => {
				delete node.dataset.drop;
				if (!draggedTab || event.dataTransfer.getData('application/x-launcher-tab') !== draggedTab) { return; }
				event.preventDefault();
				if (draggedTab !== item.id) { send('moveTab', { key: draggedTab, id: item.id }); }
				draggedTab = '';
			});
			close.dataset.key = 'close:' + item.id;
			open.title = [name === agent ? '' : agent, name, item.folder, status, t('Clique duas vezes para renomear')].filter(Boolean).join(' · ');
			open.setAttribute('aria-label', open.title);
			if (item.id === tab) { open.setAttribute('aria-current', 'true'); }
			open.append(icon(item.waiting ? 'bell' : item.busy ? 'loading codicon-modifier-spin' : 'comment'), el('span', 'tab-name', name));
			open.addEventListener('click', () => { if (item.id === tab) { input.focus(); } else { send('selectTab', { key: item.id }); } });
			open.addEventListener('dblclick', () => send('rename', { tab: item.id }));
			open.addEventListener('keydown', (event) => { if (event.key === 'F2') { event.preventDefault(); send('rename', { tab: item.id }); } });
			node.append(open, close);
			return node;
		}));
		const current = tabs.querySelector('[aria-current]');
		if (current && shownTab !== tab) { shownTab = tab; /** @type {HTMLElement} */ (current.parentElement).scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
	}
	function renderQueue() {
		queue.hidden = !state.queue.length;
		update(queue, [tab, state.queue], () => state.queue.map((item, index) => {
			const node = el('li', item.paused ? 'paused' : null), text = item.text.trim() || item.files.join(', ');
			const action = (command, iconName, title) => { const button = tool(iconName, title, () => send(command, { id: item.id })); button.dataset.key = command + ':' + item.id; return button; };
			const up = action('queueUp', 'arrow-up', t('Subir na fila'));
			up.disabled = index === 0;
			const label = el('span', 'queue-text', text);
			label.title = [text, ...item.files].join('\n');
			node.append(icon(item.paused ? 'debug-pause' : 'clock'), label);
			if (item.paused) { node.append(el('span', 'muted', item.reattach ? t('Reanexar') : item.interrupted ? t('Interrompida') : t('Pausada'))); }
			node.append(up, action('queueEdit', 'edit', t('Editar na caixa de mensagem')));
			if (!item.reattach) { node.append(action('queueToggle', item.paused ? 'play' : 'debug-pause', item.paused ? t('Liberar para envio') : t('Pausar na fila'))); }
			node.append(action('queueCancel', 'close', t('Tirar da fila')));
			return node;
		}));
	}

	// ---- Agentes e tarefas em segundo plano --------------------------------------------

	const TASK_STATUS = { running: ['loading codicon-modifier-spin', t('Trabalhando')], done: ['check', t('Concluído')], failed: ['error', t('Falhou')], stopped: ['circle-slash', t('Parado')] };
	const compact = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 });
	const tokensOf = (task) => task.tokens ? t('{0} tokens', compact.format(task.tokens)) : '';
	function duration(ms) {
		const seconds = Math.max(0, Math.round(ms / 1000)), minutes = Math.floor(seconds / 60);
		return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
	}
	/** O tempo anda sozinho: só o texto dele muda, sem redesenhar o que a pessoa pode estar clicando. */
	function clock(task) {
		const node = el('span', 'clock', duration((task.ended || Date.now()) - task.started));
		if (task.status === 'running') { node.dataset.since = String(task.started); }
		return node;
	}
	setInterval(() => { for (const node of /** @type {NodeListOf<HTMLElement>} */ (popup.querySelectorAll('[data-since]'))) { node.textContent = duration(Date.now() - Number(node.dataset.since)); } }, 1000);
	function taskMark(status) {
		const mark = icon(TASK_STATUS[status][0]);
		mark.removeAttribute('aria-hidden');
		mark.setAttribute('role', 'img');
		mark.setAttribute('aria-label', TASK_STATUS[status][1]);
		return mark;
	}
	/** Quantos agentes e tarefas estão rodando, em todas as abas. */
	function renderCrew() {
		const running = tasks.groups.flatMap((group) => group.tasks).filter((task) => task.status === 'running'), agents = running.filter((task) => task.kind === 'agent').length, others = running.length - agents;
		const text = [agents && plural(agents, '{0} agente', '{0} agentes'), others && plural(others, '{0} tarefa em segundo plano', '{0} tarefas em segundo plano')].filter(Boolean).join(' · ');
		crew.hidden = !state;
		update(crew, running.length, () => [icon('organization'), ...(running.length ? [el('span', null, String(running.length))] : [])]);
		crew.classList.toggle('active', !!text);
		crew.title = text ? `${t('Agentes e tarefas em segundo plano')}: ${text}` : t('Agentes e tarefas em segundo plano');
		crew.setAttribute('aria-label', crew.title);
	}

	// ---- Limites das assinaturas -------------------------------------------------------

	function limitsMenu() {
		const head = el('div', 'usage-head'), again = el('button', null, refreshingLimits ? t('Atualizando…') : t('Atualizar'));
		again.type = 'button';
		again.dataset.key = 'limits';
		again.setAttribute('aria-disabled', String(refreshingLimits));
		again.addEventListener('click', () => {
			if (refreshingLimits) { return; }
			refreshingLimits = true;
			again.textContent = t('Atualizando…');
			again.setAttribute('aria-disabled', 'true');
			send('refreshLimits', { tab: undefined });
		});
		head.append(el('p', 'heading', t('Limites das assinaturas')), again);
		if (!limits) { return [head, el('p', 'note muted', t('Carregando…'))]; }
		if (!limits.length) { return [head, el('p', 'note muted', t('Instale a extensão do Claude Code ou do Codex para ver os limites.'))]; }
		return [head, ...limits.map((provider) => {
			const block = el('div', 'limits-provider ' + provider.id);
			block.append(el('span', 'limits-name', provider.name));
			if (provider.note) { block.append(el('span', 'muted', provider.note)); }
			for (const row of provider.windows) {
				const line = el('div', 'limits-row' + (row.high ? ' high' : '')), used = el('progress', 'limits-bar');
				used.max = 100;
				used.value = row.percent;
				used.setAttribute('aria-label', provider.name + ' · ' + row.label);
				line.append(el('span', null, row.label), used, el('span', 'limits-percent', row.percent + '%'), el('span', 'muted', row.reset));
				block.append(line);
			}
			return block;
		})];
	}

	setInterval(() => {
		if (menu === 'limits' && !document.hidden && !refreshingLimits) { send('readLimits', { tab: undefined }); }
	}, 60_000);

	// ---- Uso do contexto ---------------------------------------------------------------

	/** Os nomes vêm do Claude Code em inglês; uma categoria nova aparece com o nome dele. */
	const PARTS = {
		system_prompt: t('Prompt do sistema'), system_tools: t('Ferramentas do sistema'), mcp_tools: t('Ferramentas MCP'), mcp_instructions: t('Instruções dos servidores MCP'), mcp_server_instructions: t('Instruções dos servidores MCP'),
		custom_agents: t('Agentes personalizados'), memory_files: t('Arquivos de memória'), skills: t('Skills'), messages: t('Mensagens'), free_space: t('Espaço livre'), autocompact_buffer: t('Reserva da compactação automática'),
	};
	const SECTIONS = { memory: PARTS.memory_files, agents: PARTS.custom_agents, mcp: PARTS.mcp_tools, skills: PARTS.skills };
	const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
	const share = (value, max) => { const part = value / max; return part > 0 && part < 0.001 ? '<' + percent.format(0.001) : percent.format(part); };
	function renderMeter() {
		const { context } = state, part = context ? Math.min(1, context.used / context.max) : 0;
		ring.style.setProperty('--used', String(part * 100));
		meter.classList.toggle('high', part >= 0.8);
		meter.title = context ? `${t('Uso do contexto')}: ${share(context.used, context.max)}` : t('Uso do contexto');
		meter.setAttribute('aria-label', meter.title);
	}
	function contextMenu() {
		update(usage, [state.context, state.canCompact, state.starting, state.provider], contextNodes);
		return [usage];
	}
	function contextNodes() {
		const { context } = state, head = el('div', 'usage-head'), title = el('p', 'heading', t('Uso do contexto'));
		if (!context) {
			return [title, el('p', 'note muted', context === undefined ? t('Carregando…') : state.provider !== 'claude' ? t('O uso do contexto aparece depois da primeira resposta.') : t('Esta versão do Claude Code não informa o uso do contexto.'))];
		}
		const { used, max } = context, about = el('div'), compactNow = el('button', null, t('Compactar'));
		if (context.model) { about.append(el('div', 'muted', context.model)); }
		about.append(el('strong', null, t('{0} de {1} tokens ({2})', compact.format(used), compact.format(max), share(used, max))));
		compactNow.type = 'button';
		compactNow.dataset.key = 'compact';
		compactNow.title = t('Resume a conversa para liberar contexto');
		compactNow.disabled = !state.canCompact;
		compactNow.addEventListener('click', () => { openMenu(''); input.focus(); send('compact'); });
		head.append(about, compactNow);
		const parts = context.parts.length ? [...context.parts] : [{ id: 'messages', name: '', tokens: used }, { id: 'free_space', name: '', tokens: Math.max(0, max - used) }];
		// Como na extensão oficial: o que sobra fica no fim, antes da reserva.
		const last = (id) => id === 'free_space' ? 1 : id.endsWith('_buffer') ? 2 : 0;
		parts.sort((a, b) => last(a.id) - last(b.id));
		const line = el('div', 'usage-bar');
		line.setAttribute('aria-hidden', 'true');
		line.append(...parts.map((item) => { const node = el('span'); node.dataset.part = item.id; node.style.flexGrow = String(item.tokens); return node; }));
		const nodes = [title, head, line];
		if (context.parts.length) {
			const table = el('table'), top = el('tr');
			top.append(...[t('Categoria'), t('Tokens'), '%'].map((name) => { const cell = el('th', null, name); cell.scope = 'col'; return cell; }));
			table.append(top, ...parts.map((item) => {
				const row = el('tr'), name = el('td'), dot = el('span', 'usage-dot');
				dot.dataset.part = item.id;
				name.append(dot, PARTS[item.id] || item.name);
				row.append(name, el('td', null, compact.format(item.tokens)), el('td', 'muted', share(item.tokens, max)));
				return row;
			}));
			nodes.push(table);
		} else { nodes.push(el('p', 'note muted', t('O Codex informa só o total, sem separar por categoria.'))); }
		for (const section of context.sections) {
			const node = el('details'), old = /** @type {HTMLDetailsElement | null} */ (usage.querySelector(`details[data-section="${section.id}"]`)), label = el('summary', null, `${SECTIONS[section.id]} (${section.rows.length})`), table = el('table');
			node.dataset.section = section.id; label.dataset.key = 'usage:' + section.id;
			node.open = old ? old.open : section.id === 'memory' || section.id === 'agents';
			table.append(...section.rows.map((item) => { const row = el('tr'); row.append(el('td', null, item.name), el('td', 'muted', compact.format(item.tokens))); return row; }));
			node.append(label, table);
			nodes.push(node);
		}
		return nodes;
	}
	function showTask(target) {
		openTask = target;
		tasks.detail = null;
		send('task', target || {});
		keepingFocus(popup, renderMenu, () => popup.querySelector('button') || popup);
	}
	function stopButton(task, owner, label) {
		const node = tool('debug-stop', task.kind === 'agent' ? t('Parar agente') : t('Parar tarefa'), () => send('stopTask', { id: task.id, tab: owner }));
		if (label) { node.append(el('span', null, task.stopping ? t('Parando…') : node.title)); }
		node.dataset.key = 'stop:' + task.id;
		node.disabled = !!task.stopping;
		return node;
	}
	function taskRow(task, owner, depth) {
		const row = el('div', 'task ' + task.status), open = option(`task:${owner}:${task.id}`, task.name, task.activity || TASK_STATUS[task.status][1], undefined, () => showTask({ id: task.id, tab: owner }));
		const facts = el('span', 'task-facts muted');
		facts.append(clock(task), el('span', null, tokensOf(task)));
		open.prepend(taskMark(task.status));
		open.append(facts);
		row.style.setProperty('--depth', String(depth));
		row.append(open);
		if (task.status === 'running') { row.append(stopButton(task, owner, false)); }
		return row;
	}
	/** Cada tarefa logo abaixo de quem a começou. */
	function taskTree(group) {
		const known = new Set(group.tasks.map((task) => task.id)), rows = [];
		const walk = (parent, depth) => { for (const task of group.tasks) { if ((known.has(task.parent) ? task.parent : undefined) === parent && depth < 6) { rows.push(taskRow(task, group.tab, depth)); walk(task.id, depth + 1); } } };
		walk(undefined, 0);
		return rows;
	}
	function taskMenu() {
		if (openTask) { return taskDetail(); }
		if (!tasks.groups.length) { return [el('p', 'note muted', t('Nenhum subagente ou tarefa em segundo plano para mostrar.'))]; }
		const only = tasks.groups.length === 1 && tasks.groups[0].tab === tab;
		return [el('p', 'heading', t('Agentes e tarefas')), ...tasks.groups.flatMap((group) => [...(only ? [] : [el('p', 'muted note', group.tab === tab ? t('Nesta aba') : group.title)]), ...taskTree(group)])];
	}
	function taskDetail() {
		const back = tool('arrow-left', t('Voltar à lista'), () => showTask(null)), task = tasks.detail;
		back.dataset.key = 'task-back';
		const head = el('div', 'task-head');
		head.append(back);
		if (!task || task.id !== openTask?.id || task.tab !== openTask?.tab) { head.append(el('span', 'muted', t('Carregando…'))); return [head]; }
		head.append(taskMark(task.status), el('strong', null, task.name));
		const facts = el('p', 'note');
		facts.append(el('strong', null, task.stopping ? t('Parando…') : TASK_STATUS[task.status][1]), ' · ', clock(task), tokensOf(task) ? ' · ' + tokensOf(task) : '');
		const nodes = [head, facts], about = [task.role, task.model, task.background ? t('segundo plano') : ''].filter(Boolean).join(' · ');
		if (about) { nodes.push(el('p', 'muted note', about)); }
		if (task.activity) { nodes.push(el('p', 'note', task.activity)); }
		const section = (key, title, open, ...children) => {
			const node = el('details'), old = /** @type {HTMLDetailsElement | null} */ (popup.querySelector(`details[data-section="${key}"]`)), label = el('summary', null, title);
			node.dataset.section = key; label.dataset.key = 'section:' + key;
			node.open = old ? old.open : open;
			node.append(label, ...children);
			nodes.push(node);
		};
		if (task.prompt) { section('prompt', task.kind === 'agent' ? t('Pedido') : t('Comando'), task.kind === 'shell', el('pre', null, task.prompt)); }
		if (!task.prompt && task.origin) {
			section('origin', t('Sua mensagem que levou a este agente'), true, el('p', 'muted note', t('O Codex envia o pedido ao subagente criptografado, e por isso ele não aparece aqui.')), el('pre', null, task.origin));
		}
		if (task.toolCount) {
			const rows = el('ul', 'task-tools');
			rows.append(...task.tools.map((item) => {
				const row = el('li', item.status), text = el('span', 'call-summary', item.summary);
				text.title = item.summary;
				row.append(taskMark(item.status), el('strong', null, item.name), text, item.status === 'failed' ? el('span', 'task-failed', t('Falhou')) : '');
				return row;
			}).reverse());
			section('tools', t('Ferramentas ({0})', task.toolCount), true, rows);
		}
		if (task.result) { const body = el('div', 'plan'); body.append(...(task.kind === 'agent' ? markdown(task.result) : [el('pre', null, task.result)])); section('result', t('Resultado'), true, body); }
		const actions = el('div', 'actions task-actions'), log = tool('output', task.kind === 'agent' ? t('Abrir transcript') : t('Abrir saída'), () => send('taskLog', { id: task.id, tab: task.tab }));
		log.append(el('span', null, log.title));
		log.dataset.key = 'task-log';
		actions.append(log);
		if (task.status === 'running') { actions.append(stopButton(task, task.tab, true)); }
		nodes.push(actions);
		return nodes;
	}
	/** Redesenhar entre o apertar e o soltar do botão perderia o clique. */
	let pressing = false, waiting = false;
	popup.addEventListener('pointerdown', () => { pressing = true; });
	for (const name of ['pointerup', 'pointercancel']) { window.addEventListener(name, () => setTimeout(() => { pressing = false; if (waiting) { refreshTasks(); } })); }
	function refreshTasks() {
		waiting = pressing;
		if (pressing || menu !== 'tasks') { return; }
		const { scrollTop } = popup, inner = [...popup.querySelectorAll('details pre, .task-tools, .plan')].map((node) => node.scrollTop);
		keepingFocus(popup, renderMenu, () => popup.querySelector('button') || popup);
		popup.scrollTop = scrollTop;
		popup.querySelectorAll('details pre, .task-tools, .plan').forEach((node, index) => { node.scrollTop = inner[index] || 0; });
	}

	// ---- Barra dos plugins -----------------------------------------------------------

	const TONES = { suggestion: 'var(--chat-accent)', success: 'var(--add-fg)', error: 'var(--del-fg)', warning: 'var(--mod-fg)', inactive: 'var(--muted)' };
	function renderBand() {
		band.hidden = !state.band;
		update(band, [tab, state.band, state.busy], () => state.band ? [el('span', 'muted', t('Do plugin {0}', state.band.plugins.join(', '))), bandNode(state.band.tree)] : []);
	}
	/** Um nó da árvore que o Claude Code manda. shortcut: só Box, Text e Button; de outro tipo aparece o texto de dentro. */
	function bandNode(node) {
		if (typeof node === 'string' || typeof node === 'number') { return String(node); }
		if (!node || typeof node !== 'object') { return ''; }
		const props = node.props || {}, children = (node.children || []).map(bandNode);
		if (node.type === 'Button' && node.press) {
			const button = el('button', props.variant === 'primary' ? 'btn-primary' : null), { plugin, handle } = node.press;
			button.type = 'button';
			button.append(...(children.length ? children : [props.label || '']));
			button.disabled = state.busy;
			// Desligado ele não recebe foco: sem a chave, o foco vai para a caixa.
			if (!state.busy) { button.dataset.key = `band:${plugin}:${props.key}`; }
			button.addEventListener('click', () => send('press', { id: plugin, key: String(handle) }));
			return button;
		}
		const host = el(node.type === 'Box' ? 'div' : 'span', props.dimColor ? 'muted' : null);
		host.append(...children);
		if (node.type === 'Box') {
			Object.assign(host.style, { flexDirection: props.flexDirection || 'row', flexWrap: props.flexDirection === 'column' ? 'nowrap' : 'wrap', alignItems: props.alignItems || '', flexGrow: String(props.flexGrow || 0), columnGap: `${props.gap || 0}ch` });
		} else {
			if (props.color) { host.style.color = TONES[props.color] || props.color; }
			if (props.bold) { host.style.fontWeight = '600'; }
		}
		return host;
	}

	// ---- Caixa de mensagem -----------------------------------------------------------

	function warn(text) {
		warning.textContent = text;
		warning.hidden = !text;
	}
	function editText(text) {
		if (input.value || state.files.length) { warn(t('Esvazie a caixa de mensagem antes de editar.')); return false; }
		input.value = text;
		saveDraft();
		renderSubmit();
		input.focus();
		return true;
	}
	function sendMessage() {
		if (!state || state.missing || !state.hasFolder || state.provider === 'local' && !state.models.length || (!input.value.trim() && !state.files.length)) { return; }
		// Um log colado do terminal traz códigos de cor, e a extensão recusa mensagem com caracteres de controle.
		if (sending.has(tab)) { return; }
		const text = input.value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
		if (text.length > MAX_TEXT) { warn(t('A mensagem excede {0} caracteres. Anexe o texto como arquivo.', MAX_TEXT)); return; }
		const id = String(++sequence);
		sending.set(tab, { id, value: input.value });
		send('send', { text, id });
		renderSubmit();
		openMenu('');
	}
	function saveDraft() {
		if (input.value) { drafts[tab] = input.value; } else { delete drafts[tab]; }
		keepDrafts();
	}
	input.addEventListener('input', () => { warn(''); saveDraft(); renderSubmit(); });
	input.addEventListener('keydown', (event) => {
		if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
			event.preventDefault();
			sendMessage();
		} else if (event.key === '@' && !event.isComposing && state?.hasFolder && (!input.selectionStart || /\s/.test(input.value[input.selectionStart - 1]))) {
			event.preventDefault();
			send('mention');
		} else if (event.key === '/' && !input.value) {
			event.preventDefault();
			openMenu('commands');
		}
	});
	input.addEventListener('paste', async (event) => {
		const data = event.clipboardData;
		if (!data) { return; }
		const text = data.getData('text/plain');
		let files = [...data.files];
		// O Excel e o Word copiam o texto junto com uma imagem dele: vale o texto.
		if (text && data.types.includes('text/html')) { files = []; }
		if (!files.length && input.value.length + text.length > MAX_TEXT) { files = [new window.File([text], t('texto-colado.txt'))]; }
		if (!files.length) {
			// O texto cola como sempre; se for um trecho do editor, a extensão responde com o link que o substitui.
			if (text) { send('pasteCode', { text }); }
			return;
		}
		event.preventDefault();
		// A pessoa pode trocar de aba enquanto o arquivo é lido.
		const target = tab;
		for (const file of files) {
			// Sem `data`, a extensão avisa que não deu: passou do limite ou é uma pasta, que não se lê.
			const bytes = file.size > MAX_PASTE ? undefined : await file.arrayBuffer().then((buffer) => new Uint8Array(buffer), () => undefined);
			send('paste', { key: file.name, data: bytes, tab: target });
		}
	});

	function renderSubmit() {
		const busy = !!state && state.busy, empty = !input.value.trim() && !(state && state.files.length), title = busy ? t('Colocar na fila') : t('Enviar');
		halt.hidden = !busy;
		submit.hidden = busy && empty;
		submit.title = title;
		submit.setAttribute('aria-label', title);
		submit.disabled = sending.has(tab) || !state || state.missing || !state.hasFolder || state.provider === 'local' && !state.models.length || empty;
		// Na caixa o link é só texto: a etiqueta é o que abre a linha antes de enviar.
		const links = [...new Set(Array.from(input.value.matchAll(new RegExp(CODE_LINK, 'g')), (match) => match[1]))];
		update(linked, links, () => links.map((link) => { const node = el('span', 'chip'); node.append(icon('file'), fileLink(link.split('/').pop(), link)); return node; }));
	}

	function renderBar() {
		const current = state.models.find((item) => item.id === state.choice.model);
		const name = current ? current.name : state.choice.model || providerName();
		update(model, [state.starting, name, state.choice.effort], () => [state.starting ? icon('loading codicon-modifier-spin') : '', el('span', 'model-name', name), el('span', 'muted', state.choice.effort ? effortName(state.choice.effort) : '')]);
		model.setAttribute('aria-label', `${t('Agente, modelo e intensidade')}: ${providerName()}, ${model.textContent}`);
		update(mode, state.choice.mode, () => [icon(MODES[state.choice.mode].icon), el('span', null, MODES[state.choice.mode].name)]);
		mode.setAttribute('aria-label', `${t('Modo de permissão')}: ${MODES[state.choice.mode].name}`);
		update(folder, state.folder, () => [icon('folder-opened'), el('span', 'chip-name', state.folder)]);
		folder.title = t('Nova conversa em outra pasta (atual: {0})', state.folder || '');
		folder.setAttribute('aria-label', folder.title);
		const openFile = state.openFile && state.openFile + (state.openLines ? `:${state.openLines}` : '');
		update(chips, [state.chooseFolder, state.files, openFile], () => [...(state.chooseFolder ? [folder] : []), ...state.files.map((file, index) => chip('detach:' + file, file, t('Remover {0}', file), () => send('detach', { key: String(index) }))),
			...(openFile ? [chip('closeFile', openFile, t('Não citar o arquivo aberto'), () => send('closeFile'), t('Arquivo aberto no editor: o agente recebe o caminho dele'))] : [])]);
		input.placeholder = t('Pergunte ao {0}', providerName());
		input.setAttribute('aria-label', input.placeholder);
		document.body.dataset.provider = state.provider;
		past.disabled = !state.hasFolder;
		renderSubmit();
	}
	function chip(key, label, removeTitle, onRemove, title) {
		const node = el('span', 'chip'), remove = tool('close', removeTitle, onRemove);
		node.title = title || label;
		remove.dataset.key = key;
		node.append(icon('file'), el('span', 'chip-name', label), remove);
		return node;
	}
	function providerName(id = state.provider) { return PROVIDERS.find(([provider]) => provider === id)?.[1] ?? 'Claude Code'; }
	function effortName(effort) { return EFFORTS[effort] || effort; }

	// ---- Menus -----------------------------------------------------------------------

	function toggle(name) { openMenu(menu === name ? '' : name); }
	function openMenu(name) {
		if (openTask) { openTask = null; tasks.detail = null; send('task'); }
		menu = name;
		if (name === 'model') { send('localModels'); }
		renderMenu();
		if (name) { const first = /** @type {HTMLElement | null} */ (popup.querySelector('input[type="text"], .option[aria-checked="true"]') || popup.querySelector('button')); if (first) { first.focus(); } }
	}
	function renderMenu() {
		for (const [name, opener] of /** @type {Array<[string, HTMLElement]>} */ ([['share', shareContext], ['commands', commands], ['model', model], ['mode', mode], ['tasks', crew], ['context', meter]])) { opener.setAttribute('aria-expanded', String(menu === name)); }
		popup.hidden = !menu || !state;
		if (popup.hidden) { popup.replaceChildren(); return; }
		popup.replaceChildren(...(menu === 'model' ? modelMenu() : menu === 'mode' ? modeMenu() : menu === 'find' ? findMenu() : menu === 'share' ? shareMenu() : menu === 'tasks' ? taskMenu() : menu === 'context' ? contextMenu() : menu === 'limits' ? limitsMenu() : commandMenu()));
	}
	/** Redesenha o menu aberto quando o estado muda, sem tirar o foco nem o que foi digitado no filtro. */
	function refreshMenu() {
		if (menu === 'context') { contextMenu(); return; }
		if (!menu || menu === 'find' || menu === 'tasks' || menu === 'limits' || menu === 'commands' && popup.childElementCount && state.commands.length === shownCommands) { return; }
		keepingFocus(popup, renderMenu);
	}
	function option(key, name, description, checked, onPick, iconName) {
		const node = el('button', 'option');
		node.type = 'button';
		node.dataset.key = key;
		if (checked !== undefined) { node.setAttribute('role', 'radio'); node.setAttribute('aria-checked', String(checked)); }
		if (iconName) { node.append(icon(iconName)); }
		const body = el('span', 'option-body');
		body.append(el('span', null, name));
		if (description) { body.append(el('span', 'muted', description)); }
		node.append(body);
		if (checked) { node.append(icon('check')); }
		node.addEventListener('click', onPick);
		return node;
	}
	/** Quem entra continua a conversa da aba, mas não no meio de uma resposta. */
	function providerSwitch() {
		const node = el('div', 'switch');
		node.setAttribute('role', 'radiogroup');
		node.setAttribute('aria-label', t('Agente'));
		for (const [id, name] of PROVIDERS) {
			const choice = el('button', null, name);
			choice.type = 'button';
			choice.dataset.key = 'provider:' + id;
			choice.setAttribute('role', 'radio');
			choice.setAttribute('aria-checked', String(id === state.provider));
			choice.disabled = state.busy;
			choice.addEventListener('click', () => send('provider', { key: id }));
			node.append(choice);
		}
		return node;
	}
	function localModelActions() {
		const refresh = option('local:refresh', t('Atualizar modelos locais'), '', undefined, () => send('localModels'), 'refresh');
		const context = el('p', 'muted note', t('O Codex precisa de pelo menos 64 mil tokens de contexto: inicie o Ollama com OLLAMA_CONTEXT_LENGTH=64000.'));
		if (!state.localAvailable) {
			return [el('p', 'muted note', t('Instale e inicie o Ollama em 127.0.0.1:11434 para usar o agente Local.')), context, refresh];
		}
		const add = option('local:add', state.localDownloading ? t('Baixando modelo…') : t('Adicionar modelo'),
			t('Baixe um modelo pelo nome, por exemplo qwen2.5:1.5b.'), undefined, () => send('pullLocalModel'), 'add');
		add.disabled = state.localDownloading;
		return [context, add, refresh];
	}
	function modelMenu() {
		const pick = (item) => option('model:' + item.id, item.name, item.description, item.id === state.choice.model, () => send('model', { key: item.id }));
		const nodes = [el('p', 'heading', t('Agente')), providerSwitch()];
		if (items.length) { nodes.push(el('p', 'muted note', state.busy ? t('Espere a resposta terminar para trocar de agente.')
			: state.provider === 'local' ? t('Ao continuar com um agente na nuvem, o próximo pedido envia o contexto desta conversa a ele.')
				: t('Ao trocar, a conversa continua nesta aba: quem entra recebe o que já foi dito.'))); }
		nodes.push(el('p', 'heading', t('Modelo')));
		if (!state.models.length && (state.provider !== 'local' || state.localAvailable)) {
			nodes.push(el('p', 'muted note', state.starting ? t('Carregando…') : t('Nenhum modelo disponível.')));
		}
		nodes.push(...state.models.filter((item) => !item.extra).map(pick));
		const extra = state.models.filter((item) => item.extra);
		if (extra.length) {
			const more = el('details');
			more.open = extra.some((item) => item.id === state.choice.model) || !!popup.querySelector('details[open]');
			more.append(el('summary', null, t('Mais modelos')), ...extra.map(pick));
			nodes.push(more);
		}
		if (state.provider === 'local') { nodes.push(...localModelActions()); }
		const current = state.models.find((item) => item.id === state.choice.model);
		if (current && current.efforts.length) {
			const row = el('label', 'effort'), range = el('input'), name = el('span', 'muted', state.choice.effort ? effortName(state.choice.effort) : '');
			range.type = 'range';
			range.min = '0';
			range.max = String(current.efforts.length - 1);
			range.value = String(Math.max(0, current.efforts.indexOf(state.choice.effort)));
			range.dataset.key = 'effort';
			const describe = () => { name.textContent = effortName(current.efforts[Number(range.value)]); range.setAttribute('aria-valuetext', name.textContent); };
			if (state.choice.effort) { describe(); }
			range.addEventListener('input', describe);
			range.addEventListener('change', () => send('effort', { key: current.efforts[Number(range.value)] }));
			row.append(el('span', null, t('Intensidade')), name, range);
			nodes.push(row);
		}
		return nodes;
	}
	function shareMenu() {
		const pick = (command, name, description, iconName, disabled) => {
			const node = option('share:' + command, name, description, undefined, () => { close(); send(command); }, iconName);
			node.disabled = disabled;
			return node;
		};
		return [pick('import', t('Importar contexto'), t('Abre a conversa que outra pessoa exportou'), 'cloud-download', !state.hasFolder),
			pick('export', t('Exportar contexto'), state.busy ? t('Espere a resposta terminar para exportar o contexto.') : t('Salva esta conversa em um arquivo para outra pessoa continuar'), 'export', state.busy || !items.length)];
	}
	function modeMenu() {
		const current = state.models.find((item) => item.id === state.choice.model);
		return [el('p', 'heading', t('Modo')), ...state.modes.filter((id) => id !== 'auto' || state.provider !== 'local' && (!current || current.auto))
			.map((id) => option('mode:' + id, MODES[id].name, MODES[id][state.provider === 'local' ? 'codex' : state.provider], id === state.choice.mode, () => { send('mode', { key: id }); close(); }, MODES[id].icon))];
	}
	function findMenu() {
		const filter = el('input'), found = el('div', 'options');
		filter.type = 'text';
		filter.placeholder = t('Buscar na conversa');
		filter.setAttribute('aria-label', filter.placeholder);
		const draw = () => {
			const query = plain(filter.value.trim());
			const nodes = [];
			if (query) {
				for (let i = items.length - 1; i >= 0 && nodes.length < 50; i--) {
					const item = items[i], text = item.text || [item.name, item.detail, item.output].filter(Boolean).join(' ');
					const at = plain(text).indexOf(query);
					if (at < 0) { continue; }
					const snippet = text.slice(Math.max(0, at - 30), at + query.length + 60);
					nodes.push(option('find:' + i, snippet, providerName(item.by), undefined, () => {
						close();
						const node = log.children[i];
						if (node) { node.scrollIntoView({ block: 'center' }); node.classList.add('match'); setTimeout(() => node.classList.remove('match'), 2500); }
					}));
				}
				if (!nodes.length) { nodes.push(el('p', 'muted note', t('Nenhuma mensagem encontrada.'))); }
			}
			found.replaceChildren(...nodes);
		};
		filter.addEventListener('input', draw);
		filter.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); found.querySelector('button')?.click(); } });
		return [filter, found];
	}
	let shownCommands = 0;
	function commandMenu() {
		shownCommands = state.commands.length;
		const filter = el('input'), found = el('div', 'options');
		filter.type = 'text';
		filter.placeholder = t('Filtrar comandos…');
		filter.setAttribute('aria-label', t('Filtrar comandos'));
		// A lista é refeita quando os comandos do agente chegam: o digitado e o foco continuam.
		filter.dataset.key = 'filter';
		filter.value = /** @type {HTMLInputElement | null} */ (popup.querySelector('[data-key="filter"]'))?.value || '';
		const actions = [
			{ text: t('Buscar na conversa'), description: '', run: () => openMenu('find') },
			{ text: t('Adicionar contexto à mensagem'), description: '@', run: () => { close(); send('mention'); } },
			{ text: t('Anexar arquivos'), description: '', run: attachFiles },
			{ text: t('Importar contexto'), description: '', run: () => { close(); send('import'); } },
			{ text: t('Exportar contexto'), description: '', run: () => { close(); send('export'); } },
			{ text: t('Nova conversa'), description: '', run: () => { close(); send('new'); } },
			{ text: t('Trocar agente, modelo ou intensidade'), description: '', run: () => openMenu('model') },
		];
		const insert = (text) => { input.setRangeText(text, 0, 0, 'end'); input.dispatchEvent(new Event('input')); close(); };
		const draw = () => {
			const query = plain(filter.value);
			const matches = (command) => plain(command.text).includes(query) || plain(command.description).includes(query);
			// Quem digita o nome espera vê-lo antes de quem só o cita na descrição.
			const agent = state.commands.filter(matches).sort((a, b) => Number(plain(b.text).includes(query)) - Number(plain(a.text).includes(query)));
			const nodes = [...actions.filter(matches).map((command) => option(command.text, command.text, '', undefined, command.run)),
				...agent.map((command) => option(command.text, command.text, command.description, undefined, () => insert(command.text + ' ')))];
			found.replaceChildren(...(nodes.length ? nodes : [el('p', 'muted note', t('Nenhum comando encontrado.'))]));
		};
		filter.addEventListener('input', draw);
		filter.addEventListener('keydown', (event) => {
			if (event.key !== 'Enter' || event.isComposing) { return; }
			event.preventDefault();
			const first = found.querySelector('button');
			if (first) { first.click(); }
		});
		draw();
		return [filter, found];
	}
	function plain(text) { return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/^\//, ''); }
	function close() { openMenu(''); input.focus(); }
	popup.addEventListener('keydown', (event) => {
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' || /** @type {HTMLInputElement} */ (event.target).type === 'range') { return; }
		const stops = /** @type {HTMLElement[]} */ ([...popup.querySelectorAll('input[type="text"], button:not(:disabled), summary')].filter((node) => /** @type {HTMLElement} */ (node).offsetParent));
		const next = stops[stops.indexOf(/** @type {HTMLElement} */ (document.activeElement)) + (event.key === 'ArrowDown' ? 1 : -1)];
		if (next) { event.preventDefault(); next.focus(); }
	});
	document.addEventListener('keydown', (event) => {
		if (event.key === 'Escape' && menu) { close(); }
		if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') { event.preventDefault(); openMenu('find'); }
	});
	document.addEventListener('click', (event) => { if (menu && event.target instanceof Node && event.target.isConnected && !dock.contains(event.target)) { openMenu(''); } });
	input.addEventListener('focus', () => { if (menu) { openMenu(''); } });

	// ---- Conversa --------------------------------------------------------------------

	/** Acompanha o fim só se a pessoa já estava nele: quem subiu para ler não é puxado de volta. */
	function keepingEnd(draw) {
		const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
		draw();
		if (atEnd) { log.scrollTop = log.scrollHeight; }
	}
	function renderAll() {
		log.replaceChildren(...items.map((_item, index) => renderAt(index)));
		log.scrollTop = log.scrollHeight;
		renderEmpty();
	}
	function renderEmpty() {
		const old = log.querySelector('.empty');
		if (old) { old.remove(); }
		const status = log.querySelector('.working');
		const working = state && items.length && state.busy && !items.some((item) => item.kind === 'ask' && !item.answer);
		if (working && status?.classList.contains('muted')) { return; }
		if (status) { status.remove(); }
		if (!state) { return; }
		if (items.length) {
			if (working) {
				const indicator = el('p', 'working muted');
				indicator.append(icon('loading codicon-modifier-spin'), el('span', null, t('Trabalhando…')));
				log.append(indicator);
			} else if (state.missing || state.signedOut.includes(state.provider)) {
				const notice = el('div', 'working');
				notice.append(...(state.missing ? installNotice() : [loginButton(state.provider)]));
				log.append(notice);
			}
			return;
		}
		const box = el('div', 'empty');
		box.append(el('p', 'title', providerName()), providerSwitch());
		if (!state.hasFolder) { box.append(el('p', 'muted', t('Abra a pasta de um projeto para iniciar uma conversa.'))); } else if (state.missing) { box.append(...installNotice()); }
		if (state.provider === 'local' && !state.models.length) { box.append(...localModelActions()); }
		if (state.provider !== 'local' && state.signedOut.length) { box.append(el('p', 'muted', t('Entre com a sua conta para começar. O login é concluído no terminal e no navegador.')), ...state.signedOut.map(loginButton)); }
		log.append(box);
	}
	function installNotice() {
		const install = el('button', 'btn-primary', t('Ver na loja'));
		install.type = 'button';
		install.dataset.key = 'install';
		install.addEventListener('click', () => send('install'));
		return [el('p', 'muted', t('Para usar este chat, instale a extensão oficial do {0}.', state.provider === 'local' ? 'Codex' : providerName())), install];
	}
	function loginButton(id) {
		const node = el('button', 'btn-primary', t('Fazer login no {0}', providerName(id)));
		node.type = 'button';
		node.dataset.key = 'login:' + id;
		node.addEventListener('click', () => send('login', { key: id }));
		return node;
	}
	/** Marca onde a conversa passou de um agente para o outro e onde o contexto importado começa e termina. */
	function renderAt(index) {
		const node = renderItem(items[index]), before = items[index - 1], by = items[index].by;
		node.dataset.provider = by;
		if (before && before.by !== by) { node.dataset.handoff = `${providerName(before.by)} → ${providerName(by)}`; }
		if (items[index].imported !== (before && before.imported)) { node.dataset.handoff = items[index].imported ? t('Contexto importado') : t('Fim do contexto importado'); }
		return node;
	}
	function renderItem(item) {
		if (item.kind === 'user') {
			const node = el('div', 'user');
			// As partes ímpares são os links de trechos colados.
			node.append(...item.text.split(CODE_LINK).map((part, index) => (index % 2 ? fileLink(part, part) : part)));
			if (item.text) {
				const edit = tool('edit', t('Editar e reenviar o texto'), () => {
					if (editText(item.text) && item.files.length) { warn(t('Anexe novamente antes de enviar: {0}', item.files.join(', '))); }
				});
				edit.classList.add('copy');
				node.append(edit);
			}
			if (item.uuid) {
				const back = tool('discard', t('Voltar para antes desta mensagem'), () => {
					if (input.value || state.files.length) { warn(t('Esvazie a caixa de mensagem antes de editar.')); return; }
					send('rewind', { id: item.uuid });
				});
				back.classList.add('copy');
				node.append(back);
			}
			if (item.files.length) { node.append(el('div', 'muted files', item.files.join(', '))); }
			return node;
		}
		if (item.kind === 'assistant') {
			const node = el('div', 'assistant'), effort = item.effort ? ` (${effortName(item.effort)})` : '';
			// Do histórico vem só o agente: o modelo de cada resposta antiga não é lido.
			node.append(el('span', 'by muted', providerName(item.by) + (item.model ? ` - ${item.model}${effort}` : '')), copyButton(t('Copiar resposta'), item.text), ...markdown(item.text));
			return node;
		}
		if (item.kind === 'tool') { return renderTool(item); }
		if (item.kind === 'ask') { return renderAsk(item); }
		const node = el('div', 'error');
		node.setAttribute('role', 'alert');
		node.append(icon('error'), el('span', null, item.text));
		return node;
	}
	function renderTool(item) {
		const node = el('details', 'call ' + item.status), summary = el('summary');
		node.dataset.tool = ({ Bash: 'terminal', Read: 'read', Edit: 'edit', Write: 'edit', MultiEdit: 'edit', Grep: 'search', Glob: 'search', WebSearch: 'search', WebFetch: 'search' })[item.name] || 'tool';
		const status = { running: ['loading codicon-modifier-spin', t('em andamento')], done: ['check', t('concluída')], failed: ['error', t('falhou')], stopped: ['circle-slash', t('interrompida')] }[item.status];
		const mark = icon(status[0]);
		mark.removeAttribute('aria-hidden');
		mark.setAttribute('role', 'img');
		mark.setAttribute('aria-label', status[1]);
		const badge = el('span', 'call-state', status[1]);
		badge.setAttribute('aria-hidden', 'true');
		const description = el('span', 'call-summary', item.summary);
		description.title = item.summary;
		summary.append(mark, el('strong', null, item.name), description, badge);
		node.append(summary, el('pre', null, item.detail));
		if (item.output) { node.append(el('pre', 'output', item.output)); }
		return node;
	}
	/** Um campo do formulário. `read` devolve a lista de respostas, vazia se ficou em branco. */
	function renderField(field, name, value) {
		const node = el('fieldset');
		node.append(el('legend', null, field.title));
		if (field.description) { node.append(el('p', 'muted', field.description)); }
		const typed = el('input');
		typed.type = field.secret ? 'password' : field.number ? 'number' : 'text';
		if (field.number) { typed.step = 'any'; }
		typed.value = value.find((item) => !field.options.some((option) => option.value === item)) || '';
		const picks = [];
		const pick = (option, checked) => {
			const label = el('label'), box = el('input'), body = el('span', 'option-body');
			box.type = field.multiple ? 'checkbox' : 'radio';
			box.name = name;
			box.checked = checked;
			body.append(el('span', null, option.label));
			if (option.description) { body.append(el('span', 'muted', option.description)); }
			label.append(box, body);
			node.append(label);
			if (option.preview) { node.append(el('pre', null, option.preview)); }
			picks.push({ box, read: () => option.value });
			return box;
		};
		for (const option of field.options) { pick(option, value.includes(option.value)); }
		typed.setAttribute('aria-label', picks.length ? t('Outra resposta') : field.title);
		if (!picks.length) { node.append(typed); } else if (field.other) {
			const own = pick({ label: t('Outra resposta') }, !!typed.value);
			picks[picks.length - 1].read = () => typed.value;
			// Escrever já escolhe a resposta própria; escolher outra opção não apaga o texto.
			typed.addEventListener('input', () => { own.checked = !!typed.value; });
			node.append(typed);
		}
		const check = () => {
			const own = picks[field.options.length], chosen = picks.some((item) => item.box.checked);
			typed.required = picks.length ? !!own && own.box.checked : !!field.required;
			if (picks.length) { picks[0].box.setCustomValidity(field.required && !chosen ? t('Escolha uma resposta.') : ''); }
		};
		node.addEventListener('input', check);
		check();
		return { node, read: () => picks.length ? picks.filter((item) => item.box.checked).map((item) => item.read()) : typed.value ? [typed.value] : [] };
	}
	function renderAsk(item) {
		const form = item.fields && !item.answer, node = el(form ? 'form' : 'div', 'ask' + (item.answer ? ' answered' : ''));
		const plan = item.name === 'ExitPlanMode', draft = `${tab}:${item.id}`;
		// Os ids recomeçam com o processo do agente: um rascunho esquecido apareceria no formulário de outro servidor.
		if (item.answer) { delete filled[draft]; }
		node.append(el('p', 'ask-title', plan ? t('Aprovar este plano?') : item.fields ? t('{0} pergunta', item.name) : item.link ? t('{0} pede para abrir um endereço', item.name) : t('Permitir {0}?', item.name)));
		if (item.from) { node.append(el('p', 'muted', t('Pedido do subagente {0}', item.from))); }
		if (item.reason) { node.append(el('p', 'muted', item.reason)); }
		if (plan) { const body = el('div', 'plan'); body.append(...markdown(item.detail)); node.append(body); } else if (item.detail) { node.append(el('pre', null, item.detail)); }
		if (item.answers && item.fields.length) {
			for (const field of item.fields) {
				const answer = item.answers[field.id].map((value) => (field.options.find((option) => option.value === value) || { label: value }).label).join(', ');
				node.append(el('p', 'answered-field muted', field.title), el('p', null, answer || t('Sem resposta')));
			}
			return node;
		}
		if (item.answer) {
			node.append(el('p', 'muted', { allow: t('Permitido'), always: t('Permitido nesta conversa'), deny: t('Recusado'), closed: t('O pedido expirou sem resposta') }[item.answer]));
			return node;
		}
		const before = filled[draft] || {};
		const fields = (form ? item.fields : []).map((field) => ({ id: field.id, secret: field.secret, ...renderField(field, `${item.id}:${field.id}`, before[field.id] || field.value || []) }));
		const read = (list) => Object.fromEntries(list.map((field) => [field.id, field.read()]));
		const answer = (key) => { send('answer', { id: item.id, key, text: form && key === 'allow' ? JSON.stringify(read(fields)) : undefined }); input.focus(); };
		node.append(...fields.map((field) => field.node));
		if (form) {
			node.addEventListener('input', () => { filled[draft] = read(fields.filter((field) => !field.secret)); keepDrafts(); });
			node.addEventListener('submit', (event) => { event.preventDefault(); answer('allow'); });
		}
		const actions = el('div', 'actions');
		for (const [key, label, className] of [['allow', form ? (fields.length ? t('Responder') : t('Aceitar')) : item.link ? t('Abrir no navegador') : t('Permitir'), 'btn-primary'], ...(item.canRemember && !plan ? [['always', t('Permitir nesta conversa'), 'btn-secondary']] : []), ['deny', t('Recusar'), 'btn-secondary']]) {
			const button = el('button', className, label);
			button.type = form && key === 'allow' ? 'submit' : 'button';
			if (button.type === 'button') { button.addEventListener('click', () => answer(key)); }
			actions.append(button);
		}
		node.append(actions);
		return node;
	}

	// ---- Markdown: o que os agentes escrevem, montado sem interpretar HTML -------------

	const HEADING = /^\s{0,3}(#{1,6})\s+(.*)/, FENCE = /^\s*(`{3,}|~{3,})/, BULLET = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)/,
		QUOTE = /^\s{0,3}>\s?/, RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/, DIVIDER = /^\s*\|?(\s*:?-+:?\s*\|)*\s*:?-+:?\s*\|?\s*$/;
	const cells = (line) => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'));

	function markdown(source) {
		const blocks = [], lines = source.split('\n');
		/** As listas abertas, da de fora para a de dentro. */
		const lists = [];
		let paragraph = [];
		const flush = () => { if (paragraph.length) { const node = el('p'); inline(node, paragraph.join('\n')); blocks.push(node); paragraph = []; } };
		const close = () => { flush(); lists.length = 0; };
		for (let index = 0; index < lines.length; index += 1) {
			const line = lines[index], fence = FENCE.exec(line), heading = HEADING.exec(line), bullet = BULLET.exec(line);
			if (fence) {
				const code = [];
				while (++index < lines.length && !(lines[index].trim().startsWith(fence[1]) && !lines[index].trim().slice(fence[1].length).replace(/[`~]/g, ''))) { code.push(lines[index]); }
				close();
				const box = el('div', 'code'), text = code.join('\n');
				box.append(el('pre', null, text), copyButton(t('Copiar código'), text));
				blocks.push(box);
			} else if (heading) {
				close();
				const node = el('h' + heading[1].length, 'md-heading');
				inline(node, heading[2]);
				blocks.push(node);
			} else if (QUOTE.test(line)) {
				close();
				const quoted = [line.replace(QUOTE, '')];
				// Como no Markdown, a linha sem `>` logo abaixo continua o parágrafo citado.
				const continues = (next) => QUOTE.test(next) || !!quoted[quoted.length - 1].trim() && !!next.trim() && ![FENCE, HEADING, BULLET, RULE].some((start) => start.test(next));
				while (index + 1 < lines.length && continues(lines[index + 1])) { quoted.push(lines[++index].replace(QUOTE, '')); }
				const node = el('blockquote');
				node.append(...markdown(quoted.join('\n')));
				blocks.push(node);
			} else if (RULE.test(line)) {
				close();
				blocks.push(el('hr'));
			} else if (bullet) {
				flush();
				const tag = bullet[2] ? 'ol' : 'ul', indent = bullet[1].length;
				while (lists.length && indent < lists[lists.length - 1].indent) { lists.pop(); }
				let top = lists[lists.length - 1];
				const deeper = !!top && indent >= top.indent + 2;
				if (!top || deeper || top.node.tagName.toLowerCase() !== tag) {
					const node = el(tag);
					if (bullet[2]) { node.start = Number(bullet[2]); }
					if (!deeper) { lists.pop(); }
					const outer = lists[lists.length - 1];
					if (outer) { outer.node.lastElementChild.append(node); } else { blocks.push(node); }
					lists.push(top = { indent, node });
				}
				const item = el('li'), task = /^\[([ xX])\]\s+(.*)/.exec(bullet[3]);
				if (task) {
					const box = el('input');
					box.type = 'checkbox';
					box.disabled = true;
					box.checked = task[1] !== ' ';
					item.className = 'task';
					item.append(box);
				}
				inline(item, task ? task[2] : bullet[3]);
				top.node.append(item);
			} else if (line.includes('|') && (lines[index + 1] || '').includes('|') && DIVIDER.test(lines[index + 1])) {
				close();
				const sides = cells(lines[++index]).map((cell) => (!cell.endsWith(':') ? null : cell.startsWith(':') ? 'center' : 'right'));
				const box = el('div', 'md-table'), table = el('table');
				const row = (tag, text) => {
					const node = el('tr'), values = cells(text);
					sides.forEach((side, column) => { const cell = el(tag, side); inline(cell, values[column] || ''); node.append(cell); });
					table.append(node);
				};
				row('th', line);
				while ((lines[index + 1] || '').includes('|')) { row('td', lines[++index]); }
				box.append(table);
				blocks.push(box);
			} else if (!line.trim()) {
				flush();
			} else if (lists.length && /^\s{2,}/.test(line)) {
				const item = lists[lists.length - 1].node.lastElementChild;
				item.append('\n'); inline(item, line.trim());
			} else { lists.length = 0; paragraph.push(line); }
		}
		flush();
		return blocks;
	}
	function inline(node, text) {
		// Rotas como `app/(auth)/[[...slug]]/page.tsx` trazem parênteses e colchetes aos pares, no texto e no caminho.
		// Um `*` ou `_` colado a letra ou barra é caminho ou glob, não itálico.
		const pattern = /(`+)([\s\S]+?)\1(?!`)|\*\*(\S(?:[\s\S]*?\S)?)\*\*(?!\*)|\[((?:[^[\]\n]|\[(?:[^[\]\n]|\[[^[\]\n]*\])*\]){1,500})\]\(((?:[^()\s]|\([^()\s]*\))+)\)|~~(\S(?:[\s\S]*?\S)?)~~|(?<![\w*/.\\])\*(?![\s*])((?:\*\*[^*]+\*\*|[^*])+?)(?<![\s/\\])\*(?![\w*])|(?<![\w/\\])_(?![\s_])([^_]+?)(?<![\s/\\])_(?![\w/\\])|(https?:\/\/[^\s<>`]*[^\s<>`.,;:!?'"*_~)\]}])/g;
		let last = 0;
		const wrap = (tag, inner) => { const child = el(tag); inline(child, inner); node.append(child); };
		const web = (label, address) => { const link = el('a', null, label); link.href = address; link.title = address; node.append(link); };
		for (const match of text.matchAll(pattern)) {
			node.append(text.slice(last, match.index));
			last = match.index + match[0].length;
			const [, , code, strong, label, href, struck, star, under, address] = match;
			if (code !== undefined) {
				// `src/a.ts:10` é como o Claude cita um arquivo no terminal.
				const span = el('code', null, /^[^\s:]+\.\w+:\d+(?:[-:]\d+)*$/.test(code) ? null : code);
				if (!span.textContent) { span.append(fileLink(code, code)); }
				node.append(span);
			} else if (strong !== undefined) {
				wrap('strong', strong);
			} else if (struck !== undefined) {
				wrap('del', struck);
			} else if (star !== undefined || under !== undefined) {
				wrap('em', star ?? under);
			} else if (address !== undefined) {
				web(address, address);
			} else if (/^https?:\/\//i.test(href)) {
				web(label, href);
			} else if (/^(?:#|[a-z][\w+.-]+:(?!\d))/i.test(href)) {
				// Outro esquema ou uma âncora: não há o que abrir.
				const other = el('code', null, label);
				other.title = href;
				node.append(other);
			} else { node.append(fileLink(label, href)); }
		}
		node.append(text.slice(last));
	}

	// ---- Mensagens da extensão ---------------------------------------------------------

	const dirty = new Set();
	function redraw(index) {
		const old = log.children[index], next = renderAt(index);
		const focused = !!old && old.classList.contains('call') && old.contains(document.activeElement);
		if (old && old.classList.contains('call') && next instanceof HTMLDetailsElement) { next.open = /** @type {HTMLDetailsElement} */ (old).open; }
		if (old && !old.matches('.working, .empty')) { old.replaceWith(next); } else { log.insertBefore(next, old || null); }
		if (focused) { next.querySelector('summary')?.focus({ preventScroll: true }); }
	}
	window.addEventListener('message', (event) => {
		const data = event.data;
		if (!data) { return; }
		if (data.type === 'accepted') {
			const sent = sending.get(data.tab);
			if (!sent || sent.id !== data.id) { return; }
			sending.delete(data.tab);
			if (drafts[data.tab] === sent.value) {
				delete drafts[data.tab];
				keepDrafts();
				if (tab === data.tab) { input.value = ''; warn(''); }
			}
			renderSubmit();
		} else if (data.type === 'insert' && data.tab === tab) {
			const text = data.text + '\n';
			if (input.value.length + text.length > MAX_TEXT) { warn(t('A mensagem excede {0} caracteres. Anexe o texto como arquivo.', MAX_TEXT)); return; }
			input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end');
			input.dispatchEvent(new Event('input'));
			input.focus();
		} else if (data.type === 'pasteLink' && data.tab === tab) {
			const pasted = data.text.replace(/\r\n?/g, '\n'), at = input.value.lastIndexOf(pasted);
			if (at < 0) { return; }
			input.setRangeText(data.link + (pasted.endsWith('\n') ? '\n' : ''), at, at + pasted.length, 'end');
			input.dispatchEvent(new Event('input'));
		} else if (data.type === 'edit') {
			if (data.tab !== tab) {
				// A volta a uma mensagem terminou com a pessoa em outra aba: o texto espera como rascunho da aba dele.
				if (!data.id) { const text = [data.text, drafts[data.tab]].filter(Boolean).join('\n\n'); if (text) { drafts[data.tab] = text; keepDrafts(); } }
				return;
			}
			if (!editText(data.text)) { return; }
			if (data.id) { send('queueTake', { id: data.id }); } else if (data.files.length) { warn(t('Anexe novamente antes de enviar: {0}', data.files.join(', '))); }
		} else if (data.type === 'state') {
			state = data;
			for (const id of Object.keys(drafts)) { if (!data.tabs.some((item) => item.id === id)) { delete drafts[id]; } }
			for (const key of Object.keys(filled)) { if (!data.tabs.some((item) => item.waiting && key.startsWith(`${item.id}:`))) { delete filled[key]; } }
			renderTabs(); renderQueue(); renderBand(); renderBar(); renderCrew(); renderMeter(); refreshMenu(); keepingEnd(() => keepingFocus(log, renderEmpty));
		} else if (data.type === 'limits') {
			limits = data.providers;
			if (data.manual) { refreshingLimits = false; }
			if (data.open) { openMenu('limits'); } else if (menu === 'limits') { keepingFocus(popup, renderMenu); }
		} else if (data.type === 'tasks') {
			tasks = data;
			renderCrew(); refreshTasks();
		} else if (data.type === 'items') {
			items = data.items;
			dirty.clear();
			if (data.tab !== tab) {
				// O digitado antes da primeira resposta ainda não tem aba: fica na que chegou.
				if (!tab && input.value) { drafts[data.tab] = [drafts[data.tab], input.value].filter(Boolean).join('\n'); keepDrafts(); }
				tab = data.tab;
				warn('');
				input.value = drafts[tab] || '';
				openMenu('');
				input.focus();
			}
			renderAll();
		} else if (data.type === 'item') {
			keepingEnd(() => {
				if (!items.length) { log.replaceChildren(); }
				items[data.index] = data.item;
				redraw(data.index);
				if (data.item.kind === 'user') { log.scrollTop = log.scrollHeight; }
			});
		} else if (data.type === 'delta' && items[data.index]) {
			items[data.index].text += data.text;
			// Um desenho por quadro, por mais pedaços que cheguem.
			if (!dirty.size) { requestAnimationFrame(() => { keepingEnd(() => dirty.forEach(redraw)); dirty.clear(); }); }
			dirty.add(data.index);
		}
	});
	renderSubmit();
	send('ready');
	input.focus();
})();
