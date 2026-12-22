// View Chat: as abas, a conversa da aba à vista, a fila e a caixa de mensagem, com o agente, o modelo, a
// intensidade, os comandos, os arquivos e o modo. A extensão guarda as conversas; aqui só se desenha.
// Tudo entra por textContent: nada do que o agente escreve é interpretado como HTML.
(function () {
	const { t } = window.launcherL10n;
	const vscode = acquireVsCodeApi();
	const root = /** @type {HTMLElement} */ (document.getElementById('root'));
	const PROVIDERS = [['claude', 'Claude Code'], ['codex', 'Codex']];
	const EFFORTS = { minimal: t('Mínima'), low: t('Baixa'), medium: t('Média'), high: t('Alta'), xhigh: t('Muito alta'), max: t('Máxima') };
	const MODES = {
		manual: { icon: 'shield', name: t('Manual'), claude: t('Pergunta antes de editar e da maioria dos comandos'), codex: t('Pergunta antes de editar e da maioria dos comandos') },
		acceptEdits: { icon: 'code', name: t('Aceitar edições'), claude: t('Edita os arquivos do projeto sem perguntar'), codex: t('Edita e roda comandos na pasta do projeto, sem rede; pergunta para sair dela') },
		plan: { icon: 'checklist', name: t('Plano'), claude: t('Explora e apresenta um plano antes de editar'), codex: t('Só lê a pasta; pergunta antes de editar') },
		auto: { icon: 'sparkle', name: t('Automático'), claude: t('Executa o que julga de menor risco, bloqueia o resto e raramente pergunta'), codex: t('Edita na pasta do projeto; uma revisão automática decide os pedidos para sair dela') },
	};
	/** Os mesmos limites de `validateMessage` (src/history.ts). */
	const MAX_TEXT = 400_000, MAX_PASTE = 20 * 1024 * 1024;
	let state = null;
	let items = [];
	/** Aba à vista: a dona de `items`, para onde vai tudo o que a pessoa faz. */
	let tab = '';
	/** O que ficou por enviar em cada aba. */
	const drafts = (vscode.getState() || {}).drafts || {};
	/** Menu aberto: 'model', 'commands' ou 'mode'. */
	let menu = '';

	// ---- Estrutura fixa --------------------------------------------------------------

	const log = el('div', 'log');
	log.setAttribute('role', 'log');
	const popup = el('div', 'popup');
	popup.hidden = true;
	const input = el('textarea');
	input.rows = 1;
	const composer = el('div', 'composer');
	const chips = el('div', 'chips');
	const attach = tool('add', t('Anexar arquivos'), () => send('attach'));
	const commands = tool('terminal', t('Comandos (/)'), () => toggle('commands'));
	const model = tool('', t('Agente, modelo e intensidade'), () => toggle('model'));
	const mode = tool('', t('Modo de permissão'), () => toggle('mode'));
	const halt = tool('debug-stop', t('Parar'), () => send('stop'));
	const submit = tool('arrow-up', t('Enviar'), sendMessage);
	for (const button of [halt, submit]) { button.classList.add('submit'); }
	mode.classList.add('mode');
	for (const opener of [commands, model, mode]) { opener.setAttribute('aria-haspopup', 'dialog'); }
	const bar = el('div', 'bar');
	bar.append(attach, commands, model, el('span', 'spacer'), mode, halt, submit);
	composer.append(chips, input, bar);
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
	const dock = el('div', 'dock');
	dock.append(popup, queue, composer);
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
	function send(command, extra) { vscode.postMessage(Object.assign({ command, tab: tab || undefined }, extra || {})); }
	/** Redesenha sem tirar o foco do controle em que a pessoa está. */
	function keepingFocus(host, draw) {
		const active = /** @type {HTMLElement | null} */ (document.activeElement);
		const key = active && host.contains(active) ? active.dataset.key : undefined;
		draw();
		if (key) { (/** @type {HTMLElement | undefined} */ ([...host.querySelectorAll('[data-key]')].find((node) => /** @type {HTMLElement} */ (node).dataset.key === key)) || input).focus(); }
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
	function renderTabs() {
		update(tabs, [tab, state.tabs], () => state.tabs.map((item) => {
			const agent = item.provider === 'codex' ? 'Codex' : 'Claude Code', name = item.title || agent;
			const status = item.waiting ? t('espera a sua permissão') : item.busy ? t('em andamento') : '';
			const node = el('span', 'tab'), open = el('button', 'tab-open'), close = tool('close', t('Fechar {0}', name), () => send('closeTab', { key: item.id }));
			node.dataset.provider = item.provider;
			open.type = 'button';
			open.dataset.key = 'tab:' + item.id;
			close.dataset.key = 'close:' + item.id;
			open.title = [name === agent ? '' : agent, name, status].filter(Boolean).join(' · ');
			open.setAttribute('aria-label', open.title);
			if (item.id === tab) { open.setAttribute('aria-current', 'true'); }
			open.append(icon(item.waiting ? 'bell' : item.busy ? 'loading codicon-modifier-spin' : 'comment'), el('span', 'tab-name', name));
			open.addEventListener('click', () => { if (item.id === tab) { input.focus(); } else { send('selectTab', { key: item.id }); } });
			node.append(open, close);
			return node;
		}));
		const current = tabs.querySelector('[aria-current]');
		if (current && shownTab !== tab) { shownTab = tab; /** @type {HTMLElement} */ (current.parentElement).scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
	}
	function renderQueue() {
		queue.hidden = !state.queue.length;
		update(queue, state.queue, () => state.queue.map((item, index) => {
			const node = el('li', item.paused ? 'paused' : null), text = item.text.trim() || item.files.join(', ');
			const action = (command, iconName, title) => { const button = tool(iconName, title, () => send(command, { id: item.id })); button.dataset.key = command + ':' + item.id; return button; };
			const up = action('queueUp', 'arrow-up', t('Subir na fila'));
			up.disabled = index === 0;
			const label = el('span', 'queue-text', text);
			label.title = text;
			node.append(icon(item.paused ? 'debug-pause' : 'clock'), label);
			if (item.paused) { node.append(el('span', 'muted', t('Pausada'))); }
			node.append(up, action('queueToggle', item.paused ? 'play' : 'debug-pause', item.paused ? t('Liberar para envio') : t('Pausar na fila')), action('queueCancel', 'close', t('Tirar da fila')));
			return node;
		}));
	}

	// ---- Caixa de mensagem -----------------------------------------------------------

	function sendMessage() {
		if (!state || state.missing || !state.hasFolder || (!input.value.trim() && !state.files.length)) { return; }
		// Um log colado do terminal traz códigos de cor, e a extensão recusa mensagem com caracteres de controle.
		send('send', { text: input.value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '') });
		input.value = '';
		saveDraft();
		openMenu('');
	}
	function saveDraft() {
		if (input.value) { drafts[tab] = input.value; } else { delete drafts[tab]; }
		vscode.setState({ drafts });
	}
	input.addEventListener('input', () => { saveDraft(); renderSubmit(); });
	input.addEventListener('keydown', (event) => {
		if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
			event.preventDefault();
			sendMessage();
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
		if (!files.length) { return; }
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
		submit.disabled = !state || state.missing || !state.hasFolder || empty;
	}

	function renderBar() {
		const current = state.models.find((item) => item.id === state.choice.model);
		const name = current ? current.name : state.choice.model || providerName();
		model.replaceChildren(state.starting ? icon('loading codicon-modifier-spin') : '', el('span', 'model-name', name), el('span', 'muted', state.choice.effort ? effortName(state.choice.effort) : ''));
		model.setAttribute('aria-label', `${t('Agente, modelo e intensidade')}: ${providerName()}, ${model.textContent}`);
		mode.replaceChildren(icon(MODES[state.choice.mode].icon), el('span', null, MODES[state.choice.mode].name));
		mode.setAttribute('aria-label', `${t('Modo de permissão')}: ${MODES[state.choice.mode].name}`);
		chips.replaceChildren(...state.files.map((file, index) => chip(file, t('Remover {0}', file), () => send('detach', { key: String(index) }))),
			...(state.openFile ? [chip(state.openFile, t('Não citar o arquivo aberto'), () => send('closeFile'), t('Arquivo aberto no editor: o agente recebe o caminho dele'))] : []));
		input.placeholder = t('Pergunte ao {0}', providerName());
		input.setAttribute('aria-label', input.placeholder);
		document.body.dataset.provider = state.provider;
		past.disabled = !state.hasFolder;
		renderSubmit();
	}
	function chip(label, removeTitle, onRemove, title) {
		const node = el('span', 'chip');
		node.title = title || label;
		node.append(icon('file'), el('span', 'chip-name', label), tool('close', removeTitle, onRemove));
		return node;
	}
	function providerName(id = state.provider) { return id === 'codex' ? 'Codex' : 'Claude Code'; }
	function effortName(effort) { return EFFORTS[effort] || effort; }

	// ---- Menus -----------------------------------------------------------------------

	function toggle(name) { openMenu(menu === name ? '' : name); }
	function openMenu(name) {
		menu = name;
		renderMenu();
		if (name) { const first = /** @type {HTMLElement | null} */ (popup.querySelector('input[type="text"], .option[aria-checked="true"]') || popup.querySelector('button')); if (first) { first.focus(); } }
	}
	function renderMenu() {
		for (const [name, opener] of /** @type {Array<[string, HTMLElement]>} */ ([['commands', commands], ['model', model], ['mode', mode]])) { opener.setAttribute('aria-expanded', String(menu === name)); }
		popup.hidden = !menu || !state;
		if (popup.hidden) { popup.replaceChildren(); return; }
		popup.replaceChildren(...(menu === 'model' ? modelMenu() : menu === 'mode' ? modeMenu() : commandMenu()));
	}
	/** Redesenha o menu aberto quando o estado muda, sem tirar o foco nem o que foi digitado no filtro. */
	function refreshMenu() {
		if (!menu || menu === 'commands' && popup.childElementCount && state.commands.length === shownCommands) { return; }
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
	/** Claude Code ou Codex. Quem entra continua a conversa da aba, mas não no meio de uma resposta. */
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
	function modelMenu() {
		const pick = (item) => option('model:' + item.id, item.name, item.description, item.id === state.choice.model, () => send('model', { key: item.id }));
		const nodes = [el('p', 'heading', t('Agente')), providerSwitch()];
		if (items.length) { nodes.push(el('p', 'muted note', state.busy ? t('Espere a resposta terminar para trocar de agente.') : t('Ao trocar, a conversa continua nesta aba: quem entra recebe o que já foi dito.'))); }
		nodes.push(el('p', 'heading', t('Modelo')));
		if (!state.models.length) { nodes.push(el('p', 'muted note', state.starting ? t('Carregando…') : t('Nenhum modelo disponível.'))); }
		nodes.push(...state.models.filter((item) => !item.extra).map(pick));
		const extra = state.models.filter((item) => item.extra);
		if (extra.length) {
			const more = el('details');
			more.open = extra.some((item) => item.id === state.choice.model) || !!popup.querySelector('details[open]');
			more.append(el('summary', null, t('Mais modelos')), ...extra.map(pick));
			nodes.push(more);
		}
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
	function modeMenu() {
		const current = state.models.find((item) => item.id === state.choice.model);
		return [el('p', 'heading', t('Modo')), ...state.modes.filter((id) => id !== 'auto' || !current || current.auto)
			.map((id) => option('mode:' + id, MODES[id].name, MODES[id][state.provider], id === state.choice.mode, () => { send('mode', { key: id }); close(); }, MODES[id].icon))];
	}
	let shownCommands = 0;
	function commandMenu() {
		shownCommands = state.commands.length;
		const filter = el('input'), found = el('div', 'options');
		filter.type = 'text';
		filter.placeholder = t('Filtrar comandos…');
		filter.setAttribute('aria-label', t('Filtrar comandos'));
		const actions = [
			{ text: t('Anexar arquivos'), description: '', run: () => { close(); send('attach'); } },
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
	document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && menu) { close(); } });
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
		if (status) { status.remove(); }
		if (!state) { return; }
		if (items.length) {
			if (state.busy && !items.some((item) => item.kind === 'ask' && !item.answer)) {
				const working = el('p', 'working muted');
				working.append(icon('loading codicon-modifier-spin'), el('span', null, t('Trabalhando…')));
				log.append(working);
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
		if (state.signedOut.length) { box.append(el('p', 'muted', t('Entre com a sua conta para começar. O login é concluído no terminal e no navegador.')), ...state.signedOut.map(loginButton)); }
		log.append(box);
	}
	function installNotice() {
		const install = el('button', 'btn-primary', t('Ver na loja'));
		install.type = 'button';
		install.addEventListener('click', () => send('install'));
		return [el('p', 'muted', t('Para usar este chat, instale a extensão oficial do {0}.', providerName())), install];
	}
	function loginButton(id) {
		const node = el('button', 'btn-primary', t('Fazer login no {0}', providerName(id)));
		node.type = 'button';
		node.addEventListener('click', () => send('login', { key: id }));
		return node;
	}
	/** Marca onde a conversa passou de um agente para o outro. */
	function renderAt(index) {
		const node = renderItem(items[index]), before = items[index - 1], by = items[index].by;
		if (before && before.by !== by) { node.dataset.handoff = `${providerName(before.by)} → ${providerName(by)}`; }
		return node;
	}
	function renderItem(item) {
		if (item.kind === 'user') {
			const node = el('div', 'user', item.text);
			if (item.files.length) { node.append(el('div', 'muted files', item.files.join(', '))); }
			return node;
		}
		if (item.kind === 'assistant') {
			const node = el('div', 'assistant'), effort = item.effort ? ` (${effortName(item.effort)})` : '';
			// Do histórico vem só o agente: o modelo de cada resposta antiga não é lido.
			node.append(el('span', 'by muted', providerName(item.by) + (item.model ? ` - ${item.model}${effort}` : '')), ...markdown(item.text));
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
		const status = { running: ['loading codicon-modifier-spin', t('em andamento')], done: ['check', t('concluída')], failed: ['error', t('falhou')], stopped: ['circle-slash', t('interrompida')] }[item.status];
		const mark = icon(status[0]);
		mark.removeAttribute('aria-hidden');
		mark.setAttribute('role', 'img');
		mark.setAttribute('aria-label', status[1]);
		summary.append(mark, el('strong', null, item.name), el('span', 'call-summary', item.summary));
		node.append(summary, el('pre', null, item.detail));
		if (item.output) { node.append(el('pre', 'output', item.output)); }
		return node;
	}
	function renderAsk(item) {
		const node = el('div', 'ask' + (item.answer ? ' answered' : ''));
		const plan = item.name === 'ExitPlanMode';
		node.append(el('p', 'ask-title', plan ? t('Aprovar este plano?') : t('Permitir {0}?', item.name)));
		if (item.reason) { node.append(el('p', 'muted', item.reason)); }
		if (plan) { const body = el('div', 'plan'); body.append(...markdown(item.detail)); node.append(body); } else if (item.detail) { node.append(el('pre', null, item.detail)); }
		if (item.answer) {
			node.append(el('p', 'muted', { allow: t('Permitido'), always: t('Permitido nesta conversa'), deny: t('Recusado'), closed: t('O pedido expirou sem resposta') }[item.answer]));
			return node;
		}
		const actions = el('div', 'actions');
		for (const [key, label, className] of [['allow', t('Permitir'), 'btn-primary'], ...(item.canRemember && !plan ? [['always', t('Permitir nesta conversa'), 'btn-secondary']] : []), ['deny', t('Recusar'), 'btn-secondary']]) {
			const button = el('button', className, label);
			button.type = 'button';
			button.addEventListener('click', () => { send('answer', { id: item.id, key }); input.focus(); });
			actions.append(button);
		}
		node.append(actions);
		return node;
	}

	// ---- Markdown: só o que os agentes usam no dia a dia -------------------------------

	function markdown(source) {
		const blocks = [], lines = source.split('\n');
		let paragraph = [], list = null;
		const flush = () => { if (paragraph.length) { const node = el('p'); inline(node, paragraph.join('\n')); blocks.push(node); paragraph = []; } };
		for (let index = 0; index < lines.length; index += 1) {
			const line = lines[index], fence = /^\s*(`{3,}|~{3,})/.exec(line);
			if (fence) {
				const code = [];
				while (++index < lines.length && !(lines[index].trim().startsWith(fence[1]) && !lines[index].trim().slice(fence[1].length).replace(/[`~]/g, ''))) { code.push(lines[index]); }
				flush(); list = null;
				blocks.push(el('pre', null, code.join('\n')));
				continue;
			}
			const heading = /^#{1,6}\s+(.*)/.exec(line), bullet = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)/.exec(line);
			if (heading) {
				flush(); list = null;
				const node = el('p', 'md-heading');
				inline(node, heading[1]);
				blocks.push(node);
			} else if (bullet) {
				flush();
				const tag = bullet[2] ? 'ol' : 'ul';
				if (!list || list.tagName.toLowerCase() !== tag) { list = el(tag); if (bullet[2]) { list.start = Number(bullet[2]); } blocks.push(list); }
				const node = el('li', bullet[1].length > 1 ? 'nested' : null);
				inline(node, bullet[3]);
				list.append(node);
			} else if (/^\s*\|.*\|\s*$/.test(line)) {
				// shortcut: tabela fica em texto alinhado, como veio; desenhar uma quando a leitura pedir.
				const rows = [line];
				while (index + 1 < lines.length && /^\s*\|/.test(lines[index + 1])) { rows.push(lines[++index]); }
				flush(); list = null;
				blocks.push(el('pre', null, rows.join('\n')));
			} else if (!line.trim()) { flush(); } else if (list && /^\s{2,}/.test(line) && list.lastElementChild) {
				list.lastElementChild.append('\n'); inline(list.lastElementChild, line.trim());
			} else { list = null; paragraph.push(line); }
		}
		flush();
		return blocks;
	}
	function inline(node, text) {
		const pattern = /(`+)([\s\S]+?)\1(?!`)|\*\*(\S(?:[\s\S]*?\S)?)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)/g;
		let last = 0;
		for (const match of text.matchAll(pattern)) {
			node.append(text.slice(last, match.index));
			last = match.index + match[0].length;
			if (match[2] !== undefined) { node.append(el('code', null, match[2])); } else if (match[3] !== undefined) {
				const strong = el('strong');
				inline(strong, match[3]);
				node.append(strong);
			} else if (/^https?:\/\//i.test(match[5])) {
				const link = el('a', null, match[4]);
				link.href = match[5];
				link.title = match[5];
				node.append(link);
			} else { const file = el('code', null, match[4]); file.title = match[5]; node.append(file); }
		}
		node.append(text.slice(last));
	}

	// ---- Mensagens da extensão ---------------------------------------------------------

	const dirty = new Set();
	function redraw(index) {
		const old = log.children[index], next = renderAt(index);
		if (old && old.classList.contains('call') && next instanceof HTMLDetailsElement) { next.open = /** @type {HTMLDetailsElement} */ (old).open; }
		if (old && !old.matches('.working, .empty')) { old.replaceWith(next); } else { log.insertBefore(next, old || null); }
	}
	window.addEventListener('message', (event) => {
		const data = event.data;
		if (!data) { return; }
		if (data.type === 'state') {
			state = data;
			for (const id of Object.keys(drafts)) { if (!data.tabs.some((item) => item.id === id)) { delete drafts[id]; } }
			renderTabs(); renderQueue(); renderBar(); refreshMenu(); keepingEnd(renderEmpty);
		} else if (data.type === 'items') {
			items = data.items;
			dirty.clear();
			if (data.tab !== tab) {
				tab = data.tab;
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
