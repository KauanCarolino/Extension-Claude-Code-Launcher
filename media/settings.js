// Aba de configurações do launcher. Os textos e limites vêm do manifesto, pela extensão (settings-view.ts).
(function () {
	const { t } = window.launcherL10n;

	function el(tag, cls, text) {
		const n = document.createElement(tag);
		if (cls) { n.className = cls; }
		if (text !== undefined) { n.textContent = text; }
		return n;
	}

	/** Desenha a aba em `host`. `send(command, extra)` fala com a extensão. */
	window.renderSettings = function (host, state, send) {
		const wrap = el('div', 'sk-fade');
		host.append(wrap);
		if (!state) { wrap.append(el('div', 'sk-empty', t('Carregando…'))); return; }
		wrap.append(el('p', 'sk-note', t('Valem para todos os seus projetos (configurações do usuário).')));
		for (const group of state.groups) {
			wrap.append(el('h2', 'sk-group', group.title));
			group.items.forEach((item) => wrap.append(row(item)));
		}
		wrap.append(openButton(t('Abrir nas configurações do editor')));
		wrap.append(el('h2', 'sk-group', t('Cache do Claude e do Codex')), cacheRow(state.cache));

		function line(cls, label, size) {
			const node = el('div', cls);
			node.append(el('span', null, label), el('span', null, size));
			return node;
		}

		/** Pizza do disco. A legenda ao lado traz nome, porcentagem e tamanho, então o desenho é só visual. */
		function diskChart(disk) {
			const svgEl = (tag, attributes) => {
				const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
				for (const [name, value] of Object.entries(attributes)) { node.setAttribute(name, String(value)); }
				return node;
			};
			const chart = el('div', 'set-disk'), legend = el('div', 'set-disk-legend');
			const pie = svgEl('svg', { viewBox: '0 0 100 100', class: 'set-pie', 'aria-hidden': 'true' });
			let start = 0;
			const slices = disk.parts.map((part) => {
				// Uma fatia muito fina sumiria: desenha ao menos 1,5%. O número da legenda é o real.
				const size = part.share > 0 ? Math.max(part.share * 100, 1.5) : 0;
				const slice = svgEl('circle', { cx: 50, cy: 50, r: 24, pathLength: 100, class: 'set-slice ' + part.id, 'stroke-dasharray': size + ' 100', 'stroke-dashoffset': -start, transform: 'rotate(-90 50 50)' });
				const title = svgEl('title', {});
				title.textContent = part.label + ': ' + part.percent + ' (' + part.size + ')';
				slice.append(title);
				start += size;
				const item = el('div', 'set-disk-item');
				item.append(el('span', 'set-swatch ' + part.id), el('span', null, part.label), el('span', 'set-desc', part.percent + ' · ' + part.size));
				legend.append(item);
				return slice;
			});
			// A do Claude por último: a vizinha não pode cobrir a fatia mínima.
			pie.append(...slices.reverse(), svgEl('circle', { cx: 50, cy: 50, r: 48.5, class: 'set-pie-edge' }));
			chart.append(pie, legend);
			return chart;
		}

		function cacheRow(cache) {
			const box = el('div', 'sk-skill');
			if (!cache) { box.append(el('p', 'set-desc', t('Calculando…'))); return box; }
			if (cache.disk) { box.append(line('set-head set-name', t('Tamanho do disco'), cache.disk.total), diskChart(cache.disk)); }
			box.append(line('set-head set-name', t('Espaço usado'), cache.total));
			for (const place of cache.places) { box.append(line('set-head set-desc', place.label, place.size)); }
			box.append(el('p', 'set-desc', t('A limpeza manda para a lixeira só o que está sem alteração há mais de {0} dias. Conversas, memória, plugins e login não entram nesta conta.', cache.days)));
			const button = el('button', 'btn-secondary btn-sm set-open', cache.unused ? t('Limpar cache do Claude ({0})', cache.unused) : t('Nada para limpar no Claude'));
			button.type = 'button';
			button.disabled = !cache.unused || cache.clearing;
			button.dataset.focusKey = 'set-clear-cache';
			button.addEventListener('click', () => { button.disabled = true; send('settings.clearCache'); });
			box.append(button);
			return box;
		}

		function openButton(label, key) {
			const button = el('button', 'btn-secondary btn-sm set-open', label);
			button.type = 'button';
			button.dataset.focusKey = 'set-open-' + (key || 'all');
			button.addEventListener('click', () => send('settings.open', key ? { key } : {}));
			return button;
		}

		function control(item) {
			const choice = item.kind === 'choice';
			const input = el(choice ? 'select' : 'input', item.kind === 'toggle' ? 'set-toggle' : 'set-input');
			if (choice) {
				for (const option of item.options) {
					const node = el('option', null, option.description ? option.value + ': ' + option.description : option.value);
					node.value = option.value;
					input.append(node);
				}
			} else if (item.kind === 'number') {
				input.type = 'number'; input.min = String(item.minimum); input.max = String(item.maximum); input.required = true;
			} else { input.type = 'checkbox'; }
			if (item.kind === 'toggle') { input.checked = item.value === true; } else { input.value = String(item.value); }
			input.dataset.focusKey = 'set-' + item.key;
			input.addEventListener('change', () => {
				if (!input.reportValidity()) { return; }
				send('settings.set', { key: item.key, text: item.kind === 'toggle' ? String(input.checked) : input.value });
			});
			return input;
		}

		function row(item) {
			const box = el('div', 'sk-skill');
			const editor = item.kind === 'editor';
			const head = el(editor ? 'div' : 'label', 'set-head' + (item.kind === 'choice' ? ' stacked' : ''));
			head.append(el('span', 'set-name', item.label));
			if (!editor) { head.append(control(item)); }
			box.append(head);
			if (item.description) { box.append(el('p', 'set-desc', item.description)); }
			if (item.overridden) { box.append(el('p', 'set-desc', t('Este projeto também define esta opção nas configurações dele.'))); }
			if (editor) {
				const open = openButton(t('Editar'), item.key);
				open.setAttribute('aria-label', t('Editar: {0}', item.label));
				box.append(open);
			}
			return box;
		}
	};
})();
